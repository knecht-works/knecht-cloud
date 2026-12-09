import { describe, expect, it } from 'vitest'
import { sessionStatusMeta } from '~/utils/dashboard'

const run = (status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled', envState: 'up' | 'down' | 'stopped' | 'archived' = 'up') =>
  ({ status, envState, previewReady: true, sessionStatus: 'open' as const })

describe('the session badge', () => {
  it('shows a running run behind a queued follow-up', () => {
    expect(sessionStatusMeta([run('queued'), run('running'), run('failed')]).label).toBe('Running')
  })

  it('shows Queued when nothing runs yet', () => {
    expect(sessionStatusMeta([run('queued'), run('success')]).label).toBe('Queued')
  })

  it('shows how the newest run ended once nothing is in flight', () => {
    expect(sessionStatusMeta([run('failed'), run('success')]).label).toBe('Failed')
    expect(sessionStatusMeta([run('success', 'stopped'), run('failed')]).label).toBe('Stopped')
  })
})
