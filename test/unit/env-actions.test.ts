import { describe, expect, it } from 'vitest'
import { envActions, sessionActions, type EnvActionInput, type SessionActionInput } from '#shared/utils/run'

const idle: EnvActionInput = { envState: 'up', operation: null, working: false, hasEnv: true, previewReady: true, previewLost: false }

describe('envActions', () => {
  it.each([
    [{ envState: 'up' }, ['terminal', 'ide', 'stop', 'replaceDbBase']],
    [{ envState: 'up', working: true }, ['terminal', 'ide']],
    [{ envState: 'stopped' }, ['archive', 'reboot', 'replaceDbBase']],
    [{ envState: 'stopped', working: true }, []],
    // The boot of a stopped code session did not finish: the run retries it.
    [{ envState: 'stopped', previewReady: false }, ['archive']],
    [{ envState: 'stopped', previewReady: false, previewLost: true }, ['archive', 'reboot']],
    [{ envState: 'stopped', hasEnv: false, previewReady: false, neverBooted: true }, ['archive', 'startPreview']],
    [{ envState: 'archived' }, ['restore', 'replaceDbBase']],
    [{ envState: 'archived', working: true }, []],
    [{ envState: 'down' }, []],
    [{ envState: 'up', hasEnv: false, previewReady: false }, ['terminal', 'ide', 'stop', 'startPreview']],
    [{ envState: 'up', hasEnv: false, previewReady: false, working: true }, ['terminal', 'ide']],
    [{ envState: 'up', hasEnv: false, previewReady: false, previewLost: true }, ['terminal', 'ide', 'stop', 'bootPreview']],
    [{ envState: 'up', hasEnv: false, previewReady: false, previewLost: true, working: true }, ['terminal', 'ide']],
  ] as const)('%o offers %o', (input, expected) => {
    expect(envActions({ ...idle, ...input })).toEqual(expected)
  })

  it.each(['stopping', 'archiving', 'expiring'] as const)('offers nothing while %s', (operation) => {
    for (const envState of ['down', 'up', 'stopped', 'archived'] as const) {
      expect(envActions({ ...idle, envState, operation, hasEnv: false })).toEqual([])
    }
  })

  it.each(['booting', 'rebooting', 'restoring'] as const)('offers only its cancel while %s, and leaves a run\'s own to the run', (operation) => {
    expect(envActions({ ...idle, operation })).toEqual(['cancel'])
    expect(envActions({ ...idle, operation, working: true })).toEqual([])
  })
})

const finished: SessionActionInput = { ...idle, status: 'success', kind: 'workflow', workflowId: 1, rolledBack: false }
const stoppedBoot: Partial<SessionActionInput> = { envState: 'stopped', hasEnv: false, previewReady: false, status: 'cancelled', workflowId: null, rolledBack: true }

describe('sessionActions', () => {
  it.each([
    ['a running run', { status: 'running', working: true }, ['cancelRun', 'terminal', 'ide'], null],
    ['a failed workflow run', { status: 'failed' }, ['runAgain', 'resume', 'terminal', 'ide', 'stop', 'replaceDbBase'], 'runAgain'],
    ['a cancelled workflow that only boots', { status: 'cancelled', envState: 'stopped', hasEnv: false, previewReady: false, neverBooted: true }, ['runAgain', 'resume', 'archive', 'startPreview'], 'runAgain'],
    ['a failed boot of the session itself', { status: 'failed', workflowId: null }, ['retry', 'terminal', 'ide', 'stop', 'replaceDbBase'], 'retry'],
    ['a cancelled boot of a new session, however often', { ...stoppedBoot, neverBooted: true }, ['archive', 'startPreview'], 'startPreview'],
    ['a cancelled boot of a session that had work', stoppedBoot, ['archive', 'reboot', 'startPreview'], 'startPreview'],
    ['a cancelled boot of an archived session', { ...stoppedBoot, envState: 'archived' }, ['restore', 'startPreview'], null],
    ['a cancelled mention', { status: 'cancelled', kind: 'mention' }, ['terminal', 'ide', 'stop', 'replaceDbBase'], null],
    ['a failed run while the env reboots', { status: 'failed', operation: 'rebooting' }, ['cancel'], null],
  ] as const)('offers %s what it can do next', (_case, input, actions, primaryAction) => {
    expect(sessionActions({ ...finished, ...input })).toEqual({ actions, primaryAction })
  })
})
