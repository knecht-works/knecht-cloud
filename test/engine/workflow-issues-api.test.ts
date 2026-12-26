import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Step, WorkflowIssue } from '#shared/utils/workflow'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'

vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))

const { db, schema } = await import('#server/db')
const { fireTrigger } = await import('#server/utils/triggers')
const patchRoute = (await import('#server/api/workflows/[id].patch')).default
const listRoute = (await import('#server/api/workflows/index.get')).default

const LIVE: Step[] = [{ type: 'bash', id: 'live', command: 'true' }]
// What the editor stores for an If step that was just added.
const NEW_IF: Step[] = [{ type: 'if', id: 'gate', conditions: [[{ left: '', op: 'eq', right: '' }]], then: [], else: [] }]

interface Answer { steps: Step[], draftSteps: Step[] | null, issues: WorkflowIssue[] }

let n = 0
const makeWorkflow = (steps: Step[]) => db.insert(schema.workflows).values({ name: `issues-${++n}`, steps, publishedAt: new Date() }).returning().get()
const patch = async (id: number, body: object) => (await callRoute(patchRoute, { method: 'PATCH', route: '/workflows/:id', path: `/workflows/${id}`, body })).json as Answer
const listed = async (id: number) => ((await callRoute(listRoute, { method: 'GET' })).json as (Answer & { id: number })[]).find(w => w.id === id)!

describe('workflow issues over the API', () => {
  it('keeps the live version when a new if step has no condition, and says why', async () => {
    const { id } = makeWorkflow(LIVE)
    const res = await patch(id, { draftSteps: NEW_IF })
    expect(res).toMatchObject({ steps: LIVE, draftSteps: NEW_IF, issues: [{ path: [0, 'conditions', 0, 0, 'left'] }] })
    expect(await listed(id)).toMatchObject({ issues: res.issues })
  })

  it('has no issues once the steps are complete, and tells so after a rename too', async () => {
    const { id } = makeWorkflow([])
    expect(await patch(id, { name: `renamed-${n}` })).toMatchObject({ issues: [{ path: [] }] })
    expect(await patch(id, { draftSteps: LIVE })).toMatchObject({ steps: LIVE, draftSteps: null, issues: [] })
    expect((await listed(id)).issues).toEqual([])
  })

  it('still lists and fires a live workflow stored before its steps were refused', async () => {
    const workflow = makeWorkflow(NEW_IF)
    expect(await listed(workflow.id)).toMatchObject({ steps: NEW_IF, draftSteps: null, issues: [{ path: [0, 'conditions', 0, 0, 'left'] }] })
    const trigger = db.insert(schema.triggers).values({ source: 'manual', workflowId: workflow.id, projectIds: [makeProject().id], config: {} }).returning().get()
    expect(fireTrigger(trigger)).toHaveLength(1)
    expect(db.select().from(schema.workflows).where(eq(schema.workflows.id, workflow.id)).get()!.steps).toEqual(NEW_IF)
  })
})
