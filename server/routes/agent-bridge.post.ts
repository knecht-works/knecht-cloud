import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { z } from 'zod'
import type { Project, Session } from '#server/db/schema'
import { currentBranch, pushBranch } from '#server/daemon/git'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { checkoutEnv, referToSessionUrls } from '#server/daemon/ddev'
import { adoptDatabase, changedFiles, changesNote, checkRefusal, isInSetup, setupResult, unknownFiles } from '#server/daemon/setup'
import { getIntegration, type Integration } from '#server/integrations'
import { addressee, applyLabels, moveToStatus } from '#server/integrations/capabilities'
import { verifyBridgeToken } from '#server/utils/agent-bridge'
import { gitProvider } from '#server/git'
import { brokenLinksMessage, brokenPreviewLinks } from '#server/utils/preview-links'
import { attachPullRequest, describeObject, primaryObject, recordAgentReply, sessionObjects, withSessionFooter, withSessionLinks, workObject, type SessionObject } from '#server/utils/sessions'
import { changeMemory } from '#server/utils/memory'
import { ticketFetched } from '#server/utils/object-freshness'
import { writeObjectSnapshot } from '#server/utils/object-snapshot'
import { sessionCheckoutDir } from '#server/utils/storage'
import { getProject, updateProjectConfig } from '#server/stores/projects'
import { getWorkflowRow } from '#server/stores/workflows'
import { getSessionRow, isBaseBranch, sessionBase, updateSession } from '#server/stores/sessions'
import { answersThread, createFollowup, getExecutingRun, getRunningFollowup, queuedAgentFollowup } from '#server/stores/followups'
import { latestSessionRun, getRunningWorkflowRun, updateRun, appendRunLog } from '#server/stores/runs'
import { logLinesSchema, readSessionLogs } from '#server/utils/session-logs'
import { addRequest, openRequests, waitsForAnswer, withdrawEnvRequest } from '#server/stores/agent-requests'
import { ENV_KEY_PATTERN } from '#shared/utils/env'
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'
import { PREVIEW_ACTIONS, type PreviewAction } from '#shared/utils/followup'
import { setResponseStatus, setHeader, defineEventHandler, getHeader, readBody } from 'h3'

// POST /agent-bridge → what the in-sandbox agent can NOT do on its own.
// Plain git works inside the sandbox (the session's checkout is a
// self-contained clone, daemon/git.ts), so the bridge is down to a few ops,
// called by the CLIs mounted into the web container:
//   - `credential` (knecht-git): the git credential helper's token source;
//     hands plain git a repo-scoped ~1h installation token for push/fetch.
//   - `open-pr` (knecht-git): pushes the checkout's current branch and opens
//     a pull request (a GitHub API call the sandbox has no other path to),
//     and syncs the session's branch (+ the newest run's branch/prUrl) so
//     the dashboard shows them.
//   - `context` (knecht-object): the live state of the session's object, or
//     of a linked one by key, for the agent to read before it works on a mention.
//   - `comment` (knecht-reply), `label` (knecht-label), `status`
//     (knecht-status): act on a session object (`on`, else where the work came
//     from, the ticket for status) through the capabilities
//     of its integration (ADR 0007). Object sessions only; a workflow can opt
//     its runs out (workflows.repliesEnabled). The bridge is where the
//     boundary is enforced: a raw provider token could not be narrowed to
//     "comment, label, transition, nothing else".
//   - `logs` (knecht-logs): the output of the session's containers, which
//     docker keeps on the host, and the last boot's log.
//   - `preview` (knecht-preview): queues an agent follow-up that boots,
//     restarts or rebuilds the session's preview and then continues the
//     agent's work. Each replaces the container the agent runs in, so it
//     cannot happen mid-turn.
//   - `ask-env`, `ask`, `withdraw` (knecht-ask): what only the user has or may
//     decide. The dashboard shows it in a card, so only its own tasks ask.
//     An env value goes to the project, never here.
//   - `memory-list`, `memory-add`, `memory-edit`, `memory-delete` (knecht-project-memory,
//     and knecht-subagent-memory with a `knecht`): the notes of the project or of a Knecht.
//   - `setup-check`, `setup-done` (knecht-setup): the last steps of a project
//     setup, only in its session.
// Outside /api on purpose: the session gate (server/middleware/auth.ts) skips
// non-API paths, and this route authenticates with its own per-session token
// (server/utils/agent-bridge.ts) instead. The x-knecht-run-id header carries
// the SESSION id (historical wire name, kept so tokens baked into
// pre-session checkouts stay valid). A sandbox holder can push to any branch
// of the session's repo; branch protection on the repo guards the default
// branch.

const bodySchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('credential') }),
  z.object({ op: z.literal('open-pr'), title: z.string().min(1), body: z.string().optional() }),
  z.object({ op: z.literal('comment'), body: z.string().min(1), newThread: z.boolean().optional(), on: z.string().min(1).optional() }),
  z.object({ op: z.literal('label'), add: z.array(z.string().min(1)).optional(), remove: z.array(z.string().min(1)).optional(), on: z.string().min(1).optional() }),
  z.object({ op: z.literal('status'), status: z.string().min(1), on: z.string().min(1).optional() }),
  z.object({ op: z.literal('context'), key: z.string().min(1).optional() }),
  z.object({ op: z.literal('preview'), action: z.enum(['start', 'restart', 'rebuild']).default('start'), task: z.string().optional() }),
  z.object({ op: z.literal('logs'), source: z.string().min(1).default('web'), lines: logLinesSchema }),
  z.object({
    op: z.literal('ask-env'),
    key: z.string().regex(ENV_KEY_PATTERN, 'the key is only the name of an env variable, such as STRIPE_KEY, never its value'),
    reason: z.string().trim().min(1, 'say in one sentence why the value is needed').max(120, 'keep the reason under 80 characters'),
    suggested: z.string().trim().max(1000).optional(),
  }),
  z.object({ op: z.literal('withdraw'), key: z.string() }),
  z.object({
    op: z.literal('ask'),
    kind: z.enum(['question', 'dump', 'database']),
    text: z.string().trim().min(1, 'the text is empty').max(140, 'keep the text under 100 characters'),
    options: z.array(z.string().trim().min(1).max(30, 'keep an option under 20 characters')).max(4, 'at most 4 options').default([]),
  }),
  z.object({ op: z.literal('memory-list'), knecht: z.string().optional() }),
  z.object({ op: z.literal('memory-add'), knecht: z.string().optional(), text: z.string() }),
  z.object({ op: z.literal('memory-edit'), knecht: z.string().optional(), id: z.number().int(), text: z.string() }),
  z.object({ op: z.literal('memory-delete'), knecht: z.string().optional(), id: z.number().int() }),
  z.object({ op: z.literal('setup-check'), emptyDatabase: z.boolean().default(false), withoutDevServer: z.boolean().default(false) }),
  z.object({ op: z.literal('setup-done') }),
])

// Replies are plain text: the CLI prints the body verbatim to the agent, and
// a non-2xx status makes it exit non-zero. No JSON parsing in the sandbox.
function reply(event: H3Event, code: number, text: string): string {
  setResponseStatus(event, code)
  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  return text.endsWith('\n') ? text : `${text}\n`
}

export default defineEventHandler(async (event) => {
  const sessionId = Number(getHeader(event, 'x-knecht-run-id') ?? '')
  const token = getHeader(event, 'x-knecht-token') ?? ''
  if (!Number.isInteger(sessionId) || sessionId <= 0 || !verifyBridgeToken(sessionId, token)) {
    return reply(event, 401, 'invalid bridge credentials')
  }

  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  if (!session || !project) return reply(event, 404, 'session not found')

  const dir = sessionCheckoutDir(sessionId)
  if (!existsSync(join(dir, '.git'))) {
    return reply(event, 409, 'the session has no checkout (environment torn down)')
  }

  // Bridge activity lands in the log of the run doing the work, else the session's newest run:
  // a review the agent's own PR queued must not get the log of the run that opened it.
  const run = getExecutingRun(sessionId) ?? latestSessionRun(sessionId)
  const log = (text: string) => {
    if (run) appendRunLog(run.id, text)
  }

  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    return reply(event, 400, `invalid request: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const body = parsed.data

  try {
    switch (body.op) {
      case 'credential': {
        const { token } = await gitProvider(project).credentials(project)
        log(`\nagent-git: issued a repo credential to in-sandbox git\n`)
        return reply(event, 200, token)
      }
      case 'context': {
        const { integration, object } = requireObject(session, 'primary')
        const target = body.key ? integration.objects.find?.(project, body.key) : object
        if (!target) {
          throw new BridgeError(integration.objects.find
            ? `${body.key} is not in a ${integration.name} project linked to this Knecht project`
            : `loading another object by key is not supported for ${integration.name} yet`)
        }
        return reply(event, 200, await refusable(async () => {
          const context = await integration.objects.context(project, target)
          const fetchedAt = new Date()
          const index = await writeObjectSnapshot(sessionSandbox(sessionId, log), context, fetchedAt)
          if (target === object) ticketFetched(sessionId, fetchedAt)
          return index
        }))
      }
      case 'comment': {
        const { integration, object, label, isWork } = requireObject(session, 'work', body.on)
        requireRepliesEnabled(sessionId)
        const followup = getRunningFollowup(sessionId)
        // Whoever asked lives on the object the work came from; on another object nobody is addressed.
        const target = isWork ? followup?.replyTo ?? addressee(getRunningWorkflowRun(sessionId)?.actor) : null
        // Still addressed to whoever asked, only no longer under their comment.
        const replyTo = body.newThread && target ? { ...target, thread: null } : target
        await requireWorkingLinks(session, body.body)
        const comment = await refusable(() => integration.capabilities.comment(project, object, withSessionLinks(body.body, sessionId, object), replyTo))
        if (isWork) recordAgentReply(sessionId)
        log(`\nagent-reply: commented on ${label}\n`)
        return reply(event, 200, `posted the reply on ${label}${comment.url ? `: ${comment.url}` : ''}`)
      }
      case 'label': {
        const { integration, object, label } = requireObject(session, 'work', body.on)
        requireRepliesEnabled(sessionId)
        const did = await refusable(() => applyLabels(integration, project, object, body.add ?? [], body.remove ?? []))
        log(`\nagent-label: ${did} on ${label}\n`)
        return reply(event, 200, `${did} on ${label}`)
      }
      case 'status': {
        const { integration, object, label } = requireObject(session, 'primary', body.on)
        requireRepliesEnabled(sessionId)
        const did = await refusable(() => moveToStatus(integration, project, object, body.status))
        log(`\nagent-status: ${did} on ${label}\n`)
        return reply(event, 200, `${did} on ${label}`)
      }
      case 'logs': {
        const { text, sources } = await readSessionLogs(sessionId, body.source, body.lines)
        if (text === null) {
          throw new BridgeError(sources.length
            ? `this session has no '${body.source}' log. It has: ${sources.join(', ')}`
            : 'this session has no logs yet: it has not booted a preview')
        }
        return reply(event, 200, text || `the '${body.source}' log is empty`)
      }
      case 'preview': {
        if (body.action === 'start' && session.tier === 'preview' && session.envState === 'up') return reply(event, 200, 'the preview is already running: `ddev describe` shows it. `knecht-preview restart` or `knecht-preview rebuild` boots it again')
        if (body.action !== 'start' && session.tier !== 'preview') throw new BridgeError('this session has no preview yet: `knecht-preview start` boots it')
        const { verb } = PREVIEW_ACTIONS[body.action]
        const task = body.task?.trim()
        queueAction(sessionId, body.action, task ? `What you wanted to do with it: ${task}` : '')
        log(`\nagent-preview: queued a preview ${verb}\n`)
        return reply(event, 200, `queued a preview ${verb}. It replaces this sandbox, so do not reply on the thread yet: finish your turn now with a short note on what you will check. Knecht runs it and then continues this session in a new turn`)
      }
      case 'ask-env': {
        const turn = askingTurn(sessionId)
        const env = checkoutEnv(dir, project, sessionId)
        addRequest(sessionId, { kind: 'env', key: body.key, reason: body.reason, suggested: body.suggested && referToSessionUrls(body.suggested, sessionId, env) }, turn)
        log(`\nagent-ask: asked for ${body.key}\n`)
        return reply(event, 200, `asked the user for ${body.key}. You never see the value here. ${ASKED}`)
      }
      case 'withdraw': {
        askingTurn(sessionId)
        withdrawEnvRequest(sessionId, body.key)
        return reply(event, 200, `the user is not asked for ${body.key} any more`)
      }
      case 'ask': {
        const turn = askingTurn(sessionId)
        const { kind, text, options } = body
        if (kind !== 'question') {
          requireSetup(project, sessionId)
          if (!adoptDatabase(project, session)) throw new BridgeError(`this environment has no database: set stack.database in ${REPO_CONFIG_FILE}, such as mariadb:10.11 or postgres:16, and run \`knecht-preview restart\``)
          if (project.dbDumpPath && project.dbDumpSessionId !== sessionId) throw new BridgeError('the user has saved a database for this project already, and every boot loads it before the boot commands')
        }
        // Saving the database runs the check.
        const unknown = kind === 'database' ? await unknownFiles(sessionId) : null
        if (unknown) throw new BridgeError(unknown)
        addRequest(sessionId, kind === 'question' ? { kind, text, options } : { kind, text }, turn)
        log(`\nagent-ask: ${text}\n`)
        return reply(event, 200, `asked the user. ${ASKED}`)
      }
      case 'memory-list':
      case 'memory-add':
      case 'memory-edit':
      case 'memory-delete': {
        const did = await refusable(async () => changeMemory(session, project, body))
        if (body.op !== 'memory-list') log(`\nagent-memory: ${body.knecht === undefined ? 'project' : `@${body.knecht}`}: ${did}\n`)
        return reply(event, 200, did)
      }
      case 'setup-check': {
        requireSetup(project, sessionId)
        if (openRequests(sessionId).length) throw new BridgeError(ANSWER_FIRST)
        if (session.tier !== 'preview' || session.envState !== 'up') throw new BridgeError('the containers do not run: `knecht-preview start` starts them')
        const refusal = await checkRefusal(project, session, body)
        if (refusal) throw new BridgeError(refusal)
        queueAction(sessionId, 'check')
        return reply(event, 200, `queued a boot from a fresh checkout${changesNote(await changedFiles(session))}. Finish your turn now, Knecht continues in a new one with what it saw`)
      }
      case 'setup-done': {
        requireSetup(project, sessionId)
        if (openRequests(sessionId).length) throw new BridgeError(ANSWER_FIRST)
        const result = await setupResult(project, session)
        if ('refusal' in result) throw new BridgeError(result.refusal)
        updateProjectConfig(project.id, { setup: { sessionId, settings: result.settings } })
        return reply(event, 200, 'the setup is finished and the user sees the result. Finish your turn now')
      }
      case 'open-pr': {
        await requireWorkingLinks(session, body.body ?? '')
        const sandbox = sessionSandbox(sessionId, log)
        const branch = await currentBranch(sandbox)
        if (branch === 'HEAD') {
          throw new BridgeError('refusing to open a PR from a detached HEAD: check out a work branch first (git checkout -b <name>)')
        }
        const base = sessionBase(session, project)
        if (isBaseBranch(branch, session, project)) {
          throw new BridgeError(`refusing to open a PR from the base branch '${branch}': create a work branch first (git checkout -b <name>)`)
        }
        const git = gitProvider(project)
        await pushBranch(sandbox, branch, await git.credentials(project))
        const pr = await git.createPullRequest(project, {
          title: body.title,
          body: withSessionFooter(body.body ?? '', sessionId),
          head: branch,
          base,
        })
        if (!pr) return reply(event, 200, 'no commits on the branch, nothing to open a PR for')
        updateSession(sessionId, { branch })
        attachPullRequest(session, project, pr, body.title)
        if (run) {
          updateRun(run.id, { branch, prUrl: pr.url })
        }
        const did = pr.existing ? 'pushed to existing' : 'opened'
        log(`\nagent-git: ${did} PR #${pr.number}: ${pr.url}\n`)
        return reply(event, 200, `${did} PR #${pr.number}: ${pr.url}`)
      }
    }
  }
  catch (e) {
    const message = e instanceof BridgeError ? e.message : `git operation failed: ${(e as Error).message}`
    return reply(event, e instanceof BridgeError ? 400 : 500, message)
  }
})

class BridgeError extends Error {}

const ANSWER_FIRST = 'the user still has to answer what you asked: finish your turn, Knecht continues once they have'

const ASKED = 'Ask for everything else that is missing now and keep working on what does not depend on it, then finish your turn: once the user has answered everything, Knecht continues this session in a new one'

// A workflow or a mention never waits for someone who may not be there: only tasks from the dashboard ask.
function askingTurn(sessionId: number): number {
  const turn = getRunningFollowup(sessionId)
  if (!turn || answersThread(turn)) {
    throw new BridgeError('nobody would see this: knecht-ask only works in a task from the dashboard. Go on without the answer, and say in your result what is missing')
  }
  return turn.id
}

function requireSetup(project: Project, sessionId: number): void {
  if (!isInSetup(project, sessionId)) throw new BridgeError('this only works while the project is set up')
}

function queueAction(sessionId: number, previewAction: PreviewAction, prompt = ''): void {
  const followup = getRunningFollowup(sessionId)
  if (!followup) throw new BridgeError('knecht-preview works in follow-ups and mentions; a workflow boots its preview with a boot step')
  if (waitsForAnswer(sessionId, followup.id)) throw new BridgeError(ANSWER_FIRST)
  const queued = queuedAgentFollowup({ sessionId })
  if (queued) throw new BridgeError(`Knecht is about to ${queued.previewAction ? `${PREVIEW_ACTIONS[queued.previewAction].verb} the preview` : 'continue this session'} already: finish your turn now`)
  createFollowup({
    sessionId,
    runId: followup.runId,
    prompt,
    model: followup.model,
    requestedBy: followup.requestedBy,
    objectId: followup.objectId,
    origin: 'agent',
    replyTo: followup.replyTo,
    previewAction,
  })
}

// Refused before anything is posted, so the agent can correct the text and send it again.
async function requireWorkingLinks(session: Session, text: string): Promise<void> {
  const broken = await brokenPreviewLinks(session, text)
  if (broken.length) throw new BridgeError(brokenLinksMessage(broken))
}

// Replies go where the running work came from; the ticket (status, context) is the primary object.
function currentObject(sessionId: number, of: 'work' | 'primary'): SessionObject | null {
  if (of === 'primary') return primaryObject(sessionId)
  const work = getRunningFollowup(sessionId) ?? getRunningWorkflowRun(sessionId)
  return workObject(sessionId, work?.objectId)
}

// The object, or a clear refusal: the reply ops only exist on
// sessions that belong to a ticket, issue or PR.
function requireObject(session: Session, of: 'work' | 'primary', key?: string): { integration: Integration, object: SessionObject, label: string, isWork: boolean } {
  const work = currentObject(session.id, of)
  if (!key && of === 'work') requireTargetFromDashboard(session.id)
  const object = key ? objectByKey(session.id, key) : work
  if (!object) {
    throw new BridgeError('this session does not belong to a ticket, issue or pull request, so there is no thread to post on')
  }
  const isWork = work?.integration === object.integration && work.key === object.key
  return { integration: getIntegration(object.integration), object, label: describeObject(object), isWork }
}

// A dashboard message is about the whole session, so no object is the obvious place to post.
function requireTargetFromDashboard(sessionId: number): void {
  const followup = getRunningFollowup(sessionId)
  const fromDashboard = followup?.origin === 'dashboard' || (followup?.origin === 'agent' && !followup.replyTo)
  if (!fromDashboard) return
  const objects = sessionObjects(sessionId)
  if (objects.length > 1) {
    throw new BridgeError(`this task came from the dashboard and the session holds several objects: pass --on <KEY> with one of: ${objects.map(o => o.key).join(', ')}`)
  }
}

function objectByKey(sessionId: number, key: string): SessionObject {
  const objects = sessionObjects(sessionId)
  const wanted = key.replace(/^#/, '').toLowerCase()
  const object = objects.find(o => o.key.toLowerCase() === wanted)
  if (!object) {
    throw new BridgeError(`${key} is not part of this session. Its objects: ${objects.map(o => o.key).join(', ') || 'none'}`)
  }
  return object
}

// A refused change or a failed provider call is the agent's problem to read, not a server fault.
async function refusable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  }
  catch (e) {
    throw new BridgeError((e as Error).message)
  }
}

// The workflow-level opt-out (workflows.repliesEnabled): enforced against
// whatever workflow run is executing in the session right now. Follow-ups
// (no running run) always carry the reply tools.
function requireRepliesEnabled(sessionId: number): void {
  const running = getRunningWorkflowRun(sessionId)
  if (!running?.workflowId) return
  const workflow = getWorkflowRow(running.workflowId)
  if (workflow && !workflow.repliesEnabled) {
    throw new BridgeError('replying on the thread is disabled for this workflow (workflow settings, Advanced)')
  }
}
