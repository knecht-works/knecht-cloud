import { describe, expect, it } from 'vitest'
import { SETUP_RUN_NAME } from '#shared/utils/setup'
import { nextSteps } from '~/utils/next-steps'
import type { SessionView } from '~/utils/session'

type Session = Parameters<typeof nextSteps>[0][number]

const session = (id: number, workflow: string, pullRequest?: { closed: boolean }): Session => ({
  id,
  runs: [{ workflow }] as SessionView['runs'],
  objects: (pullRequest ? [{ kind: 'pull_request', integration: 'github', key: '3', url: 'https://github.test/pull/3', closed: pullRequest.closed }] : []) as SessionView['objects'],
})

const open = (sessions: Session[], has = { tracker: false, securityWorkflow: false }) =>
  nextSteps(sessions, has).filter(step => !step.done).map(step => step.id)

describe('the next steps of a project', () => {
  it('start with the pull request of the setup, until it is merged', () => {
    expect(open([session(1, SETUP_RUN_NAME, { closed: false })])).toEqual(['merge', 'task', 'tracker', 'security'])
    expect(open([session(1, SETUP_RUN_NAME, { closed: true })])).toEqual(['task', 'tracker', 'security'])
    expect(nextSteps([session(1, SETUP_RUN_NAME, { closed: false })], { tracker: false, securityWorkflow: false })[0]).toMatchObject({ href: 'https://github.test/pull/3' })
  })

  it('leave out the pull request when the setup needed none or was skipped', () => {
    expect(nextSteps([session(1, SETUP_RUN_NAME)], { tracker: false, securityWorkflow: false }).map(step => step.id)).toEqual(['task', 'tracker', 'security'])
    expect(nextSteps([], { tracker: false, securityWorkflow: false }).map(step => step.id)).toEqual(['task', 'tracker', 'security'])
  })

  it('do not count the session of the setup as the first task', () => {
    expect(open([session(1, SETUP_RUN_NAME)])).toContain('task')
    expect(open([session(2, 'New Preview Session'), session(1, SETUP_RUN_NAME)])).not.toContain('task')
  })

  it('list what is done above what is open', () => {
    expect(nextSteps([session(1, SETUP_RUN_NAME, { closed: false })], { tracker: false, securityWorkflow: true }).map(step => step.id))
      .toEqual(['security', 'merge', 'task', 'tracker'])
  })

  it('are all done once Knecht has work, a tracker and the security workflow', () => {
    expect(open([session(2, 'Fix a bug'), session(1, SETUP_RUN_NAME, { closed: true })], { tracker: true, securityWorkflow: true })).toEqual([])
  })
})
