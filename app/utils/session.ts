import type { AgentRequest } from '#shared/utils/agent-requests'
import { isActiveStatus, type RunDiagnosis, type RunKind, type WorkState } from '#shared/utils/run'
import type { EnvState, EnvTransition, PreviewState, PrimaryAction, SessionAction } from '#shared/utils/session'
import type { IntegrationId, ObjectKind } from '#shared/utils/integrations'
import type { RunStatus } from '#shared/utils/status'
import { NEEDS_ANSWER_META, RUN_STATUS_META, sessionObjectMeta, type RunStatusMeta } from '~/utils/dashboard'

type TimeValue = string | number | Date | null

export interface SessionObject {
  integration: IntegrationId
  kind: ObjectKind
  key: string
  title: string | null
  url: string | null
  closed: boolean
}

export interface SessionRun {
  id: number
  kind: RunKind
  workflow: string
  workflowId: number | null
  title: string | null
  status: RunStatus
  startedAt: TimeValue
  finishedAt: TimeValue
  createdAt: TimeValue
  retryLogStarts: number[]
  failureDiagnosis: RunDiagnosis | null
  failedStep: string | null
  branch: string | null
  prUrl: string | null
  freshContext: boolean
}

export interface SessionView {
  id: number
  projectId: number
  project: string
  status: 'open' | 'closed'
  needsAnswer: boolean
  envState: EnvState
  envTransition: EnvTransition | null
  preview: PreviewState
  hasPreviewTarget: boolean
  previewHosts: string[]
  objects: SessionObject[]
  lastActivityAt: TimeValue
  currentRunId: number
  workState: WorkState
  // Newest first.
  runs: SessionRun[]
}

export interface SessionDetail extends SessionView {
  actions: SessionAction[]
  primaryAction: PrimaryAction | null
  requests: AgentRequest[]
  archiveExpiresAt: string | null
}

// Without its status: whether the session still has to do with how the run ended is its workState.
export type CurrentRun = Omit<SessionRun, 'status'>

export function sessionRun({ runs, currentRunId }: Pick<SessionView, 'runs' | 'currentRunId'>): CurrentRun {
  return runs.find(r => r.id === currentRunId)!
}

export function previewOnline(s: Pick<SessionView, 'envState' | 'preview' | 'hasPreviewTarget'>): boolean {
  return s.envState === 'up' && s.preview === 'ready' && s.hasPreviewTarget
}

const ENV_META: Record<EnvState, RunStatusMeta> = {
  up: { dot: 'primary', text: 'var(--text-primary)', label: 'Up' },
  stopped: { dot: 'neutral', text: 'var(--text-muted)', label: 'Stopped' },
  archived: { dot: 'neutral', text: 'var(--text-muted)', label: 'Archived' },
  down: { dot: 'neutral', text: 'var(--text-muted)', label: 'Idle' },
}

const TRANSITION_LABEL: Record<EnvTransition, string> = {
  waiting: 'Waiting',
  booting: 'Booting',
  stopping: 'Stopping',
  rebooting: 'Starting',
  restoring: 'Restoring',
  archiving: 'Archiving',
  expiring: 'Expiring',
}

// The session's own state: a question to the user, else what it is doing, else its environment. How its runs ended shows on the runs.
export function sessionStatusMeta(s: SessionView): RunStatusMeta {
  if (s.needsAnswer) return NEEDS_ANSWER_META
  if (isActiveStatus(s.workState)) return RUN_STATUS_META[s.workState]
  if (s.envTransition) return { dot: 'orange', text: 'var(--status-orange)', label: TRANSITION_LABEL[s.envTransition] }
  if (previewOnline(s)) return { ...ENV_META.up, label: 'Live' }
  if (s.envState === 'down' && s.status === 'closed') return { ...ENV_META.down, label: 'Closed' }
  return ENV_META[s.envState]
}

const PROJECT_BADGE_ORDER = [NEEDS_ANSWER_META.label, 'Running', 'Queued', ...Object.values(TRANSITION_LABEL), 'Live']

// A project has no state of its own: a calm "Stopped" would read as the project being stopped, so only activity earns a badge.
export function projectBadgeMeta(sessions: SessionView[]): RunStatusMeta | null {
  const rank = (m: RunStatusMeta) => PROJECT_BADGE_ORDER.indexOf(m.label)
  return sessions
    .filter(s => s.status !== 'closed')
    .map(sessionStatusMeta)
    .filter(m => rank(m) >= 0)
    .sort((a, b) => rank(a) - rank(b))[0] ?? null
}

// Named after its object, else after what started it: a later run, such as a started preview, has no title of its own.
export function sessionTitle(s: Pick<SessionView, 'objects' | 'runs'>): string {
  const o = s.objects[0]
  if (o) return o.title ?? `${sessionObjectMeta(o.integration, o.kind).prefix}${o.key}`
  return s.runs.find(r => r.title)?.title ?? s.runs.at(-1)!.workflow
}

// What started the session is its first run; later ones are follow-ups such as mentions.
// A session started by hand has no workflow and is named "New Preview Session" or "New Code Session".
export function sessionOrigin(s: Pick<SessionView, 'objects' | 'runs'>): string | null {
  const first = s.runs.at(-1)!
  if (first.kind !== 'workflow') return first.workflow.replace(/^New /, '')
  return first.workflow === sessionTitle(s) ? null : first.workflow
}

export function sessionTicket(s: Pick<SessionView, 'objects'>): SessionObject | undefined {
  return s.objects.find(o => o.kind !== 'pull_request')
}

export function sessionBranch(s: Pick<SessionView, 'runs'>): string | null {
  return s.runs.find(r => r.branch)?.branch ?? null
}

export interface SessionPr {
  // '#12', or empty for one only known by its link.
  ref: string
  url: string
  closed: boolean
}

export function sessionPrs(s: Pick<SessionView, 'objects' | 'runs'>): SessionPr[] {
  const attached = s.objects
    .filter(o => o.kind === 'pull_request' && o.url)
    .map(o => ({ ref: `${sessionObjectMeta(o.integration, o.kind).prefix}${o.key}`, url: o.url!, closed: o.closed }))
  if (attached.length) return attached
  const url = s.runs.find(r => r.prUrl)?.prUrl
  return url ? [{ ref: '', url, closed: false }] : []
}

export function runFailureLine(run: Pick<SessionRun, 'failureDiagnosis' | 'failedStep'>): string {
  if (run.failureDiagnosis?.state === 'pending') return 'Knecht is looking into why the last run failed.'
  return run.failureDiagnosis?.summary ?? (run.failedStep ? `The last run failed at ${run.failedStep}` : 'The last run failed. Its log shows why.')
}

const TRANSITION_LINE: Partial<Record<EnvTransition, string>> = {
  stopping: 'The environment is shutting down.',
  booting: 'The environment is starting. The preview is back in a moment.',
  rebooting: 'The environment is starting. The preview is back in a moment.',
  restoring: 'The environment is being restored from its archive. This takes a few minutes.',
  archiving: 'The environment is being archived.',
}

export function sessionStatusLine(s: SessionView): string {
  if (s.needsAnswer) return 'Knecht has a question for you. Open the session to answer it.'
  const run = sessionRun(s)
  if (s.envTransition === 'waiting') return 'The server is at its limit. This preview starts as soon as there is room for it.'
  if (s.workState === 'queued') return `${run.workflow} is queued and starts once the runs ahead of it finish.`
  if (s.workState === 'running') return `Working on ${run.workflow} right now.`
  if (s.workState === 'failed') return runFailureLine(run)
  const transition = s.envTransition && TRANSITION_LINE[s.envTransition]
  if (transition) return transition
  if (s.preview === 'none') return 'This session has code only. Start a preview to boot the project.'
  if (s.preview === 'unfinished') return 'The last run was cancelled before the preview was up.'
  if (s.envState === 'stopped') return 'The environment is stopped. Start it or send a follow-up to work in it again.'
  if (s.envState === 'archived') return 'The environment is archived. Start it or send a follow-up to work in it again.'
  if (s.envState === 'down') return 'The environment is gone. Start it or send a follow-up to get a fresh one.'
  if (s.preview === 'lost') return 'The preview is not running. Start it to inspect the project.'
  return s.hasPreviewTarget ? 'The preview is live and ready to inspect.' : 'The environment is up. Open the terminal or the IDE to work in it.'
}
