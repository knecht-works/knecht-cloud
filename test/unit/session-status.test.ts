import { describe, expect, it } from 'vitest'
import { projectBadgeMeta, sessionStatusMeta } from '~/utils/dashboard'

const run = (status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled', envState: 'up' | 'down' | 'stopped' | 'archived' = 'up') =>
  ({ status, envState, previewReady: true, sessionStatus: 'open' as const })

describe('the session badge', () => {
  it.each(['success', 'failed', 'cancelled'] as const)('shows the environment, not that the newest run ended as %s', (status) => {
    expect(sessionStatusMeta([run(status, 'up')]).label).toBe('Live')
    expect(sessionStatusMeta([run(status, 'stopped'), run('success')]).label).toBe('Stopped')
    expect(sessionStatusMeta([run(status, 'archived')]).label).toBe('Archived')
  })
})

describe('the project badge', () => {
  const inSession = (sessionId: number, r: ReturnType<typeof run>, sessionStatus: 'open' | 'closed' = 'open') =>
    ({ ...r, sessionId, objects: [], sessionStatus })

  it('has no badge without activity in an open session', () => {
    expect(projectBadgeMeta([inSession(1, run('failed', 'down'), 'closed')])).toBeNull()
    expect(projectBadgeMeta([inSession(1, run('success', 'stopped')), inSession(2, run('success', 'archived'))])).toBeNull()
  })
})
