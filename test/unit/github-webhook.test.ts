import { describe, expect, it } from 'vitest'
import { githubObject, matchGithubEvent, type GithubPayload } from '#server/integrations/github/webhook'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import { allOf, noneOf } from '../helpers/trigger-conditions'

function trigger(overrides: Partial<TriggerConfig>): TriggerConfig {
  return { kind: 'pull_request', event: { type: 'opened' }, conditions: [], ...overrides }
}

function pr(action: string, overrides: GithubPayload['pull_request'] = {}, extra: GithubPayload = {}): GithubPayload {
  return { action, pull_request: { number: 1, head: { ref: 'feat' }, base: { ref: 'main' }, user: { login: 'sam' }, ...overrides }, ...extra }
}

describe('matchGithubEvent objects', () => {
  it('a pull request from the repo carries its head branch, one from a fork none', () => {
    const repository = { full_name: 'acme/site' }
    const own = pr('opened', { head: { ref: 'knecht/session-3', repo: repository } }, { repository })
    const fork = pr('opened', { head: { ref: 'knecht/session-3', repo: { full_name: 'mallory/site' } } }, { repository })
    const deletedFork = pr('opened', { head: { ref: 'knecht/session-3', repo: null } }, { repository })
    expect(matchGithubEvent(trigger({}), 'pull_request', own)!.branch).toBe('knecht/session-3')
    expect(matchGithubEvent(trigger({}), 'pull_request', fork)!.branch).toBeNull()
    expect(matchGithubEvent(trigger({}), 'pull_request', deletedFork)!.branch).toBeNull()
  })

  it('a pull request carries its base branch, a fork too', () => {
    const fork = pr('opened', { base: { ref: 'develop' }, head: { ref: 'feat', repo: { full_name: 'mallory/site' } } }, { repository: { full_name: 'acme/site' } })
    expect(matchGithubEvent(trigger({}), 'pull_request', fork)!.base).toBe('develop')
  })

  it('githubObject refuses payloads without a number', () => {
    expect(githubObject('issue', {})).toBeNull()
    expect(githubObject('pull_request', undefined)).toBeNull()
  })
})

describe('matchGithubEvent events and filters', () => {
  const fires = (c: TriggerConfig, payload: GithubPayload, event = 'pull_request') => matchGithubEvent(c, event, payload) !== null

  it('filters on author and labels, every filter has to hold', () => {
    const bots = ['renovate[bot]', 'dependabot[bot]']
    expect(fires(trigger({ conditions: noneOf({ author: bots }) }), pr('opened', { user: { login: 'renovate[bot]' } }))).toBe(false)
    expect(fires(trigger({ conditions: noneOf({ author: bots }) }), pr('opened'))).toBe(true)
    expect(fires(trigger({ conditions: allOf({ author: bots }) }), pr('opened'))).toBe(false)
    expect(fires(trigger({ conditions: noneOf({ author: ['*[bot]'] }) }), pr('opened', { user: { login: 'renovate[bot]' } }))).toBe(false)
    expect(fires(trigger({ conditions: allOf({ author: ['*[bot]'] }) }), pr('opened', { user: { login: 'renovate[bot]' } }))).toBe(true)
    expect(fires(trigger({ conditions: allOf({ label: ['bug', 'ui'] }) }), pr('opened', { labels: [{ name: 'ui' }] }))).toBe(true)
    expect(fires(trigger({ conditions: allOf({ label: ['area/*'] }) }), pr('opened', { labels: [{ name: 'area/ui' }] }))).toBe(false)
    expect(fires(trigger({ conditions: allOf({ label: ['bug'], base: ['main'] }) }), pr('opened', { labels: [{ name: 'ui' }] }))).toBe(false)
  })
})
