import { describe, expect, it } from 'vitest'
import { projectBadgeMeta, sessionStatusMeta, sessionTitle, type SessionView } from '~/utils/session'

function session(status: SessionView['runs'][number]['status'], overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: 1, projectId: 1, project: 'acme/site', status: 'open', needsAnswer: false, envState: 'up', envTransition: null, preview: 'ready', hasPreviewTarget: true,
    previewHosts: [], objects: [], lastActivityAt: null, currentRunId: 1,
    runs: [{
      id: 1, kind: 'workflow', workflow: 'Update', workflowId: 1, title: null, status, startedAt: null, finishedAt: null, createdAt: null,
      retryLogStarts: [], failureDiagnosis: null, failedStep: null, branch: null, prUrl: null, freshContext: false,
    }],
    ...overrides,
  }
}

describe('the session badge', () => {
  it.each(['success', 'failed', 'cancelled'] as const)('shows the environment, not that the last run ended as %s', (status) => {
    expect(sessionStatusMeta(session(status)).label).toBe('Live')
    expect(sessionStatusMeta(session(status, { envState: 'stopped' })).label).toBe('Stopped')
    expect(sessionStatusMeta(session(status, { envState: 'archived' })).label).toBe('Archived')
  })

  it('calls a running environment live only when it serves a preview', () => {
    expect(sessionStatusMeta(session('success', { hasPreviewTarget: false })).label).toBe('Up')
    expect(sessionStatusMeta(session('success', { preview: 'lost' })).label).toBe('Up')
  })
})

describe('a question of the agent', () => {
  it.each(['running', 'success', 'failed'] as const)('shows on the session and its project over everything else, with the last run %s', (status) => {
    const asking = session(status, { needsAnswer: true, envState: 'stopped' })
    expect(sessionStatusMeta(asking).label).toBe('Needs answer')
    expect(projectBadgeMeta([session('running'), asking])?.label).toBe('Needs answer')
  })
})

describe('the project badge', () => {
  it('has no badge without activity in an open session', () => {
    expect(projectBadgeMeta([session('failed', { envState: 'down', status: 'closed' })])).toBeNull()
    expect(projectBadgeMeta([session('success', { envState: 'stopped' }), session('success', { envState: 'archived' })])).toBeNull()
  })
})

it('names a session after what started it, not after a later run', () => {
  const [first] = session('success').runs
  const boot = { ...first!, id: 2, workflow: 'Boot preview' }
  expect(sessionTitle(session('success', { currentRunId: 2, runs: [boot, first!] }))).toBe('Update')
})
