import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { matchGithubEvent, type GithubPayload } from '#server/integrations/github/webhook'
import type { TriggerConfig, TriggerEventConfig } from '#shared/utils/trigger-form'
import { allOf, noneOf } from '../helpers/trigger-conditions'

// Real deliveries of knecht-works/test-craftcms, captured with KNECHT_DUMP_WEBHOOKS=1.
// Each case names the fixtures a trigger fires on; every other fixture must not.
const DIR = new URL('../fixtures/webhooks/github/', import.meta.url)
const fixtures = readdirSync(DIR).map((file) => {
  const { headers, body } = JSON.parse(readFileSync(new URL(file, DIR), 'utf8'))
  return { name: file.replace(/\.json$/, ''), event: headers['x-github-event'] as string, payload: body as GithubPayload }
})

const issue = (event: TriggerEventConfig, conditions: TriggerConfig['conditions'] = []): TriggerConfig => ({ kind: 'issue', event, conditions })
const pr = (event: TriggerEventConfig, conditions: TriggerConfig['conditions'] = []): TriggerConfig => ({ kind: 'pull_request', event, conditions })

function firing(...configs: TriggerConfig[]): string[] {
  return fixtures.filter(f => configs.some(c => matchGithubEvent(c, f.event, f.payload))).map(f => f.name).sort()
}

describe('github issue deliveries', () => {
  it('assigned fires on the exact login', () => {
    expect(firing(issue({ type: 'assigned', values: ['samuelreichor'] }))).toEqual(['issues-assigned-32', 'issues-assigned-33', 'issues-assigned-36'])
    expect(firing(issue({ type: 'assigned', values: ['SamuelReichor'] }))).toEqual([])
    expect(firing(issue({ type: 'assigned', values: ['someone-else'] }))).toEqual([])
  })

  it('author and label conditions read the issue', () => {
    expect(firing(issue({ type: 'opened' }, allOf({ author: ['samuelreichor'] })))).toEqual(['issues-opened-32', 'issues-opened-33', 'issues-opened-36', 'issues-reopened-32'])
    expect(firing(issue({ type: 'opened' }, noneOf({ author: ['samuelreichor'] })))).toEqual([])
    expect(firing(issue({ type: 'labeled', values: ['Feature/API'] }, allOf({ label: ['bug'] })))).toEqual(['issues-labeled-32-feature-api'])
  })
})

describe('github pull request deliveries', () => {
  it('ready for review fires when a draft is marked ready, never when a PR becomes a draft', () => {
    expect(firing(pr({ type: 'ready_for_review' }))).toEqual(['pull_request-ready_for_review-28', 'pull_request-ready_for_review-34'])
  })
})

describe('github deliveries no trigger fires on', () => {
  it('lists every delivery that fires nothing, whatever the trigger', () => {
    const labels = ['bug', 'enhancement', 'documentation', 'Feature/API']
    const anything = [
      issue({ type: 'opened' }),
      issue({ type: 'labeled', values: labels }),
      issue({ type: 'assigned', values: ['samuelreichor'] }),
      pr({ type: 'opened' }),
      pr({ type: 'ready_for_review' }),
      pr({ type: 'pushed' }),
      pr({ type: 'labeled', values: labels }),
    ]
    const silent = fixtures.filter(f => anything.every(c => !matchGithubEvent(c, f.event, f.payload))).map(f => f.name).sort()
    expect(silent).toEqual([
      'issue_comment-created-32-bot',
      'issue_comment-created-32-mention',
      'issue_comment-created-34-bot',
      'issue_comment-created-34-mention',
      'issues-closed-31',
      'issues-closed-32',
      'issues-field_added-33',
      'issues-field_added-33-2',
      'issues-field_added-36',
      'issues-field_added-36-2',
      'issues-field_removed-33',
      'issues-field_removed-33-2',
      'issues-typed-33',
      'issues-typed-36',
      'issues-unlabeled-32-enhancement',
      'issues-untyped-33',
      'pull_request-assigned-35',
      'pull_request-closed-28',
      'pull_request-converted_to_draft-28',
      'pull_request-review_request_removed-35',
      'pull_request-review_requested-34',
      'pull_request-review_requested-35',
      'pull_request-unassigned-35',
      'pull_request-unlabeled-35-bug',
      'pull_request-unlabeled-35-documentation',
      'push-23f7cdd',
    ])
  })
})
