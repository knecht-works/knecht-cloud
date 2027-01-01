import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { db, schema } from '#server/db'
import { unnamedSessionStart } from '#server/stores/runs'
import { requireRunAction, requireSessionFacts } from '#server/utils/session-actions'
import { requireSessionView } from '#server/utils/session-view'
import { sessionActions, startUnfinished, type RunAction, type SessionAction } from '#shared/utils/session'
import type { Step } from '#shared/utils/workflow'
import { sessionOrigin, type SessionView } from '~/utils/session'
import { makeProject, makeRun, makeSession } from '../helpers/db'

const BOOT: Step = { type: 'ddev-start', id: 'boot' }
const WORK: Step = { type: 'bash', id: 'work', command: 'true' }
const STEPS = {
  'no snapshot': null,
  'none': [],
  'boot': [BOOT],
  'two boots': [BOOT, { ...BOOT, id: 'boot-again' }],
  'boot and work': [BOOT, WORK],
  'work': [WORK],
} satisfies Record<string, Step[] | null>
type Steps = keyof typeof STEPS

const ALLOWED = 'allowed'
const NO_STEPS = 'This run has no steps to resume. Run the workflow again.'
const ONLY_STARTS = 'This run only starts the session. Start the environment instead.'
const NO_WORKFLOW = 'This run has no workflow to run again.'
const MENTION_RETRY = 'A mention run cannot be retried. Mention Knecht on the thread again instead.'
const MENTION_AGAIN = 'A mention run cannot be run again. Mention Knecht on the thread again instead.'

interface Expected {
  retry: string
  runAgain: string
  // Starting the environment finishes this run instead of queueing a new one.
  startFinishesIt: boolean
  // The first message in the session names this run.
  namedByFirstMessage: boolean
  actions: SessionAction[]
}

const workflowRun = (retry: string, actions: SessionAction[]): Expected =>
  ({ retry, runAgain: ALLOWED, startFinishesIt: false, namedByFirstMessage: false, actions })
const withoutWorkflow = (retry: string, startFinishesIt: boolean, actions: SessionAction[]): Expected =>
  ({ retry, runAgain: NO_WORKFLOW, startFinishesIt, namedByFirstMessage: true, actions })
const mention = (actions: SessionAction[]): Expected =>
  ({ retry: MENTION_RETRY, runAgain: MENTION_AGAIN, startFinishesIt: false, namedByFirstMessage: false, actions })

const CASES: [linked: boolean, kind: 'workflow' | 'mention', steps: Steps, expected: Expected][] = [
  [true, 'workflow', 'no snapshot', workflowRun(NO_STEPS, ['runAgain', 'start', 'startPreview'])],
  [true, 'workflow', 'none', workflowRun(ALLOWED, ['runAgain', 'retry', 'start', 'startPreview'])],
  [true, 'workflow', 'boot', workflowRun(ALLOWED, ['runAgain', 'retry', 'start'])],
  [true, 'workflow', 'two boots', workflowRun(ALLOWED, ['runAgain', 'retry', 'start'])],
  [true, 'workflow', 'boot and work', workflowRun(ALLOWED, ['runAgain', 'retry', 'start'])],
  [true, 'workflow', 'work', workflowRun(ALLOWED, ['runAgain', 'retry', 'start', 'startPreview'])],

  [false, 'workflow', 'no snapshot', withoutWorkflow(NO_STEPS, false, ['start', 'startPreview'])],
  [false, 'workflow', 'none', withoutWorkflow(ONLY_STARTS, true, ['start', 'startPreview'])],
  [false, 'workflow', 'boot', withoutWorkflow(ONLY_STARTS, true, ['start'])],
  [false, 'workflow', 'two boots', withoutWorkflow(ONLY_STARTS, true, ['start'])],
  [false, 'workflow', 'boot and work', withoutWorkflow(ALLOWED, false, ['retry', 'start'])],
  [false, 'workflow', 'work', withoutWorkflow(ALLOWED, false, ['retry', 'start', 'startPreview'])],

  [true, 'mention', 'no snapshot', mention(['start', 'startPreview'])],
  [true, 'mention', 'none', mention(['start', 'startPreview'])],
  [true, 'mention', 'boot', mention(['start'])],
  [true, 'mention', 'two boots', mention(['start'])],
  [true, 'mention', 'boot and work', mention(['start'])],
  [true, 'mention', 'work', mention(['start', 'startPreview'])],

  [false, 'mention', 'no snapshot', mention(['start', 'startPreview'])],
  [false, 'mention', 'none', mention(['start', 'startPreview'])],
  [false, 'mention', 'boot', mention(['start'])],
  [false, 'mention', 'two boots', mention(['start'])],
  [false, 'mention', 'boot and work', mention(['start'])],
  [false, 'mention', 'work', mention(['start', 'startPreview'])],
]

const workflow = db.insert(schema.workflows).values({ name: 'run-kind', steps: [WORK] }).returning().get()

function answer(runId: number, action: RunAction): string {
  try {
    requireRunAction(runId, action)
    return ALLOWED
  }
  catch (e) {
    return (e as { statusMessage: string }).statusMessage
  }
}

describe('what a failed run is taken for, as the only run of a session without an environment', () => {
  it.each(CASES)('workflow linked: %s, kind: %s, steps: %s', (linked, kind, steps, expected) => {
    const run = makeRun(makeProject(), [], { status: 'failed', kind, workflowId: linked ? workflow.id : null })
    db.update(schema.runs).set({ steps: STEPS[steps] }).where(eq(schema.runs.id, run.id)).run()
    const { facts } = requireSessionFacts(run.sessionId)

    expect({
      retry: answer(run.id, 'retry'),
      runAgain: answer(run.id, 'runAgain'),
      startFinishesIt: startUnfinished(facts),
      namedByFirstMessage: unnamedSessionStart(run.sessionId) === run.id,
      actions: sessionActions(facts).actions,
    }).toEqual(expected)
  })
})

type RunRow = Omit<Partial<typeof schema.runs.$inferInsert>, 'steps'>

// Oldest first, as they were queued.
function origin(...runs: (RunRow & { steps: Steps })[]): string | null {
  const project = makeProject()
  const session = makeSession(project)
  for (const { steps, ...row } of runs) {
    const run = makeRun(project, [], { sessionId: session.id, status: 'success', ...row })
    db.update(schema.runs).set({ steps: STEPS[steps] }).where(eq(schema.runs.id, run.id)).run()
  }
  return sessionOrigin(requireSessionView(session.id) as unknown as SessionView)
}

describe('what a session says started it', () => {
  it('names a start by hand after its tier', () => {
    expect(origin({ workflow: 'New Preview Session', steps: 'boot' })).toBe('Preview Session')
    expect(origin({ workflow: 'New Code Session', steps: 'none', title: 'Fix the footer' })).toBe('Code Session')
  })

  it('names every other first run without a workflow after the run', () => {
    expect(origin({ workflow: 'Mention', kind: 'mention', steps: 'no snapshot' })).toBe('Mention')
    expect(origin({ workflow: 'Fix security issues', steps: 'boot and work' })).toBe('Fix security issues')
    expect(origin({ workflow: 'Deleted since', steps: 'work' })).toBe('Deleted since')
    expect(origin({ workflow: 'Before snapshots', steps: 'no snapshot' })).toBe('Before snapshots')
  })

  it('names a workflow only beside a title that differs from it', () => {
    expect(origin({ workflow: 'Implement', workflowId: workflow.id, steps: 'work' })).toBeNull()
    expect(origin({ workflow: 'Implement', workflowId: workflow.id, steps: 'work', title: 'Fix the footer' })).toBe('Implement')
    expect(origin({ workflow: 'Boot only', workflowId: workflow.id, steps: 'boot' })).toBeNull()
  })

  it('goes by the first run, whatever came later', () => {
    const mention: RunRow & { steps: Steps } = { workflow: 'Mention', kind: 'mention', steps: 'no snapshot' }
    expect(origin({ workflow: 'Implement', workflowId: workflow.id, steps: 'work', title: 'Fix the footer' }, mention)).toBe('Implement')
    expect(origin({ workflow: 'New Code Session', steps: 'none' }, { workflow: 'Implement', workflowId: workflow.id, steps: 'work' })).toBe('Code Session')
  })
})

describe('the kind a session shows of its runs', () => {
  it('tells a session start, a task, a workflow and a mention apart', () => {
    const project = makeProject()
    const session = makeSession(project)
    const rows: [RunRow, Steps][] = [
      [{}, 'boot'],
      [{}, 'boot and work'],
      [{ workflowId: workflow.id }, 'boot'],
      [{ kind: 'mention' }, 'no snapshot'],
    ]
    for (const [row, steps] of rows) {
      const run = makeRun(project, [], { sessionId: session.id, status: 'success', ...row })
      db.update(schema.runs).set({ steps: STEPS[steps] }).where(eq(schema.runs.id, run.id)).run()
    }
    expect(requireSessionView(session.id).runs.map(r => r.kind).toReversed()).toEqual(['session-start', 'task', 'workflow', 'mention'])
  })
})
