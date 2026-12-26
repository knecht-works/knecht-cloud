import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, createRouter, toNodeListener } from 'h3'
import { desc, eq } from 'drizzle-orm'
import { effectScope, type Ref } from 'vue'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db, schema } from '#server/db'
import type { Project } from '#server/db/schema'
import { getSessionRow, makeProject } from '../helpers/db'

vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))

const toasts = vi.hoisted(() => [] as { title: string, description: string }[])
const api = vi.hoisted(() => ({ origin: '' }))
vi.mock('#imports', async importOriginal => ({
  ...await importOriginal<object>(),
  useToast: () => ({ add: (toast: typeof toasts[number]) => toasts.push(toast) }),
  $fetch: async (path: string, { method = 'GET', body }: { method?: string, body?: object } = {}) => {
    const res = await fetch(api.origin + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res.json()
  },
}))

interface Editor {
  project: Ref<Project | undefined>
  testBranch: Ref<string | undefined>
  activeRun: Ref<{ id: number } | null>
  start(): Promise<void>
  retest(): Promise<void>
}

// A variable, because the test type check does not know the globals of Nuxt.
const composable: string = '~/composables/useWorkflowTestRun'
const { useWorkflowTestRun } = await import(composable) as { useWorkflowTestRun: (workflowId: () => number) => Editor }
const router = createRouter()
  .get('/api/runs', (await import('#server/api/runs/index.get')).default)
  .post('/api/runs', (await import('#server/api/runs/index.post')).default)
  .get('/api/runs/:id', (await import('#server/api/runs/[id].get')).default)
  .get('/api/runs/:id/steps', (await import('#server/api/runs/[id]/steps.get')).default)
const server = createServer(toNodeListener(createApp().use(router)))

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  api.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => void server.close())

let workflows = 0
function openEditor() {
  const workflow = db.insert(schema.workflows).values({ name: `test-run-${++workflows}`, steps: [{ type: 'bash', command: 'true', id: 'run' }] }).returning().get()
  const open = () => effectScope().run(() => useWorkflowTestRun(() => workflow.id))!
  return { editor: open(), reload: open }
}

function lastRun() {
  const run = db.select().from(schema.runs).orderBy(desc(schema.runs.id)).get()!
  return { id: run.id, projectId: run.projectId, baseBranch: getSessionRow(run.sessionId).baseBranch }
}

describe('testing a workflow again', () => {
  async function started() {
    const project = makeProject()
    const { editor, reload } = openEditor()
    editor.project.value = project
    await vi.waitFor(() => expect(editor.testBranch.value).toBe('main'))
    editor.testBranch.value = 'develop'
    await editor.start()
    const first = lastRun()
    expect(first).toMatchObject({ projectId: project.id, baseBranch: 'develop' })
    return { project, editor, reload, first }
  }

  it('starts on the project and branch of the test, whatever the picker shows by now', async () => {
    const { project, editor, first } = await started()
    editor.project.value = makeProject({ defaultBranch: 'trunk' })
    await vi.waitFor(() => expect(editor.testBranch.value).toBe('trunk'))
    await editor.retest()
    expect(toasts).toEqual([])
    expect(lastRun()).toEqual({ id: first.id + 1, projectId: project.id, baseBranch: 'develop' })
    expect(editor.activeRun.value?.id).toBe(first.id + 1)
  })

  it('starts one test for a double click, and keeps showing the old one when it cannot start', async () => {
    const { project, editor, first } = await started()
    await Promise.all([editor.retest(), editor.retest()])
    expect(lastRun().id).toBe(first.id + 1)

    db.delete(schema.projects).where(eq(schema.projects.id, project.id)).run()
    const shown = editor.activeRun.value?.id
    await editor.retest()
    expect(toasts.splice(0)).toHaveLength(1)
    expect(editor.activeRun.value?.id).toBe(shown)
  })

  it('keeps the branch of a test it picked up again after a reload', async () => {
    const { project, reload, first } = await started()
    const editor = reload()
    await vi.waitFor(() => expect(editor.activeRun.value?.id).toBe(first.id))
    await editor.retest()
    expect(toasts).toEqual([])
    expect(lastRun()).toEqual({ id: first.id + 1, projectId: project.id, baseBranch: 'develop' })
  })
})
