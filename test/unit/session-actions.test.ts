import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { runActionRefusal, sessionActionRefusal, sessionActions, type RunFacts, type SessionAction, type SessionFacts } from '#shared/utils/session'

type Facts = RunFacts & Omit<SessionFacts, 'currentRun'>

const idle: Facts = {
  status: 'success', kind: 'workflow', workflowId: 1, hasSteps: true, sessionStart: false, resumes: false,
  hasCheckout: true, envState: 'up', operation: null, working: false, preview: 'ready',
}
const code: Partial<Facts> = { preview: 'none' }

function sessionOf(facts: Partial<Facts>): SessionFacts {
  const { status, kind, workflowId, hasSteps, sessionStart, resumes, ...session } = { ...idle, ...facts }
  return { ...session, currentRun: { status, kind, workflowId, hasSteps, sessionStart, resumes } }
}
const actionsOf = (facts: Partial<Facts>) => sessionActions(sessionOf(facts)).actions

describe('sessionActions for the environment', () => {
  it.each<[Partial<Facts>, SessionAction[]]>([
    [{ envState: 'up' }, ['terminal', 'ide', 'stop', 'replaceDbBase']],
    [{ envState: 'up', working: true }, ['terminal', 'ide']],
    [{ envState: 'stopped' }, ['archive', 'start', 'replaceDbBase']],
    [{ envState: 'stopped', working: true }, []],
    [{ envState: 'stopped', preview: 'booting', status: 'running', working: true }, ['cancelRun']],
    [{ envState: 'stopped', preview: 'lost' }, ['archive', 'start']],
    [{ ...code, envState: 'stopped' }, ['archive', 'start', 'startPreview']],
    [{ envState: 'archived' }, ['start', 'replaceDbBase']],
    [{ envState: 'archived', working: true }, []],
    [{ envState: 'down', preview: 'lost' }, ['start']],
    [{ ...code, envState: 'down' }, ['start', 'startPreview']],
    [{ envState: 'down', working: true }, []],
    [{ ...code, envState: 'up' }, ['terminal', 'ide', 'stop', 'startPreview']],
    [{ ...code, envState: 'up', working: true }, ['terminal', 'ide']],
    [{ envState: 'up', preview: 'lost' }, ['terminal', 'ide', 'stop', 'start']],
    [{ envState: 'up', preview: 'lost', working: true }, ['terminal', 'ide']],
  ])('%o offers %o', (facts, expected) => {
    expect(actionsOf(facts)).toEqual(expected)
  })

  it.each(['stopping', 'archiving', 'expiring'] as const)('offers nothing while %s', (operation) => {
    for (const envState of ['up', 'stopped', 'archived'] as const) {
      expect(actionsOf({ ...code, envState, operation })).toEqual([])
    }
  })

  it.each(['waiting', 'booting', 'rebooting', 'restoring'] as const)('offers the cancel while %s, unless work of the session is behind it', (operation) => {
    expect(actionsOf({ operation })).toEqual(['cancel'])
    expect(actionsOf({ operation, working: true })).toEqual([])
  })
})

const stoppedBoot: Partial<Facts> = { preview: 'unfinished', envState: 'stopped', status: 'cancelled', workflowId: null, sessionStart: true }

describe('sessionActions for the run', () => {
  it.each<[string, Partial<Facts>, SessionAction[], SessionAction | null]>([
    ['a running run', { status: 'running', working: true }, ['cancelRun', 'terminal', 'ide'], null],
    ['a failed workflow run', { status: 'failed' }, ['runAgain', 'retry', 'terminal', 'ide', 'stop', 'replaceDbBase'], 'runAgain'],
    ['a failed workflow run while a message runs', { status: 'failed', working: true }, ['terminal', 'ide'], null],
    ['a failed run with finished steps in an archived session', { status: 'failed', resumes: true, hasCheckout: false, envState: 'archived' }, ['runAgain', 'retry', 'start', 'replaceDbBase'], 'runAgain'],
    ['a failed run with finished steps whose checkout is gone', { status: 'failed', resumes: true, hasCheckout: false }, ['runAgain', 'terminal', 'ide', 'stop', 'replaceDbBase'], 'runAgain'],
    ['a cancelled workflow that only boots', { preview: 'unfinished', status: 'cancelled', envState: 'stopped' }, ['runAgain', 'retry', 'archive', 'start'], 'runAgain'],
    ['a failed run of a deleted workflow', { status: 'failed', workflowId: null }, ['retry', 'terminal', 'ide', 'stop', 'replaceDbBase'], 'retry'],
    ['a failed preview start', { ...stoppedBoot, status: 'failed' }, ['archive', 'start'], 'start'],
    ['a cancelled preview start', stoppedBoot, ['archive', 'start'], 'start'],
    ['a cancelled preview start in an archived session', { ...stoppedBoot, envState: 'archived' }, ['start'], 'start'],
    ['a cancelled preview start in a running code session', { ...stoppedBoot, envState: 'up' }, ['terminal', 'ide', 'stop', 'start'], 'start'],
    ['a cancelled preview start without an environment', { ...stoppedBoot, envState: 'down' }, ['start'], 'start'],
    ['a cancelled start of a code session', { ...stoppedBoot, ...code }, ['archive', 'start', 'startPreview'], 'start'],
    ['a cancelled start of a code session a message has started since', { ...stoppedBoot, ...code, envState: 'up' }, ['terminal', 'ide', 'stop', 'startPreview'], 'startPreview'],
    ['a running code session', code, ['terminal', 'ide', 'stop', 'startPreview'], 'startPreview'],
    ['a stopped code session', { ...code, envState: 'stopped' }, ['archive', 'start', 'startPreview'], 'start'],
    ['a finished run whose environment is stopped', { envState: 'stopped' }, ['archive', 'start', 'replaceDbBase'], 'start'],
    ['a cancelled mention', { status: 'cancelled', kind: 'mention' }, ['terminal', 'ide', 'stop', 'replaceDbBase'], null],
    ['a failed run while the env reboots', { status: 'failed', operation: 'rebooting' }, ['cancel'], null],
  ])('offers %s what it can do next', (_case, facts, actions, primaryAction) => {
    expect(sessionActions(sessionOf(facts))).toEqual({ actions, primaryAction })
  })

  it('changes nothing but the archive action when a stopped environment is archived', () => {
    const facts = fc.record({
      status: fc.constantFrom('success', 'failed', 'cancelled'),
      kind: fc.constantFrom('workflow' as const, 'mention' as const),
      workflowId: fc.constantFrom(null, 1),
      hasSteps: fc.boolean(),
      sessionStart: fc.boolean(),
      resumes: fc.boolean(),
      preview: fc.constantFrom('none' as const, 'booting' as const, 'ready' as const, 'unfinished' as const, 'lost' as const),
    })
    fc.assert(fc.property(facts, (f) => {
      const stopped = sessionActions(sessionOf({ ...f, envState: 'stopped' }))
      expect(sessionActions(sessionOf({ ...f, envState: 'archived', hasCheckout: false }))).toEqual({
        ...stopped,
        actions: stopped.actions.filter(a => a !== 'archive'),
      })
    }))
  })

  it.each(['up', 'stopped', 'archived', 'down'] as const)('names a step that brings a lost preview back in a session that is %s', (envState) => {
    const lost = sessionOf({ preview: 'lost', envState })
    expect(sessionActionRefusal('startPreview', lost)).toContain('Start the environment')
    expect(sessionActions(lost).primaryAction).toBe('start')
  })

  it('never calls an environment running that is not', () => {
    for (const envState of ['stopped', 'archived', 'down'] as const) {
      expect(sessionActionRefusal('terminal', sessionOf({ envState }))).toContain('not running')
    }
  })

  it('names what has to happen first', () => {
    const failed = sessionOf({ status: 'failed', resumes: true, hasCheckout: false })
    expect(runActionRefusal('retry', failed.currentRun, failed)).toContain('Run the workflow again')
    expect(sessionActionRefusal('archive', sessionOf({}))).toContain('Stop the environment first')
  })
})
