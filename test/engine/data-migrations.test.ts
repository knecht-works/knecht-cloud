import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { runDataMigrations } from '#server/db/data-migrations'
import { deleteKnecht, listKnechte } from '#server/stores/knechte'
import { replaceAgentConfig } from '#server/utils/agent-config'
import { parseNewKnecht } from '#server/utils/knechte'
import { runLogArchivePath, runLogPath } from '#server/utils/run-logs'
import { projectMemory } from '#server/stores/notes'
import { readRunLog } from '#server/stores/runs'
import { projectMemoryDir } from '#server/utils/storage'
import { getTriggerSource } from '#server/utils/trigger-sources'
import { SECURITY_WORKFLOW_NAME } from '#server/utils/security'
import { SECURITY_WORKFLOW_STEPS } from '#server/utils/security-trigger'
import type { Step } from '#shared/utils/workflow'
import { makeProject, makeRun, makeSession } from '../helpers/db'

// The engine setup runs the SQL migrations but not runDataMigrations, so they execute here.

function makeWorkflow(name: string, steps: Step[]) {
  db.insert(schema.workflows).values({ name, steps }).run()
}

function getSteps(name: string): Step[] {
  return db.select().from(schema.workflows).where(eq(schema.workflows.name, name)).get()!.steps
}

// The first test already applied every migration; these run the named ones again against the rows a test inserts.
function rerun(...names: string[]) {
  for (const name of names) db.delete(schema.dataMigrations).where(eq(schema.dataMigrations.name, name)).run()
  runDataMigrations()
}

function triggersOf(workflowId: number) {
  return db.select().from(schema.triggers).where(eq(schema.triggers.workflowId, workflowId)).orderBy(asc(schema.triggers.id)).all()
}

function expectValid(rows: (typeof schema.triggers.$inferSelect)[]) {
  for (const row of rows.filter(r => r.source !== 'schedule')) {
    expect(getTriggerSource(row.source, row.integration)!.configSchema.safeParse(row.config).success, `trigger ${row.id}`).toBe(true)
  }
}

describe('runDataMigrations', () => {
  it('strips known provider prefixes from ai-step models, also in nested steps', () => {
    makeWorkflow('legacy', [
      { id: 'one', type: 'ai', prompt: 'p', model: 'anthropic/claude-sonnet-4-5' },
      {
        id: 'guard',
        type: 'if',
        conditions: [],
        then: [{ id: 'two', type: 'ai', prompt: 'p', model: 'opencode/kimi-k2' }],
        else: [],
      } as unknown as Step,
    ])
    makeWorkflow('modern', [
      { id: 'bare', type: 'ai', prompt: 'p', model: 'claude-sonnet-4-5' },
      { id: 'slashed', type: 'ai', prompt: 'p', model: 'meta-llama/llama-3.3-70b' },
      { id: 'none', type: 'ai', prompt: 'p' },
    ])

    runDataMigrations()

    const legacy = getSteps('legacy')
    expect(legacy[0]).toMatchObject({ model: 'claude-sonnet-4-5' })
    expect((legacy[1] as Extract<Step, { type: 'if' }>).then[0]).toMatchObject({ model: 'kimi-k2' })
    const modern = getSteps('modern')
    expect(modern[0]).toMatchObject({ model: 'claude-sonnet-4-5' })
    expect(modern[1]).toMatchObject({ model: 'meta-llama/llama-3.3-70b' })
    expect(modern[2]).not.toHaveProperty('model')

    const applied = db.select().from(schema.dataMigrations).all().map(r => r.name)
    expect(applied).toContain('0002_bare_ai_step_models')
  })

  it('copies the reply of an old follow-up step row into a message item', () => {
    const run = makeRun(makeProject(), [])
    const answered = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'a', status: 'success' }).returning().get()
    const silent = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'b', status: 'failed' }).returning().get()
    const base = { runId: run.id, stepIndex: 0, type: 'ai', origin: 'followup' as const, status: 'success' as const }
    db.insert(schema.runSteps).values({ ...base, stepId: `followup-${answered.id}`, outputs: { text: 'Done, see the diff.' } }).run()
    db.insert(schema.runSteps).values({ ...base, stepId: `followup-${silent.id}`, outputs: { text: '' } }).run()

    db.delete(schema.dataMigrations).where(eq(schema.dataMigrations.name, '0004_followup_reply_items')).run()
    runDataMigrations()

    const items = db.select().from(schema.agentItems).where(eq(schema.agentItems.sessionId, run.sessionId)).all()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ followupId: answered.id, seq: 0, type: 'message', text: 'Done, see the diff.' })
  })

  it('turns steps stored as failed with the Cancelled error into cancelled steps', () => {
    const run = makeRun(makeProject(), [])
    const base = { runId: run.id, stepIndex: 0, stepId: 's', type: 'bash' }
    const aborted = db.insert(schema.runSteps).values({ ...base, status: 'failed', error: 'Cancelled' }).returning().get()
    const failed = db.insert(schema.runSteps).values({ ...base, status: 'failed', error: 'exit 1' }).returning().get()

    // The first test already applied every migration; rerun this one against the rows above.
    db.delete(schema.dataMigrations).where(eq(schema.dataMigrations.name, '0003_cancelled_step_rows')).run()
    runDataMigrations()

    expect(db.select().from(schema.runSteps).where(eq(schema.runSteps.id, aborted.id)).get()).toMatchObject({ status: 'cancelled', error: null })
    expect(db.select().from(schema.runSteps).where(eq(schema.runSteps.id, failed.id)).get()).toMatchObject({ status: 'failed', error: 'exit 1' })
  })

  it('reshapes legacy github and jira trigger configs into single-event triggers', () => {
    const workflowId = db.insert(schema.workflows).values({ name: 'legacy-triggers', steps: [] }).returning().get().id
    const insert = (source: 'github' | 'jira' | 'schedule', config: Record<string, unknown>) =>
      db.insert(schema.triggers).values({ source: source as never, workflowId, projectIds: [], config }).returning().get().id
    const pr = insert('github', { event: 'pull_request', branches: ['main'], issueActions: ['opened'], issueLabel: null })
    const issues = insert('github', { event: 'issues', branches: [], issueActions: ['opened', 'labeled'], issueLabel: 'knecht' })
    const category = insert('jira', { event: 'transitioned', statusCategory: 'done', issueType: 'Bug' })
    const status = insert('jira', { event: 'transitioned', status: 'In Review' })
    const assigned = insert('jira', { event: 'assigned' })
    const current = insert('github', { kind: 'issue', on: [{ type: 'opened' }], filters: {} })
    const schedule = insert('schedule', {})

    rerun('0005_trigger_event_configs', '0006_trigger_conditions', '0007_trigger_event_values', '0009_trigger_roles', '0010_single_event_triggers')

    const rows = triggersOf(workflowId)
    const base = [{ field: 'base', op: 'is', values: ['main'] }]
    expect(rows.map(r => [r.id, r.source, r.integration, r.config])).toEqual([
      [pr, 'git', null, { kind: 'pull_request', event: { type: 'opened' }, conditions: base }],
      [issues, 'git', null, { kind: 'issue', event: { type: 'opened' }, conditions: [] }],
      [category, 'tracker', 'jira', { kind: 'issue', event: { type: 'entered' }, conditions: [{ field: 'issueType', op: 'is', values: ['Bug'] }], scope: { values: ['category:done'] } }],
      [status, 'tracker', 'jira', { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['In Review'] } }],
      [assigned, 'tracker', 'jira', { kind: 'issue', event: { type: 'assigned' }, conditions: [] }],
      [current, 'git', null, { kind: 'issue', event: { type: 'opened' }, conditions: [] }],
      [schedule, 'schedule', null, {}],
      [expect.any(Number), 'git', null, { kind: 'pull_request', event: { type: 'pushed' }, conditions: base }],
      [expect.any(Number), 'git', null, { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] }],
    ])
    expectValid(rows)
  })

  it('turns trigger filters into one group of conditions, authorNot into "author is not"', () => {
    const workflowId = db.insert(schema.workflows).values({ name: 'filter-triggers', steps: [] }).returning().get().id
    const insert = (source: 'github' | 'schedule', config: Record<string, unknown>) =>
      db.insert(schema.triggers).values({ source: source as never, workflowId, projectIds: [], config }).returning().get()
    const on = [{ type: 'opened' }]
    const filtered = insert('github', { kind: 'pull_request', on, filters: { base: ['main', 'releases/*'], authorNot: ['*[bot]'], draft: ['ready'] } })
    const bare = insert('github', { kind: 'issue', on, filters: {} })
    const current = insert('github', { kind: 'issue', on, conditions: [[{ field: 'label', op: 'is', values: ['bug'] }]] })
    const schedule = insert('schedule', {})

    rerun('0006_trigger_conditions', '0009_trigger_roles', '0010_single_event_triggers')

    const rows = triggersOf(workflowId)
    const event = { type: 'opened' }
    expect(rows.map(r => [r.id, r.config])).toEqual([
      [filtered.id, {
        kind: 'pull_request',
        event,
        conditions: [
          { field: 'base', op: 'is', values: ['main', 'releases/*'] },
          { field: 'author', op: 'is-not', values: ['*[bot]'] },
          { field: 'draft', op: 'is', values: ['ready'] },
        ],
      }],
      [bare.id, { kind: 'issue', event, conditions: [] }],
      [current.id, { kind: 'issue', event, conditions: [{ field: 'label', op: 'is', values: ['bug'] }] }],
      [schedule.id, {}],
    ])
    expectValid(rows)
  })

  it('is a no-op on the second run', () => {
    const before = getSteps('legacy')
    runDataMigrations()
    expect(getSteps('legacy')).toEqual(before)
  })
})

describe('0010_single_event_triggers', () => {
  let n = 0
  function setup(source: 'git' | 'tracker' | 'schedule', integration: 'jira' | 'plane' | 'linear' | null, config: Record<string, unknown>, extra: Partial<typeof schema.triggers.$inferInsert> = {}) {
    const workflowId = db.insert(schema.workflows).values({ name: `single-event-${++n}`, steps: [] }).returning().get().id
    const trigger = db.insert(schema.triggers).values({ source, integration, workflowId, projectIds: [3, 4], config, ...extra }).returning().get()
    rerun('0010_single_event_triggers')
    return { trigger, rows: triggersOf(workflowId) }
  }

  it('moves an "is" status condition into the scope', () => {
    const label = { field: 'label', op: 'is', values: ['bug'] }
    const { rows } = setup('tracker', 'plane', { kind: 'issue', on: [{ type: 'assigned' }], conditions: [[{ field: 'state', op: 'is', values: ['Todo', 'group:unstarted'] }, label]] })
    expect(rows.map(r => r.config)).toEqual([{ kind: 'issue', event: { type: 'assigned' }, conditions: [label], scope: { values: ['Todo', 'group:unstarted'] } }])
    expectValid(rows)
  })

  it('intersects an "is" status condition with the reached status, and keeps the reached status when nothing is left', () => {
    const { rows } = setup('tracker', 'jira', {
      kind: 'issue',
      on: [{ type: 'status', values: ['To Do', 'Review'] }],
      conditions: [[{ field: 'status', op: 'is', values: ['Review', 'Done'] }], [{ field: 'status', op: 'is', values: ['Done'] }]],
    })
    expect(rows.map(r => r.config)).toEqual([
      { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['Review'] } },
      { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['To Do', 'Review'] } },
    ])
    expectValid(rows)
  })

  it('deactivates the trigger an "is not" status condition belonged to, and logs it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const label = { field: 'label', op: 'is', values: ['bug'] }
    const { trigger, rows } = setup('tracker', 'jira', { kind: 'issue', on: [{ type: 'created' }], conditions: [[{ field: 'status', op: 'is-not', values: ['Done'] }], [label]] })

    expect(rows.map(r => [r.active, r.config])).toEqual([
      [false, { kind: 'issue', event: { type: 'created' }, conditions: [] }],
      [true, { kind: 'issue', event: { type: 'created' }, conditions: [label] }],
    ])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain(`trigger ${trigger.id}`)
    warn.mockRestore()
    expectValid(rows)
  })

  it('folds an ai step\'s step prompt into its prompt, also in nested steps', () => {
    makeWorkflow('framed', [
      { id: 'one', type: 'ai', prompt: 'Fix it.', system: 'You are careful.' } as Step,
      { id: 'each', type: 'loop', items: '[1]', steps: [{ id: 'two', type: 'ai', prompt: 'Check it.', system: '  ' } as Step] },
      { id: 'three', type: 'ai', prompt: 'Plain.' },
    ])
    rerun('0011_fold_step_prompts')
    const [one, loop, three] = getSteps('framed')
    expect(one).toEqual({ id: 'one', type: 'ai', prompt: 'You are careful.\n\nFix it.' })
    expect((loop as Extract<Step, { type: 'loop' }>).steps[0]).toEqual({ id: 'two', type: 'ai', prompt: 'Check it.' })
    expect(three).toEqual({ id: 'three', type: 'ai', prompt: 'Plain.' })
  })
})

describe('0012_run_log_files', () => {
  it('moves existing run logs to files, compresses archived sessions, and clears the column', () => {
    const project = makeProject()
    const active = makeSession(project, { envState: 'up' })
    const archived = makeSession(project, { envState: 'archived' })
    const activeRun = makeRun(project, [], { sessionId: active.id, log: 'größe\nline 2\n' })
    const archivedRun = makeRun(project, [], { sessionId: archived.id, log: 'archived log\n' })
    const emptyRun = makeRun(project, [], { sessionId: active.id, log: '' })

    rerun('0012_run_log_files')

    expect(existsSync(runLogPath(activeRun.id))).toBe(true)
    expect(existsSync(runLogArchivePath(archivedRun.id))).toBe(true)
    expect(existsSync(runLogPath(emptyRun.id))).toBe(false)
    expect(readRunLog(activeRun.id, 0)).toEqual({ text: 'größe\nline 2\n', end: 15 })
    expect(readRunLog(archivedRun.id, 0)).toEqual({ text: 'archived log\n', end: 13 })

    const dbLog = (id: number) => db.select({ log: schema.runs.log }).from(schema.runs).where(eq(schema.runs.id, id)).get()!.log
    expect(dbLog(activeRun.id)).toBe('')
    expect(dbLog(archivedRun.id)).toBe('')

    // Re-running does not overwrite an existing log file on disk.
    db.update(schema.runs).set({ log: 'stale\n' }).where(eq(schema.runs.id, activeRun.id)).run()
    rerun('0012_run_log_files')
    expect(readRunLog(activeRun.id, 0)).toEqual({ text: 'größe\nline 2\n', end: 15 })
    expect(dbLog(activeRun.id)).toBe('')
  })
})

describe('0013_security_workflow', () => {
  const securityWorkflows = () => db.select().from(schema.workflows).all().filter(w => w.name.startsWith(SECURITY_WORKFLOW_NAME))

  it('creates the published security workflow once, and not when one exists or a security trigger is set up', () => {
    db.delete(schema.workflows).where(eq(schema.workflows.name, SECURITY_WORKFLOW_NAME)).run()
    rerun('0013_security_workflow')
    const [created] = securityWorkflows()
    expect(created).toMatchObject({ name: SECURITY_WORKFLOW_NAME, steps: SECURITY_WORKFLOW_STEPS })
    expect(created!.publishedAt).toBeInstanceOf(Date)

    rerun('0013_security_workflow')
    expect(securityWorkflows()).toHaveLength(1)

    db.delete(schema.workflows).where(eq(schema.workflows.id, created!.id)).run()
    makeWorkflow('my-security', [{ id: 'run', type: 'bash', command: 'true' }])
    const own = db.select().from(schema.workflows).where(eq(schema.workflows.name, 'my-security')).get()!
    db.insert(schema.triggers).values({ source: 'security', workflowId: own.id, projectIds: [], config: { kind: 'advisory', event: { type: 'published' }, conditions: [] } }).run()
    rerun('0013_security_workflow')
    expect(securityWorkflows()).toHaveLength(0)
  })
})

describe('0017_default_knechte', () => {
  const names = () => listKnechte().map(k => k.name)
  const clear = () => listKnechte().forEach(k => deleteKnecht(k.id))

  it('creates Knechte that the dashboard accepts too, and never brings back a deleted one', () => {
    clear()
    rerun('0017_default_knechte')
    const created = listKnechte()
    expect(created.map(k => k.name)).toEqual(['reviewer', 'tester'])
    clear()
    for (const { name, description, instructions, avatar } of created) {
      expect(parseNewKnecht({ name, description, instructions, avatar })).toEqual({ name, description, instructions, avatar })
      expect(existsSync(`app/assets/knechte/${avatar}.webp`), avatar!).toBe(true)
    }
    runDataMigrations()
    expect(names()).toEqual([])
  })

  it('leaves a Knecht and a global agent with the same name alone', () => {
    clear()
    db.insert(schema.knechte).values({ name: 'reviewer', description: 'Mine', instructions: 'My way' }).run()
    replaceAgentConfig([['agents/tester.md', Buffer.from('Tests')]])
    rerun('0017_default_knechte')
    expect(listKnechte()).toMatchObject([{ name: 'reviewer', description: 'Mine', instructions: 'My way' }])
    replaceAgentConfig([])
  })
})

describe('0016_project_notes', () => {
  const notesOf = (projectId: number) => db.select({ text: schema.projectNotes.text }).from(schema.projectNotes).where(eq(schema.projectNotes.projectId, projectId)).orderBy(asc(schema.projectNotes.id)).all().map(n => n.text)
  function projectWith(files: Record<string, string>) {
    const { id } = makeProject()
    mkdirSync(projectMemoryDir(id), { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(projectMemoryDir(id), name), text)
    return id
  }

  it('makes every line a note, without headings, links to topic files and empty lines', () => {
    const id = projectWith({
      'MEMORY.md': '# Project memory\n\n- Run the tests with `ddev npm test`\n\n- [Styles](styles.md): where the styles live\n- Deploys: see deploys.md\n---\n',
      'styles.md': '## Styles\n- Colors are tokens in src/css\n  * Never use raw hex values  \n- Run the tests with `ddev npm test`\n',
      'deploys.md': 'Deploys run on Fridays\n',
    })
    const without = makeProject().id
    rerun('0016_project_notes')
    expect(notesOf(id)).toEqual(['Run the tests with `ddev npm test`', 'Deploys run on Fridays', 'Colors are tokens in src/css', 'Never use raw hex values'])
    expect(notesOf(without)).toEqual([])
    expect(readFileSync(join(projectMemoryDir(id), 'styles.md'), 'utf8')).toContain('Colors are tokens')
  })

  it('keeps what is over the limits, and it can be shortened step by step', () => {
    const lines = Array.from({ length: 10 }, (_, n) => `${n} `.padEnd(500, 'x'))
    const id = projectWith({ 'MEMORY.md': lines.join('\n') })
    rerun('0016_project_notes')
    expect(notesOf(id)).toEqual(lines)
    expect(() => projectMemory.create(id, { text: 'y' })).toThrow(/full/)
    for (const note of projectMemory.list(id)) projectMemory.update(note, { text: note.text.slice(0, 290) })
    expect(projectMemory.create(id, { text: 'y' }).text).toBe('y')
  })

  it('runs once, so a deleted note does not come back with the next start', () => {
    const id = projectWith({ 'MEMORY.md': 'Stale\n' })
    rerun('0016_project_notes')
    for (const note of projectMemory.list(id)) projectMemory.remove(note)
    runDataMigrations()
    expect(notesOf(id)).toEqual([])
  })
})
