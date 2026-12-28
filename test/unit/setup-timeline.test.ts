import { describe, expect, it } from 'vitest'
import type { ProjectSetup, SetupAttempt } from '#shared/utils/setup'
import { setupTimeline } from '~/utils/setup-timeline'

const at = (seconds: number) => new Date(seconds * 1000)
const boot = (status: NonNullable<SetupAttempt['boot']>['status'], error: string | null = null) =>
  ({ status, error, logStart: 0, startedAt: at(0), finishedAt: status === 'running' ? null : at(80) })
const attempt = (id: number, over: Partial<SetupAttempt>): SetupAttempt => ({ id, status: 'success', boot: null, answered: false, message: null, error: null, ...over })
const setup = (attempts: SetupAttempt[], over: Partial<ProjectSetup> = {}): ProjectSetup => ({
  sessionId: 1, runId: 1, status: 'working', error: null, attempts, envRequests: [], questions: [],
  preview: { hosts: [], online: false, busy: null }, changes: [], pullRequest: null, ...over,
})

describe('the timeline of a setup', () => {
  it('shows the command that runs', () => {
    const running = setup([attempt(1, { status: 'running', boot: boot('running') })])
    expect(setupTimeline(running, '▶ ddev composer install\n▶ ddev npm run build\nbuilding\n')).toMatchObject([
      { icon: 'working', title: 'Boot 1', detail: 'ddev npm run build' },
    ])
  })

  it('does not show the end of the last boot for one that waits', () => {
    const waiting = setup([
      attempt(1, { boot: boot('failed', 'exit 1'), message: 'Fixed.' }),
      attempt(2, { status: 'queued' }),
    ])
    expect(setupTimeline(waiting, '▶ ddev npm run build\n').at(-1)).toMatchObject({ title: 'Boot 2', detail: 'Starts in a moment' })
  })

  it('says that it waits for room on the server', () => {
    const full = setup([attempt(1, { status: 'running', boot: boot('running') })], { preview: { hosts: [], online: false, busy: 'waiting' } })
    expect(setupTimeline(full, '')[0]!.detail).toBe('Waiting for room on the server')
  })

  it('tells a failure, the repair and the boot after it', () => {
    const repaired = setup([
      attempt(1, { boot: boot('failed', 'exit 1'), message: 'The build needs **Node 22**.\nI set `nodeVersion`.' }),
      attempt(2, { boot: boot('success') }),
    ], { status: 'up' })
    expect(setupTimeline(repaired, '')).toMatchObject([
      { icon: 'failed', title: 'Boot 1 failed', detail: 'exit 1' },
      { icon: 'agent', message: 'The build needs Node 22. I set nodeVersion.' },
      { icon: 'done', title: 'Boot 2 is up', detail: '1m 20s' },
    ])
  })

  it('shows that the agent works, and why it stopped', () => {
    const failed = { boot: boot('failed', 'exit 1') }
    expect(setupTimeline(setup([attempt(1, { status: 'running', ...failed })]), '').at(-1)).toMatchObject({ icon: 'working' })
    expect(setupTimeline(setup([attempt(1, { status: 'failed', error: 'No credit left', ...failed })]), '').at(-1)).toMatchObject({ title: 'The repair stopped', detail: 'No credit left' })
  })

  it('shows a turn that goes on with an answer, and does not count it as a boot', () => {
    const answered = setup([
      attempt(1, { boot: boot('failed', 'exit 1'), message: 'The database is empty.' }),
      attempt(2, { answered: true, message: 'I set up a new site.' }),
      attempt(3, { boot: boot('success') }),
    ], { status: 'up' })
    expect(setupTimeline(answered, '').slice(2)).toMatchObject([
      { title: 'You answered' },
      { icon: 'agent', message: 'I set up a new site.' },
      { title: 'Boot 2 is up' },
    ])
  })

  it('tells a failure before the boot from a cancelled one', () => {
    expect(setupTimeline(setup([attempt(1, { status: 'failed', error: 'No space left' })]), '')).toMatchObject([{ title: 'Boot 1 failed', detail: 'No space left' }])
    expect(setupTimeline(setup([attempt(1, { status: 'failed', error: 'Cancelled' })]), '')).toMatchObject([{ title: 'Boot 1 was cancelled' }])
  })

  it('shows only the checkout error without a checkout', () => {
    expect(setupTimeline(setup([attempt(1, {})], { error: 'Branch not found' }), '')).toMatchObject([{ title: 'Checkout failed', detail: 'Branch not found' }])
  })
})
