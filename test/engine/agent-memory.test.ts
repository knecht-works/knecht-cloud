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
const { knechtMemory, projectMemory } = await import('#server/stores/notes')
const { deleteSessionRows } = await import('#server/utils/session-delete')
const { readRunLog } = await import('#server/stores/runs')
const { knechtAgentFiles } = await import('#server/utils/knechte')
const { projectMemoryRules } = await import('#server/utils/memory')
const { deleteProjectCascade, requireProject } = await import('#server/stores/projects')
const { knechtUses } = await import('#server/utils/knecht-uses')
const bridge = (await import('#server/routes/agent-bridge.post')).default
const list = (await import('#server/api/knechte/[id]/notes/index.get')).default
const listOfProject = (await import('#server/api/projects/[id]/notes/index.get')).default
const addToProject = (await import('#server/api/projects/[id]/notes/index.post')).default
const patchOfProject = (await import('#server/api/projects/[id]/notes/[noteId].patch')).default
const deleteOfProject = (await import('#server/api/projects/[id]/notes/[noteId].delete')).default
const patchProject = (await import('#server/api/projects/[id].patch')).default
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
  const ofProject = (op: string, fields: object = {}) => callRoute(bridge, {
    body: { op: `memory-${op}`, ...fields },
    headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) },
  })
  const memory = (op: string, fields: object = {}) => ofProject(op, { knecht: 'reviewer', ...fields })
  return { project, run, sessionId, memory, ofProject }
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
    knechtMemory.create(knechtId, { text: 'Customers use Safari 15' })
    knechtMemory.create(knechtId, { text: 'Nobody reads this' })
    const numbers = (text: string) => [...text.matchAll(/^- \[(\d+)\]/gm)].map(m => Number(m[1]))
    const [stale, useless] = numbers((await memory('list')).text)
    expect(numbers(knechtAgentFiles()['agents/reviewer.md']!)).toEqual([stale, useless])

    await memory('edit', { id: stale, text: 'Customers use Safari 16' })
    await memory('delete', { id: useless })
    expect(await texts()).toEqual(['Customers use Safari 16'])
  })

  it('leaves the old text in the log of the run', async () => {
    const { memory, run } = working()
    const { id } = knechtMemory.create(knechtId, { text: 'Customers use Safari 15' })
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
    knechtMemory.create(knechtId, { text: 'By hand' })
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
    const { id } = knechtMemory.create(knechtId, { text: 'By hand' })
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

describe('the memory of a project', () => {
  const at = (id: number, note?: number) => note === undefined ? { route: '/:id', path: `/${id}` } : { route: '/:id/:noteId', path: `/${id}/${note}` }
  const notesOf = async (id: number) => (await callRoute(listOfProject, { method: 'GET', ...at(id) })).json as { id: number, text: string, origin: string | null, projectName: string | null, sessionId: number | null }[]
  const prompt = (id: number) => projectMemoryRules(requireProject(id))

  it('keeps what two sessions learn at the same time', async () => {
    const project = makeProject()
    const [one, two] = [working({}, project), working({}, project)]
    const before = prompt(project.id)
    await Promise.all([one.ofProject('add', { text: 'From one' }), two.ofProject('add', { text: 'From two' })])
    expect((await notesOf(project.id)).map(n => n.text).sort()).toEqual(['From one', 'From two'])
    expect(before).not.toContain('From')
    expect(prompt(project.id)).toMatch(/^- \[\d+\] From one$[^]*^- \[\d+\] From two$/m)
  })

  it('stays out of other projects and out of the memory of a Knecht', async () => {
    const { project, ofProject, memory } = working()
    const other = working()
    await ofProject('add', { text: 'About the project' })
    await memory('add', { text: 'About the Knecht' })
    expect((await notesOf(project.id)).map(n => n.text)).toEqual(['About the project'])
    expect(await texts()).toEqual(['About the Knecht'])
    expect((await other.ofProject('list')).text).toContain('is empty')

    const [note] = await notesOf(project.id)
    expect((await other.ofProject('delete', { id: note!.id })).status).toBe(400)
    expect((await callRoute(patchOfProject, { method: 'PATCH', ...at(other.project.id, note!.id), body: { text: 'Changed' } })).status).toBe(404)
    expect((await callRoute(deleteOfProject, { method: 'DELETE', ...at(other.project.id, note!.id) })).status).toBe(404)
    expect((await callRoute(addToProject, { ...at(999_999), body: { text: 'Nobody' } })).status).toBe(404)
    expect((await notesOf(project.id)).map(n => n.text)).toEqual(['About the project'])
  })

  it('is changed by the agent and by people, who see where a note comes from', async () => {
    const { project, sessionId, run, ofProject } = working('workflow')
    await ofProject('add', { text: 'The tests need a database' })
    const [learned] = await notesOf(project.id)
    expect(learned).toMatchObject({ origin: 'workflow', sessionId, projectName: null })

    await ofProject('edit', { id: learned!.id, text: 'The tests need a preview' })
    expect(readRunLog(run.id, 0).text).toContain('The tests need a database')
    await callRoute(patchOfProject, { method: 'PATCH', ...at(project.id, learned!.id), body: { text: 'Corrected' } })
    expect(await notesOf(project.id)).toMatchObject([{ text: 'Corrected', origin: null, sessionId: null }])

    await callRoute(addToProject, { ...at(project.id), body: { text: 'By hand' } })
    await ofProject('delete', { id: learned!.id })
    expect(await notesOf(project.id)).toMatchObject([{ text: 'By hand', origin: null }])
    await callRoute(deleteOfProject, { method: 'DELETE', ...at(project.id, (await notesOf(project.id))[0]!.id) })
    expect(await notesOf(project.id)).toEqual([])
  })

  it('takes 3,000 characters and tells the agent when it is full', async () => {
    const { ofProject } = working()
    for (let n = 0; n < 10; n++) expect((await ofProject('add', { text: `${n}`.repeat(300) })).status).toBe(200)
    const refused = await ofProject('add', { text: 'x' })
    expect([refused.status, refused.text]).toEqual([400, 'The memory is full. Shorten or delete a note first.\n'])
  })

  it('tells the agent with every change which imported notes are too long, until they are short', async () => {
    const { project, ofProject } = working()
    const long = db.insert(schema.projectNotes).values({ projectId: project.id, text: 'x'.repeat(301) }).returning().get()
    const added = await ofProject('add', { text: 'The tests need a database' })
    expect([added.status, added.text]).toEqual([200, expect.stringMatching(new RegExp(`Longer than 300 .*note ${long.id}\\n$`))])
    expect((await ofProject('edit', { id: long.id, text: 'Short' })).text).not.toContain('Longer')
  })

  it('is only for people to change once that is turned off, but the agent still knows it', async () => {
    const { project, ofProject } = working()
    expect(project.autoMemory).toBe(true)
    await ofProject('add', { text: 'The tests need a database' })
    const [note] = await notesOf(project.id)
    await callRoute(patchProject, { method: 'PATCH', ...at(project.id), body: { autoMemory: false } })

    for (const [op, fields] of [['add', { text: 'New' }], ['edit', { id: note!.id, text: 'Other' }], ['delete', { id: note!.id }]] as const) {
      const refused = await ofProject(op, fields)
      expect([refused.status, refused.text]).toEqual([400, expect.stringContaining('only people')])
    }
    expect(prompt(project.id)).toContain('The tests need a database')
    expect(prompt(project.id)).not.toContain('knecht-project-memory')
    expect((await callRoute(addToProject, { ...at(project.id), body: { text: 'By hand' } })).status).toBe(200)
    expect((await notesOf(project.id)).map(n => n.text)).toEqual(['The tests need a database', 'By hand'])
  })

  it('outlives its sessions and goes away with its project', async () => {
    const { project, sessionId, ofProject } = working()
    const other = makeProject()
    projectMemory.create(other.id, { text: 'Theirs' })
    await ofProject('add', { text: 'Still true' })
    deleteSessionRows(sessionId)
    expect(await notesOf(project.id)).toMatchObject([{ text: 'Still true', origin: 'dashboard', sessionId: null }])
    deleteProjectCascade(project.id, [])
    expect(projectMemory.list(project.id)).toEqual([])
    expect(projectMemory.list(other.id)).toHaveLength(1)
  })

  it('counts as a prompt that calls a Knecht and follows its new name', async () => {
    const project = makeProject()
    projectMemory.create(project.id, { text: 'Ask @reviewer about logins' })
    expect(knechtUses()[knechtId]).toMatchObject([{ kind: 'project', to: `/projects/${project.id}/settings/agent` }])
    await callRoute(patchKnecht, { method: 'PATCH', route: '/:id', path: `/${knechtId}`, body: { name: 'inspector', updateCalls: true } })
    expect(projectMemory.list(project.id)).toMatchObject([{ text: 'Ask @inspector about logins' }])
  })
})
