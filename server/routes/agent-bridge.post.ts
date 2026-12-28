import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { z } from 'zod'
import type { Session } from '#server/db/schema'
import { checkoutEnv, referToSessionUrls } from '#server/daemon/ddev'
import { currentBranch, pushBranch } from '#server/daemon/git'
import { bootProblem, configProblem, isSetupSession } from '#server/daemon/setup-boot'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { getIntegration, type Integration } from '#server/integrations'
import { addressee, applyLabels, moveToStatus } from '#server/integrations/capabilities'
import { verifyBridgeToken } from '#server/utils/agent-bridge'
import { gitProvider } from '#server/git'
import { brokenLinksMessage, brokenPreviewLinks } from '#server/utils/preview-links'
import { attachPullRequest, describeObject, primaryObject, recordAgentReply, sessionObjects, withSessionFooter, withSessionLinks, workObject, type SessionObject } from '#server/utils/sessions'
import { ticketFetched } from '#server/utils/object-freshness'
import { writeObjectSnapshot } from '#server/utils/object-snapshot'
import { sessionCheckoutDir } from '#server/utils/storage'
import { getProject, setupQuestions } from '#server/stores/projects'
import { getWorkflowRow } from '#server/stores/workflows'
import { getSessionRow, isBaseBranch, sessionBase, updateSession } from '#server/stores/sessions'
import { createFollowup, getExecutingRun, getRunningFollowup, queuedAgentFollowup } from '#server/stores/followups'
import { latestSessionRun, getRunningWorkflowRun, updateRun, appendRunLog } from '#server/stores/runs'
import { logLinesSchema, readSessionLogs } from '#server/utils/session-logs'
import { dropEnvRequests, openEnvRequests, requestEnvValue } from '#server/stores/env-requests'
import { askQuestion, proposeDatabase } from '#server/utils/project-setup'
import { ENV_KEY_PATTERN } from '#shared/utils/env'
import { PREVIEW_ACTIONS } from '#shared/utils/followup'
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
//   - `env` (knecht-ask): asks the user for the value of an env variable. The
//     dashboard shows a field for it; the value goes to the project, never here.
//   - `withdraw` (knecht-ask): takes such a request back.
//   - `question` (knecht-ask): asks the user anything else, such as a dump or
//     their consent. Only for the session that sets up its project, any other
//     has a chat for that.
//   - `database` (knecht-ask): proposes a dump of the repo or the session's database
//     as the one of the project. Nothing is saved before the user accepts it.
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
    op: z.literal('env'),
    key: z.string().regex(ENV_KEY_PATTERN, 'the key is only the name of an env variable, such as STRIPE_KEY, never its value'),
    reason: z.string().trim().min(1, 'say in a few words what it is for').max(80, 'the user reads this next to a field: say what it is for in at most 80 characters'),
    suggested: z.string().regex(/^[^\r\n\0]+$/, 'the value has to be on one line').optional(),
  }),
  z.object({ op: z.literal('withdraw'), key: z.string().min(1) }),
  z.object({
    op: z.literal('question'),
    text: z.string().trim().min(1, 'ask something').max(100, 'the user reads this in a small card: ask in at most 100 characters, without file names or commands they do not have to know'),
    options: z.array(z.string().trim().min(1, 'an option needs a text').max(20, 'an option is the label of a button: at most 20 characters')).max(5, 'offer at most 5 options').default([]),
    dump: z.boolean().default(false),
  }),
  z.object({
    op: z.literal('database'),
    text: z.string().trim().min(1, 'say in a few words what it holds').max(100, 'the user reads this in a small card: say what it holds in at most 100 characters'),
    file: z.string().min(1).optional(),
  }),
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
        return reply(event, 200, await viaIntegration(async () => {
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
        const comment = await viaIntegration(() => integration.capabilities.comment(project, object, withSessionLinks(body.body, sessionId, object), replyTo))
        if (isWork) recordAgentReply(sessionId)
        log(`\nagent-reply: commented on ${label}\n`)
        return reply(event, 200, `posted the reply on ${label}${comment.url ? `: ${comment.url}` : ''}`)
      }
      case 'label': {
        const { integration, object, label } = requireObject(session, 'work', body.on)
        requireRepliesEnabled(sessionId)
        const did = await viaIntegration(() => applyLabels(integration, project, object, body.add ?? [], body.remove ?? []))
        log(`\nagent-label: ${did} on ${label}\n`)
        return reply(event, 200, `${did} on ${label}`)
      }
      case 'status': {
        const { integration, object, label } = requireObject(session, 'primary', body.on)
        requireRepliesEnabled(sessionId)
        const did = await viaIntegration(() => moveToStatus(integration, project, object, body.status))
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
        const setup = isSetupSession(project, sessionId)
        if (setup && body.action === 'restart') throw new BridgeError('every boot of a setup starts with a fresh database, so a restart would lose what is in this one. Propose it first with `knecht-ask database "<what it holds>"`: Knecht boots with it once the user saved it. If nothing in it matters, run `knecht-preview start`')
        if (!setup && body.action === 'start' && session.tier === 'preview' && session.envState === 'up') return reply(event, 200, 'the preview is already running: `ddev describe` shows it. `knecht-preview restart` or `knecht-preview rebuild` boots it again')
        if (!setup && body.action !== 'start' && session.tier !== 'preview') throw new BridgeError('this session has no preview yet: `knecht-preview start` boots it')
        const followup = getRunningFollowup(sessionId)
        if (!followup) throw new BridgeError('knecht-preview works in follow-ups and mentions; a workflow boots its preview with a boot step')
        const noun = PREVIEW_ACTIONS[body.action].verb
        const queued = queuedAgentFollowup({ sessionId })
        if (queued) throw new BridgeError(`\`knecht-preview ${queued.previewAction ?? 'start'}\` is already queued: finish your turn now`)
        if (setupQuestions(project, sessionId).open.length) throw new BridgeError('the user has not answered your question yet: finish your turn now, Knecht continues this session once they did')
        const ownTurn = setup && followup.origin === 'agent'
        const problem = setup ? configProblem(sessionId) ?? await bootProblem(project, sessionId, { onTask: !ownTurn || !!followup.prompt }) : null
        if (problem) throw new BridgeError(problem)
        createFollowup({
          sessionId,
          runId: followup.runId,
          prompt: ownTurn ? followup.prompt : body.task?.trim() || (setup ? followup.prompt : ''),
          model: followup.model,
          requestedBy: followup.requestedBy,
          objectId: followup.objectId,
          origin: 'agent',
          replyTo: followup.replyTo,
          previewAction: body.action,
        })
        log(`\nagent-preview: queued a preview ${noun}\n`)
        return reply(event, 200, `queued a preview ${noun}. It replaces this sandbox, so do not reply on the thread yet: finish your turn now with a short note on what you will check. Knecht runs it and then continues this session in a new turn`)
      }
      case 'env': {
        const working = getExecutingRun(sessionId)
        if (!working) throw new BridgeError('nothing is running in this session, so nobody would use the value')
        const suggested = body.suggested && referToSessionUrls(body.suggested, sessionId, checkoutEnv(sessionCheckoutDir(sessionId), project))
        requestEnvValue(sessionId, { key: body.key, reason: body.reason, suggested, runId: working.id, followupId: getRunningFollowup(sessionId)?.id ?? null })
        log(`\nagent-env: asked for ${body.key}\n`)
        return reply(event, 200, `asked the user for ${body.key}. They fill it in in the Knecht dashboard; you never see it here. Ask for anything else that is missing, then finish your turn with a short note on what you wait for, without knecht-preview: once every value is there, Knecht boots the preview with them and continues this session in a new turn. Asked by mistake? \`knecht-ask withdraw ${body.key}\` takes it back`)
      }
      case 'withdraw': {
        if (!openEnvRequests(sessionId).some(r => r.key === body.key)) throw new BridgeError(`the user is not asked for ${body.key}`)
        dropEnvRequests(sessionId, r => r.key === body.key)
        log(`\nagent-env: no longer asks for ${body.key}\n`)
        return reply(event, 200, `the user no longer sees a field for ${body.key}`)
      }
      case 'question': {
        if (!isSetupSession(project, sessionId)) throw new BridgeError('this only works while the project is set up: ask in your reply instead')
        if (body.dump && project.dbDumpPath) throw new BridgeError('the user has uploaded a dump already, and every boot imports it')
        askQuestion(project, { text: body.text, options: body.options, dump: body.dump, database: null })
        log('\nagent-ask: asked the user a question\n')
        return reply(event, 200, 'asked the user in the Knecht dashboard. Ask for anything else that is missing, then finish your turn without knecht-preview and without repeating the question: once everything is answered, Knecht continues this session in a new turn with the answers')
      }
      case 'database': {
        if (!isSetupSession(project, sessionId)) throw new BridgeError('this only works while the project is set up')
        const problem = await proposeDatabase(session, body.text, body.file)
        if (problem) throw new BridgeError(problem)
        log('\nagent-ask: proposed a database for the project\n')
        return reply(event, 200, 'proposed it to the user in the Knecht dashboard. Ask for anything else that is missing, then finish your turn without knecht-preview: once they accept, Knecht saves the database and boots with it')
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

// A refused or failed provider call is the agent's problem to read, not a server fault.
async function viaIntegration<T>(fn: () => Promise<T>): Promise<T> {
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
