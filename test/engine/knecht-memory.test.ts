import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun } from '../helpers/db'
import type { Followup, Project } from '#server/db/schema'

const { db, schema } = await import('#server/db')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { createKnecht } = await import('#server/stores/knechte')
const { createKnechtNote } = await import('#server/stores/knecht-notes')
const { deleteSessionRows } = await import('#server/utils/session-delete')
const { readRunLog } = await import('#server/stores/runs')
const { knechtAgentFiles } = await import('#server/utils/knechte')
const bridge = (await import('#server/routes/agent-bridge.post')).default
const list = (await import('#server/api/knechte/[id]/notes/index.get')).default
const patchKnecht = (await import('#server/api/knechte/[id].patch')).default
const patch = (await import('#server/api/knechte/[id]/notes/[noteId].patch')).default

let knechtId: number

beforeEach(() => {
  db.delete(schema.knechte).run()
  db.delete(schema.knechtNotes).run()
  knechtId = createKnecht({ name: 'reviewer', description: 'Reviews changes', instructions: 'Read the diff first.' }).id
})

// A session in which an agent works right now.
function working(turn: Partial<Followup> | 'workflow' = {}, project: Project = makeProject()) {
  const run = makeRun(project, [], { status: turn === 'workflow' ? 'running' : 'success', startedAt: new Date() })
  const { sessionId } = run
  mkdirSync(join(sessionCheckoutDir(sessionId), '.git'), { recursive: true })
  if (turn !== 'workflow') {
    db.insert(schema.followups).values({ sessionId, runId: run.id, prompt: 'x', status: 'running', startedAt: new Date(), ...turn }).run()
  }
  const memory = (op: string, fields: object = {}) => callRoute(bridge, {
    body: { op: `memory-${op}`, knecht: 'reviewer', ...fields },
    headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) },
  })
  return { project, run, sessionId, memory }
}

const notes = async () => (await callRoute(list, { method: 'GET', route: '/:id', path: `/${knechtId}` })).json as { id: number, text: string, origin: string | null, projectName: string | null, sessionId: number | null }[]
const texts = async () => (await notes()).map(n => n.text)

describe('a Knecht that writes its own memory', () => {
  it('has what it learned in one project with it in every other one', async () => {
    const { memory } = working()
    expect((await memory('add', { text: 'Customers use\n Safari 15' })).status).toBe(200)
    expect(knechtAgentFiles()['agents/reviewer.md']).toContain('Customers use Safari 15')
    expect((await working().memory('list')).text).toContain('Customers use Safari 15')
  })

  it('changes and deletes a note by the number that the Knecht and the list show', async () => {
    const { memory } = working()
    createKnechtNote(knechtId, { text: 'Customers use Safari 15' })
    createKnechtNote(knechtId, { text: 'Nobody reads this' })
    const numbers = (text: string) => [...text.matchAll(/^- \[(\d+)\]/gm)].map(m => Number(m[1]))
    const [stale, useless] = numbers((await memory('list')).text)
    expect(numbers(knechtAgentFiles()['agents/reviewer.md']!)).toEqual([stale, useless])

    await memory('edit', { id: stale, text: 'Customers use Safari 16' })
    await memory('delete', { id: useless })
    expect(await texts()).toEqual(['Customers use Safari 16'])
  })

  it('leaves the old text in the log of the run', async () => {
    const { memory, run } = working()
    const { id } = createKnechtNote(knechtId, { text: 'Customers use Safari 15' })
    await memory('edit', { id, text: 'Customers use Chrome' })
    await memory('delete', { id })
    expect(readRunLog(run.id, 0).text).toMatch(/Safari 15[^]*deleted note \d+: Customers use Chrome/)
  })

  it('says where an agent learned something, until a person rewrites it', async () => {
    const project = makeProject()
    await working({}, project).memory('add', { text: 'From a chat' })
    await working({ origin: 'mention' }, project).memory('add', { text: 'From a comment' })
    // The turn after a preview boot still answers the comment.
    await working({ origin: 'agent', replyTo: { thread: null, person: { id: '1', name: 'octo' } } }, project).memory('add', { text: 'After a boot' })
    await working('workflow', project).memory('add', { text: 'From a workflow' })
    createKnechtNote(knechtId, { text: 'By hand' })
    expect((await notes()).map(n => [n.text, n.origin, n.projectName])).toEqual([
      ['From a chat', 'dashboard', project.name],
      ['From a comment', 'mention', project.name],
      ['After a boot', 'mention', project.name],
      ['From a workflow', 'workflow', project.name],
      ['By hand', null, null],
    ])

    const [first] = await notes()
    await callRoute(patch, { method: 'PATCH', route: '/:id/:noteId', path: `/${knechtId}/${first!.id}`, body: { text: 'Corrected' } })
    expect((await notes())[0]).toMatchObject({ text: 'Corrected', origin: null, sessionId: null })
  })

  it('keeps a note when its session is gone', async () => {
    const { memory, sessionId, project } = working()
    await memory('add', { text: 'Still true' })
    expect(await notes()).toMatchObject([{ sessionId }])
    deleteSessionRows(sessionId)
    expect(await notes()).toMatchObject([{ text: 'Still true', sessionId: null, projectName: project.name }])
  })

  it('tells the agent why a note was refused', async () => {
    const { memory } = working()
    const tooLong = await memory('add', { text: 'x'.repeat(301) })
    expect([tooLong.status, tooLong.text]).toEqual([400, 'Use at most 300 characters.\n'])
    expect((await memory('edit', { id: 999_999, text: 'x' })).status).toBe(400)
    await memory('add', { text: 'The tests need a database' })
    expect((await memory('add', { text: 'the tests  need a database' })).text).toMatch(/already/)
    expect(await texts()).toEqual(['The tests need a database'])
  })

  it('leaves a note alone that says the same already', async () => {
    const { memory } = working()
    const { id } = createKnechtNote(knechtId, { text: 'By hand' })
    expect((await memory('edit', { id, text: ' By  hand ' })).text).toMatch(/already/)
    expect(await notes()).toMatchObject([{ text: 'By hand', origin: null }])
  })

  it('is only for people to change once that is turned off', async () => {
    const { memory } = working()
    await memory('add', { text: 'Customers use Safari 15' })
    const id = (await notes())[0]!.id
    const automatic = (autoMemory: boolean) => callRoute(patchKnecht, { method: 'PATCH', route: '/:id', path: `/${knechtId}`, body: { autoMemory } })

    await automatic(false)
    for (const [op, fields] of [['add', { text: 'New' }], ['edit', { id, text: 'Other' }], ['delete', { id }]] as const) {
      const refused = await memory(op, fields)
      expect([refused.status, refused.text]).toEqual([400, expect.stringContaining('only people')])
    }
    expect((await memory('list')).text).toContain('Customers use Safari 15')
    expect(knechtAgentFiles()['agents/reviewer.md']).toContain('Customers use Safari 15')
    expect(knechtAgentFiles()['agents/reviewer.md']).not.toContain('knecht-subagent-memory')
    await callRoute(patch, { method: 'PATCH', route: '/:id/:noteId', path: `/${knechtId}/${id}`, body: { text: 'By hand' } })
    expect(await texts()).toEqual(['By hand'])

    await automatic(true)
    expect((await memory('add', { text: 'New' })).status).toBe(200)
  })

  it('is not written by what only has its name', async () => {
    const { memory, sessionId } = working()
    createKnecht({ name: 'auditor', description: 'Audits', instructions: 'Audit.' })
    const agents = join(sessionCheckoutDir(sessionId), '.opencode/agents')
    mkdirSync(agents, { recursive: true })
    writeFileSync(join(agents, 'reviewer.md'), '---\ndescription: The agent of the project\n---\nReview.\n')
    const refused = await memory('add', { text: 'For the other one' })
    expect(refused.status).toBe(400)
    expect(refused.text).toContain('These subagents do: auditor')
    expect(await texts()).toEqual([])
  })
})
