import { describe, expect, it } from 'vitest'
import type { ProjectSetup, SetupTurn } from '#shared/utils/setup'
import { setupTimeline } from '~/utils/setup-timeline'

const booted = (status: 'success' | 'cancelled') => ({ status, error: null, startedAt: new Date(0), finishedAt: new Date(16_000) })
const turn = (id: number, values: Partial<SetupTurn>): SetupTurn => ({ id, status: 'success', action: 'start', boot: booted('success'), text: null, doing: null, error: null, ...values })
const events = (...turns: SetupTurn[]) => {
  const setup: ProjectSetup = { sessionId: 1, runId: 1, status: 'working', error: null, turns, requests: [], preview: { hosts: [], online: true, opened: false, busy: null }, settings: {}, pullRequest: null }
  return setupTimeline(setup, '')
}
const icons = (...turns: SetupTurn[]) => events(...turns).map(event => event.icon)

describe('what happened in a setup', () => {
  it('shows one thing at work while the agent ends its turn and the next boot already waits', () => {
    const next = turn(2, { status: 'queued', action: 'check', boot: null })
    expect(icons(turn(1, { status: 'running' }), next)).toEqual(['done', 'working'])
    expect(icons(turn(1, { text: 'Checking it now.' }), next)).toEqual(['done', 'agent', 'working'])
  })

  it('says what the agent runs for as long as it works', () => {
    expect(events(turn(1, { status: 'running', doing: 'npm ci' })).at(-1)).toMatchObject({ message: 'Knecht is working on it.', detail: 'npm ci' })
    expect(events(turn(1, { text: 'Done.', doing: 'npm ci' })).at(-1)!.detail).toBeUndefined()
  })

  it('forgets a cancelled start once the user tests again', () => {
    const cancelled = turn(1, { status: 'failed', boot: booted('cancelled'), error: 'Cancelled' })
    expect(icons(cancelled)).toEqual(['cancelled'])
    expect(icons(cancelled, turn(2, { status: 'running' }))).toEqual(['done', 'working'])
  })
})
