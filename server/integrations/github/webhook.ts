import { emptyInputs, type TriggerInputs } from '#server/utils/inputs'
import type { SessionObject } from '#server/utils/sessions'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import { conditionsPass, objectVersion, triggerEvent } from '#server/integrations/trigger-config'
import { GIT_EXACT_FILTERS as EXACT } from '#server/integrations/git-trigger-form'
import type { TriggerMatch } from '#server/integrations/types'

export interface GithubPayload {
  action?: string
  repository?: { id?: number, full_name?: string }
  ref?: string
  sender?: { login?: string }
  pull_request?: GithubSubject & {
    draft?: boolean
    merged?: boolean
    head?: { ref?: string, repo?: { full_name?: string } | null }
    base?: { ref?: string }
  }
  issue?: GithubSubject & {
    pull_request?: object
  }
  comment?: { id?: number, body?: string, user?: { id?: number, login?: string, type?: string } }
  label?: { name?: string }
  assignee?: { login?: string }
}

export interface GithubSubject {
  number?: number
  title?: string
  body?: string | null
  html_url?: string
  state?: string
  updated_at?: string
  user?: { login?: string }
  assignees?: { login?: string }[]
  labels?: { name?: string }[]
}

function subjectInputs(event: string, subject: GithubSubject | undefined): TriggerInputs {
  return {
    ...emptyInputs(event),
    identifier: String(subject?.number ?? ''),
    title: subject?.title ?? '',
    body: subject?.body ?? '',
    url: subject?.html_url ?? '',
    status: subject?.state ?? '',
    assignee: subject?.assignees?.[0]?.login ?? '',
    labels: (subject?.labels ?? []).flatMap(l => l.name ? [l.name] : []),
    author: subject?.user?.login ?? '',
  }
}

function subjectFields(subject: GithubSubject | undefined): Record<string, string[]> {
  return {
    author: [subject?.user?.login ?? ''],
    assignee: (subject?.assignees ?? []).map(a => a.login ?? ''),
    label: (subject?.labels ?? []).map(l => l.name ?? ''),
  }
}

function labelFires(c: TriggerConfig, payload: GithubPayload): boolean {
  const name = payload.label?.name
  return !!name && !!triggerEvent(c, 'labeled')?.values?.includes(name)
}

function pullRequestFires(c: TriggerConfig, payload: GithubPayload): boolean {
  const action = payload.action ?? ''
  if (action === 'opened' || action === 'reopened') return !!triggerEvent(c, 'opened')
  if (action === 'ready_for_review') return !!triggerEvent(c, 'ready_for_review')
  if (action === 'synchronize') return !!triggerEvent(c, 'pushed')
  if (action === 'labeled') return labelFires(c, payload)
  if (action === 'closed') return !!payload.pull_request?.merged && !!triggerEvent(c, 'merged')
  return false
}

function issueFires(c: TriggerConfig, payload: GithubPayload): boolean {
  const action = payload.action ?? ''
  if (action === 'opened' || action === 'reopened') return !!triggerEvent(c, 'opened')
  if (action === 'labeled') return labelFires(c, payload)
  if (action === 'assigned') {
    const login = payload.assignee?.login ?? ''
    return !!login && !!triggerEvent(c, 'assigned')?.values?.includes(login)
  }
  return false
}

function fromRepo(payload: GithubPayload): boolean {
  const headRepo = payload.pull_request?.head?.repo?.full_name
  return !!headRepo && headRepo === payload.repository?.full_name
}

export function matchGithubEvent(c: TriggerConfig, event: string, payload: GithubPayload): TriggerMatch | null {
  if (event === 'pull_request' && c.kind === 'pull_request') {
    const pr = payload.pull_request
    if (!pullRequestFires(c, payload)) return null
    const head = pr?.head?.ref ?? ''
    const fields = { ...subjectFields(pr), draft: [pr?.draft ? 'draft' : 'ready'], base: [pr?.base?.ref ?? ''], head: [head] }
    if (!conditionsPass(c, fields, EXACT)) return null
    return {
      // The conditions are about the pull request; the run checks out its head. A fork's head ref
      // names no branch of ours, so it must not reach the session working on a branch of that name.
      branch: head && fromRepo(payload) ? head : null,
      base: pr?.base?.ref || null,
      inputs: subjectInputs(event, pr),
      object: githubObject('pull_request', pr),
      version: objectVersion(pr?.updated_at),
      existingSessionOnly: payload.action === 'closed',
    }
  }

  if (event === 'issues' && c.kind === 'issue') {
    if (!issueFires(c, payload) || !conditionsPass(c, subjectFields(payload.issue), EXACT)) return null
    return {
      branch: null,
      inputs: subjectInputs(event, payload.issue),
      object: githubObject('issue', payload.issue),
      version: objectVersion(payload.issue?.updated_at),
    }
  }

  return null
}

export function githubObject(kind: SessionObject['kind'], subject: GithubSubject | undefined): SessionObject | null {
  if (typeof subject?.number !== 'number') return null
  return {
    integration: 'github',
    kind,
    key: String(subject.number),
    url: subject.html_url,
    title: subject.title ?? undefined,
  }
}
