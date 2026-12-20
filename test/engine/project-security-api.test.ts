import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { ProjectPlan } from '@knecht-works/bote'
import type { EventHandler } from 'h3'
import { callRoute, type RouteCall } from '../helpers/routes'
import { getRun, makeProject } from '../helpers/db'

vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
vi.mock('#server/utils/github-credentials', async importOriginal => ({
  ...await importOriginal<typeof import('#server/utils/github-credentials')>(),
  isGithubAppConfigured: () => true,
}))

const { db, schema } = await import('#server/db')
const { saveSecurityPlan } = await import('#server/stores/security-plans')
const { SECURITY_WORKFLOW_STEPS } = await import('#server/utils/security-trigger')
const fix = (await import('#server/api/projects/[id]/security/fix.post')).default
const run = (await import('#server/api/projects/[id]/security/run.post')).default

function plannedProject(closes: string[] = ['TWIG-1']) {
  const project = makeProject({ framework: 'craftcms' })
  saveSecurityPlan(project.id, 'key', {
    lockfiles: [{ manager: 'composer', command: 'composer update' }],
    issues: [{ id: 'TWIG-1', severity: 'high', title: 'Issue in twig/twig', url: 'https://example.test/TWIG-1' }],
    actions: [{ kind: 'update', manager: 'composer', package: 'twig/twig', installed: '3.27.0', target: '3.31.1', closes, open: [] }],
    closable: closes,
  } as unknown as ProjectPlan, new Date())
  return project
}

let workflows = 0
function securityTrigger(projectId: number, workflow: Partial<typeof schema.workflows.$inferInsert> = {}) {
  const row = db.insert(schema.workflows).values({ name: `security-api-${++workflows}`, steps: [{ type: 'bash', command: 'true', id: 'run' }], publishedAt: new Date(), ...workflow }).returning().get()
  const trigger = db.insert(schema.triggers).values({ source: 'security', workflowId: row.id, projectIds: [projectId], config: { kind: 'advisory', event: { type: 'published' }, conditions: [] } }).returning().get()
  return { workflow: row, trigger }
}

const call = (handler: EventHandler, id: number, body?: RouteCall['body']) => callRoute(handler, { route: '/projects/:id/security', path: `/projects/${id}/security`, body })
const runsOf = (projectId: number) => db.select().from(schema.runs).where(eq(schema.runs.projectId, projectId)).all()

describe('POST /api/projects/:id/security/fix', () => {
  it('queues a run of the security steps with the fix inputs, without a workflow', async () => {
    const project = plannedProject()
    const res = await call(fix, project.id)

    expect(res.status).toBe(200)
    const queued = getRun((res.json as { runId: number }).runId)
    expect(queued).toMatchObject({ projectId: project.id, workflow: 'Fix security issues', workflowId: null, trigger: 'manual' })
    expect(queued.steps).toEqual(SECURITY_WORKFLOW_STEPS)
    expect(queued.inputs).toMatchObject({ event: 'manual', identifier: 'TWIG-1', status: 'high' })
    expect(queued.inputs?.body).toContain('twig/twig 3.27.0 -> 3.31.1')
  })

  it('answers 409 when the project has no plan or no update closes an issue', async () => {
    for (const project of [makeProject(), plannedProject([])]) {
      const res = await call(fix, project.id)
      expect(res.status).toBe(409)
      expect(res.json).toMatchObject({ statusMessage: 'No update closes a security issue' })
      expect(runsOf(project.id)).toEqual([])
    }
  })
})

describe('POST /api/projects/:id/security/run', () => {
  it('fires the security trigger of the project with the fix inputs', async () => {
    const project = plannedProject()
    const { workflow, trigger } = securityTrigger(project.id)
    const res = await call(run, project.id)

    expect(res.status).toBe(200)
    const fired = getRun((res.json as { runId: number }).runId)
    expect(fired).toMatchObject({ projectId: project.id, workflowId: workflow.id, triggerId: trigger.id, trigger: 'security' })
    expect(fired.inputs).toMatchObject({ event: 'manual', identifier: 'TWIG-1' })
  })

  it('fires the security trigger of the given workflow', async () => {
    const project = plannedProject()
    securityTrigger(project.id)
    const { workflow, trigger } = securityTrigger(project.id)
    const res = await call(run, project.id, { workflowId: workflow.id })

    expect(res.status).toBe(200)
    expect(getRun((res.json as { runId: number }).runId)).toMatchObject({ workflowId: workflow.id, triggerId: trigger.id })
  })

  it('answers 409 when no security trigger covers the project', async () => {
    const project = plannedProject()
    const res = await call(run, project.id)
    expect(res.status).toBe(409)
    expect(res.json).toMatchObject({ statusMessage: 'No security workflow runs for this project' })
  })

  it('answers 409 when the project has no plan or no update closes an issue', async () => {
    for (const project of [makeProject(), plannedProject([])]) {
      securityTrigger(project.id)
      const res = await call(run, project.id)
      expect(res.status).toBe(409)
      expect(res.json).toMatchObject({ statusMessage: 'No update closes a security issue' })
      expect(runsOf(project.id)).toEqual([])
    }
  })

  it('answers 409 when the workflow is unpublished or disabled', async () => {
    for (const workflow of [{ publishedAt: null }, { enabled: false }]) {
      const project = plannedProject()
      securityTrigger(project.id, workflow)
      const res = await call(run, project.id)
      expect(res.status).toBe(409)
      expect(res.json).toMatchObject({ statusMessage: 'The security workflow must be published and enabled' })
      expect(runsOf(project.id)).toEqual([])
    }
  })
})
