import { describe, expect, it } from 'vitest'
import { projectBadgeMeta, sessionStatusLine, sessionStatusMeta, sessionTitle, type SessionView } from '~/utils/session'

function session(workState: SessionView['workState'], overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: 1, projectId: 1, project: 'acme/site', status: 'open', needsAnswer: false, envState: 'up', envTransition: null, preview: 'ready', hasPreviewTarget: true,
    previewHosts: [], objects: [], lastActivityAt: null, currentRunId: 1, workState,
    runs: [{
      id: 1, kind: 'workflow', workflow: 'Update', workflowId: 1, title: null, status: workState === 'settled' ? 'success' : workState, startedAt: null, finishedAt: null, createdAt: null,
      retryLogStarts: [], failureDiagnosis: null, failedStep: null, branch: null, prUrl: null, freshContext: false,
    }],
    ...overrides,
  }
}

describe('the session badge', () => {
  it.each(['settled', 'failed', 'cancelled'] as const)('shows the environment, not that the last run ended as %s', (status) => {
    expect(sessionStatusMeta(session(status)).label).toBe('Live')
    expect(sessionStatusMeta(session(status, { envState: 'stopped' })).label).toBe('Stopped')
    expect(sessionStatusMeta(session(status, { envState: 'archived' })).label).toBe('Archived')
  })

  it('calls a running environment live only when it serves a preview', () => {
    expect(sessionStatusMeta(session('settled', { hasPreviewTarget: false })).label).toBe('Up')
    expect(sessionStatusMeta(session('settled', { preview: 'lost' })).label).toBe('Up')
  })
})

it('describes a failed run only until the session went on', () => {
  const failed = session('failed')
  expect(sessionStatusLine(failed)).toContain('failed')
  expect(sessionStatusLine({ ...failed, workState: 'settled' })).toBe('The preview is live and ready to inspect.')
})

describe('a question of the agent', () => {
  it.each(['running', 'settled', 'failed'] as const)('shows on the session and its project over everything else, with the last run %s', (status) => {
    const asking = session(status, { needsAnswer: true, envState: 'stopped' })
    expect(sessionStatusMeta(asking).label).toBe('Needs answer')
    expect(projectBadgeMeta([session('running'), asking])?.label).toBe('Needs answer')
  })
})

describe('the project badge', () => {
  it('has no badge without activity in an open session', () => {
    expect(projectBadgeMeta([session('failed', { envState: 'down', status: 'closed' })])).toBeNull()
    expect(projectBadgeMeta([session('settled', { envState: 'stopped' }), session('settled', { envState: 'archived' })])).toBeNull()
  })
})

it('names a session after what started it, not after a later run', () => {
  const [first] = session('settled').runs
  const boot = { ...first!, id: 2, workflow: 'Boot preview' }
  expect(sessionTitle(session('settled', { currentRunId: 2, runs: [boot, first!] }))).toBe('Update')
})
