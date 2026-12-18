import { describe, expect, it } from 'vitest'
import { projectBadgeMeta, sessionStatusMeta } from '~/utils/dashboard'

const run = (status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled', envState: 'up' | 'down' | 'stopped' | 'archived' = 'up') =>
  ({ status, envState, previewReady: true, sessionStatus: 'open' as const })

describe('the session badge', () => {
  it('shows Cancelled when the newest run was cancelled and the environment is not up', () => {
    expect(sessionStatusMeta([run('cancelled', 'stopped'), run('success')]).label).toBe('Cancelled')
    expect(sessionStatusMeta([run('cancelled', 'up')]).label).toBe('Live')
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
