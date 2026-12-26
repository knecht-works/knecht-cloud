import { describe, expect, it } from 'vitest'
import { actionRefusal, sessionActions, type ActionFacts, type SessionAction } from '#shared/utils/run'

const idle: ActionFacts = {
  status: 'success', kind: 'workflow', workflowId: 1, rolledBack: false, hasSteps: true, resumes: false, hasCheckout: true,
  envState: 'up', operation: null, working: false, unfinished: false, hasEnv: true, previewReady: true, previewLost: false, neverBooted: false,
}
const code: Partial<ActionFacts> = { hasEnv: false, previewReady: false }
const actionsOf = (facts: Partial<ActionFacts>) => sessionActions({ ...idle, ...facts }).actions

describe('sessionActions for the environment', () => {
  it.each<[Partial<ActionFacts>, SessionAction[]]>([
    [{ envState: 'up' }, ['terminal', 'ide', 'stop', 'replaceDbBase', 'followup']],
    [{ envState: 'up', working: true }, ['terminal', 'ide', 'followup']],
    [{ envState: 'stopped' }, ['archive', 'reboot', 'replaceDbBase', 'followup']],
    [{ envState: 'stopped', working: true }, ['followup']],
    // The boot of a stopped code session did not finish: the run retries it.
    [{ envState: 'stopped', previewReady: false }, ['archive', 'followup']],
    [{ envState: 'stopped', previewReady: false, previewLost: true }, ['archive', 'reboot', 'followup']],
    [{ ...code, envState: 'stopped', neverBooted: true }, ['archive', 'startPreview', 'followup']],
    [{ envState: 'archived' }, ['restore', 'replaceDbBase', 'followup']],
    [{ envState: 'archived', working: true }, ['followup']],
    [{ envState: 'down' }, []],
    [{ envState: 'down', working: true }, ['followup']],
    [{ ...code, envState: 'up' }, ['terminal', 'ide', 'stop', 'startPreview', 'followup']],
    [{ ...code, envState: 'up', working: true }, ['terminal', 'ide', 'followup']],
    [{ ...code, envState: 'up', previewLost: true }, ['terminal', 'ide', 'stop', 'bootPreview', 'followup']],
    [{ ...code, envState: 'up', previewLost: true, working: true }, ['terminal', 'ide', 'followup']],
  ])('%o offers %o', (facts, expected) => {
    expect(actionsOf(facts)).toEqual(expected)
  })

  it.each(['stopping', 'archiving', 'expiring'] as const)('offers only a message while %s', (operation) => {
    for (const envState of ['up', 'stopped', 'archived'] as const) {
      expect(actionsOf({ ...code, envState, operation })).toEqual(['followup'])
    }
  })

  it.each(['waiting', 'booting', 'rebooting', 'restoring'] as const)('offers the cancel while %s, unless work of the session is behind it', (operation) => {
    expect(actionsOf({ operation })).toEqual(['cancel', 'followup'])
    expect(actionsOf({ operation, working: true })).toEqual(['followup'])
  })
})

const stoppedBoot: Partial<ActionFacts> = { ...code, envState: 'stopped', status: 'cancelled', workflowId: null, rolledBack: true }

describe('sessionActions for the run', () => {
  it.each<[string, Partial<ActionFacts>, SessionAction[], SessionAction | null]>([
    ['a running run', { status: 'running', working: true }, ['cancelRun', 'terminal', 'ide', 'followup'], null],
    ['a failed workflow run', { status: 'failed' }, ['runAgain', 'retry', 'terminal', 'ide', 'stop', 'replaceDbBase', 'followup'], 'runAgain'],
    ['a failed workflow run while a message runs', { status: 'failed', working: true }, ['terminal', 'ide', 'followup'], null],
    ['a failed run with finished steps in an archived session', { status: 'failed', resumes: true, envState: 'archived' }, ['runAgain', 'restore', 'replaceDbBase', 'followup'], 'runAgain'],
    ['a failed run with finished steps whose checkout is gone', { status: 'failed', resumes: true, hasCheckout: false }, ['runAgain', 'terminal', 'ide', 'stop', 'replaceDbBase', 'followup'], 'runAgain'],
    ['a cancelled workflow that only boots', { ...code, status: 'cancelled', unfinished: true, envState: 'stopped', neverBooted: true }, ['runAgain', 'retry', 'archive', 'startPreview'], 'runAgain'],
    ['a failed boot of the session itself', { status: 'failed', workflowId: null }, ['retry', 'terminal', 'ide', 'stop', 'replaceDbBase', 'followup'], 'retry'],
    ['a cancelled boot of a new session, however often', { ...stoppedBoot, neverBooted: true }, ['archive', 'startPreview', 'followup'], 'startPreview'],
    ['a cancelled boot of a session that had work', stoppedBoot, ['archive', 'reboot', 'startPreview', 'followup'], 'startPreview'],
    ['a cancelled boot of an archived session', { ...stoppedBoot, envState: 'archived' }, ['restore', 'startPreview', 'followup'], null],
    ['a cancelled mention', { status: 'cancelled', kind: 'mention' }, ['terminal', 'ide', 'stop', 'replaceDbBase', 'followup'], null],
    ['a failed run while the env reboots', { status: 'failed', operation: 'rebooting' }, ['cancel', 'followup'], null],
  ])('offers %s what it can do next', (_case, facts, actions, primaryAction) => {
    expect(sessionActions({ ...idle, ...facts })).toEqual({ actions, primaryAction })
  })

  it.each([
    ['up', 'Boot it again', 'bootPreview'],
    ['stopped', 'Reboot the environment', 'reboot'],
    ['archived', 'Restore the environment', 'restore'],
    ['down', 'Start a new session', null],
  ] as const)('names a step that brings a lost preview back in a session that is %s', (envState, step, action) => {
    const lost = { ...idle, ...code, previewLost: true, neverBooted: true, envState }
    expect(actionRefusal('startPreview', lost)).toContain(step)
    if (action) expect(sessionActions(lost).actions).toContain(action)
  })

  it('never calls an environment running that is not', () => {
    for (const envState of ['stopped', 'archived', 'down'] as const) {
      expect(actionRefusal('bootPreview', { ...idle, envState })).toContain('not running')
    }
  })

  it('names what has to happen first', () => {
    const failed = { ...idle, status: 'failed', resumes: true }
    expect(actionRefusal('retry', { ...failed, envState: 'archived' })).toContain('Restore it first')
    expect(actionRefusal('retry', { ...failed, hasCheckout: false })).toContain('Run the workflow again')
    expect(actionRefusal('archive', idle)).toContain('Stop the environment first')
  })
})
