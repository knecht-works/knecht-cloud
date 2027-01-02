import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AgentTurnBlocked, logSink, notice, openAgent, teeSink, type AgentPromptOptions, type AgentSession, type TranscriptSink } from '#server/daemon/agent'
import { acquireOpencodeServer, hasWarmOpencodeServer, registerSteerTarget } from '#server/daemon/opencode-server'
import { type AiOutputField, type AiOutputType, parseAiOutputSpec } from '#shared/utils/workflow'
import { AGENT_SETTINGS, AI_PROVIDERS, type AiProviderId, MODEL_NAME_RE, aiProviderSpec, stripLegacyModelPrefix } from '#shared/utils/ai'
import { type AiConnection, resolveAiConnection } from '#server/utils/ai-connection'
import { decrypt } from '#server/utils/crypto'
import { tryParseJson } from '#server/utils/json'
import { bridgeEnv } from '#server/utils/knecht-env'
import { agentMemoryFiles, installAgentFiles, persistAgentMemory } from '#server/utils/agent-memory'
import { AGENT_KEY_ENV, agentModelRef, buildAgentRules, buildOpencodeConfig } from '#server/utils/opencode-config'
import { readSandboxAsset } from '#server/utils/sandbox-assets'
import { agentConfigRules, sandboxAgentConfig } from '#server/utils/agent-config'
import { hashProjectOpencodeFiles, promptCalls } from '#server/utils/agent-catalog'
import { knechtAgentFiles } from '#server/utils/knechte'
import { subagentMemoryRules } from '#server/utils/knecht-memory'
import { prepareMcp } from '#server/utils/mcp'
import { AGENT_BROWSER_CONFIG_FILE, agentBrowserConfig, agentBrowserMcp } from '#server/utils/agent-browser'
import { AGENT_BROWSER_MCP } from '#shared/utils/mcp'
import { sessionPreviewUrl } from '#server/utils/preview-target'
import { defineAction, ActionError, requiredText } from '#server/workflows/actions/types'
import { render } from '#server/workflows/context'
import { parseSlashCommand } from '#shared/utils/agent-config'
import type { ActionRuntime } from '#server/workflows/actions/types'
import { getSessionRow, updateSession } from '#server/stores/sessions'
import { getRun } from '#server/stores/runs'
import { getIntegration } from '#server/integrations'
import { freshTicketSince, ticketFetched } from '#server/utils/object-freshness'
import { snapshotDir, writeObjectSnapshot } from '#server/utils/object-snapshot'
import { describeObject, primaryObject, taskBriefing } from '#server/utils/sessions'
import { createFollowup, finishRunningFollowup } from '#server/stores/followups'
import { transcriptSink } from '#server/utils/agent-items'

const MAX_OUTPUT_ATTEMPTS = 3

export const aiAction = defineAction({
  type: 'ai',
  params: {
    prompt: requiredText('Prompt is required'),
    model: z.string().optional(),
    output: z.string().optional().superRefine((spec, ctx) => {
      if (!spec?.trim()) return
      try {
        parseAiOutputSpec(spec)
      }
      catch (e) {
        ctx.addIssue({ code: 'custom', message: (e as Error).message })
      }
    }),
    freshContext: z.boolean().optional(),
  },
  templateParams: ['prompt'],
  async run({ prompt: template, ...step }, rt) {
    const prompt = render(template, rt.ctx)
    const agentEnv = await resolveAgentEnv(rt, step.model)
    rt.log(`\n▶ ai (${agentEnv.model}): ${oneLine(prompt, 100)}\n`)
    const fresh = !!step.freshContext
    const turn = startWorkflowTurn(rt, prompt, step.model ?? null, fresh)
    try {
      const result = await runAiStep(rt, { ...step, prompt, template }, agentEnv, turn.sink, fresh)
      turn.finish('success')
      return result
    }
    catch (e) {
      const reason = rt.signal.reason as Error | undefined
      const error = !rt.signal.aborted
        ? (e as Error).message
        : reason?.name === 'TimeoutError'
          ? reason.message
          : 'Cancelled'
      turn.finish('failed', error)
      throw e
    }
  },
})

type AiStep = { prompt: string, template: string, output?: string }

async function runAiStep(
  rt: ActionRuntime,
  step: AiStep,
  { model, bareModel, env, connection }: Awaited<ReturnType<typeof resolveAgentEnv>>,
  sink: TranscriptSink,
  fresh: boolean,
): Promise<{ text: string, json?: unknown }> {
  await rt.sandbox.ensureUp()
  const { env: mcpEnv, configHash } = await writeAgentConfig(rt, bareModel, connection, sink)

  const session = getSessionRow(rt.sessionId)
  const handover = fresh ? null : session?.agentHandover
  const notes = fresh ? null : session?.agentNotes
  const run = getRun(rt.runId)
  const briefing = taskBriefing(rt.sessionId, run?.objectId, run?.actor?.name)
  const before = `${handover ? handoverPreamble(handover) : ''}${notes ? notesPreamble(notes) : ''}${briefing}${await refreshTicket(rt)}`
  const { command: named, hint } = promptCalls(rt.sessionId, step.prompt)
  // Text a variable brought in, like a ticket's, never runs a command.
  const command = parseSlashCommand(step.template)?.name === named?.name ? named : null
  const ask = (instruction = '') => sendPrompt(agent, step.prompt, { command, before, after: [hint, instruction] })
  const agent = fresh
    ? await startAgent(rt, { ...env, ...mcpEnv }, null, sink, configHash, model, rt.runId)
    : await startSessionAgent(rt, { ...env, ...mcpEnv }, sink, configHash, model, rt.runId)
  const defaultModel = connection.aiModel ? stripLegacyModelPrefix(connection.aiModel) : null
  const unregisterSteer = fresh
    ? () => {}
    : registerSteerTarget(rt.sessionId, { model: bareModel, defaultModel, steer: (text, by) => agent.steer(text, by) })
  try {
    const result = step.output?.trim() ? await runWithOutput(rt, agent, ask, step.output, sink) : textResult(await ask())
    if (fresh) addAgentNote(rt.sessionId, `The workflow "${run?.workflow}" (run #${rt.runId}) worked in this session in a conversation of its own. Its final message:\n\n${result.text}`)
    return result
  }
  finally {
    unregisterSteer()
    if (handover) updateSession(rt.sessionId, { agentHandover: null })
    if (notes) updateSession(rt.sessionId, { agentNotes: null })
    await agent.close()
    await persistAgentMemory(rt.project.id, rt.sandbox, memoryLog(rt))
  }
}

// The step shows in the chat as a turn of its own, the step log keeps its text form.
function startWorkflowTurn(rt: ActionRuntime, prompt: string, model: string | null, freshContext: boolean) {
  const followup = createFollowup({
    sessionId: rt.sessionId,
    runId: rt.runId,
    prompt,
    model,
    origin: 'workflow',
    freshContext,
    status: 'running',
    startedAt: new Date(),
  })
  return {
    sink: teeSink(logSink(rt.log), transcriptSink(rt.sessionId, followup.id)),
    finish: (status: 'success' | 'failed', error?: string) => finishRunningFollowup(followup.id, status, error),
  }
}

// A command takes all of its text as arguments, so what Knecht adds goes ahead of it as context.
function sendPrompt(agent: AgentSession, prompt: string, { command, before, after }: { command?: AgentPromptOptions['command'] | null, before: string, after: string[] }) {
  return command
    ? agent.prompt(prompt, { command, syntheticContext: [before.trim(), ...after].filter(Boolean).join('\n\n') })
    : agent.prompt([`${before}${prompt}`, ...after].filter(Boolean).join('\n\n'))
}

function textResult({ text }: { text: string }): { text: string, json?: unknown } {
  if (!text) throw new Error('the agent produced no output')
  const json = tryParseJson(stripFences(text))
  return json === undefined ? { text } : { text, json }
}

function addAgentNote(sessionId: number, note: string): void {
  const current = getSessionRow(sessionId)?.agentNotes
  updateSession(sessionId, { agentNotes: current ? `${current}\n\n---\n\n${note}` : note })
}

export function notesPreamble(notes: string): string {
  return `Since your last turn, other work happened in this session:\n\n${notes}\n\n---\n\n`
}

// `opencode serve` migrates a 1.x session store in the background, so a resume right after its start finds no session.
// This command returns only once that migration is done.
const MIGRATE_SESSIONS = 'opencode session list --standalone >/dev/null 2>&1 || true'

// Include runTagId so a workflow run never borrows an untagged follow-up server or another run's server;
// otherwise cancelling the run via stopRunProcesses would miss child processes spawned by opencode serve.
function serverFingerprint(host: string, cwd: string, env: Record<string, string>, runTagId: number | null): string {
  return createHash('sha256')
    .update(JSON.stringify({ host, cwd, runTagId, env: Object.entries(env).sort(([a], [b]) => a.localeCompare(b)) }))
    .digest('hex')
}

async function startAgent(
  rt: ActionRuntime,
  env: Record<string, string>,
  sessionId: string | null,
  sink: TranscriptSink,
  configHash: string,
  model: string | undefined,
  runTagId: number | null,
): Promise<AgentSession> {
  let host = '127.0.0.1'
  if (rt.sandbox.host) {
    const resolved = await rt.sandbox.host()
    if (!resolved) throw new Error('Could not resolve sandbox container address for opencode')
    host = resolved
  }
  const fingerprint = serverFingerprint(host, rt.sandbox.projectDir, env, runTagId)
  if (!hasWarmOpencodeServer(rt.sessionId, fingerprint)) {
    await rt.sandbox.exec(['sh', '-c', MIGRATE_SESSIONS])
  }
  const server = await acquireOpencodeServer({
    poolKey: rt.sessionId,
    fingerprint,
    configHash,
    host,
    cwd: rt.sandbox.projectDir,
    spawn: password => rt.sandbox.spawn(['opencode', 'serve', '--stdio', '--hostname', '0.0.0.0', '--port', '0'], {
      env: { ...env, OPENCODE_PASSWORD: password, OPENCODE_SERVER_PASSWORD: password },
    }),
  })
  return openAgent({
    server,
    cwd: rt.sandbox.projectDir,
    sink,
    signal: rt.signal,
    sessionId,
    model,
  })
}

async function resolveAgentEnv(
  rt: ActionRuntime,
  stepModel?: string | null,
): Promise<{ model: string, bareModel: string, env: Record<string, string>, connection: AiConnection }> {
  const { connection, model: configured } = await resolveAiConnection(rt.project.id, stepModel)
  if (!connection.aiKeyEnc) {
    throw new Error(`AI provider API key not configured, add it under ${AGENT_SETTINGS}`)
  }
  if (!configured) {
    throw new Error(`No default model configured (a provider switch clears it), pick one under ${AGENT_SETTINGS}`)
  }
  const bare = stripLegacyModelPrefix(configured)
  if (!MODEL_NAME_RE.test(bare)) {
    throw new Error(`Invalid model '${bare}': expected a bare model name, e.g. claude-sonnet-4-5`)
  }
  const provider = connection.aiProvider as AiProviderId
  if (!aiProviderSpec(provider)) {
    throw new Error(`Unsupported provider '${provider}'. Supported: ${AI_PROVIDERS.map(p => p.id).join(', ')}`)
  }
  const model = agentModelRef(provider, bare)
  const key = decrypt(connection.aiKeyEnc)
  return {
    model,
    bareModel: bare,
    env: { [AGENT_KEY_ENV]: key, ...await bridgeEnv(rt.sessionId) },
    connection,
  }
}

export async function runFollowupPrompt(
  rt: ActionRuntime,
  prompt: string,
  sink: TranscriptSink,
  model?: string | null,
  promptOpts?: AgentPromptOptions,
): Promise<string> {
  const { model: modelRef, bareModel, env, connection } = await resolveAgentEnv(rt, model)
  await rt.sandbox.ensureUp()
  const { env: mcpEnv, configHash } = await writeAgentConfig(rt, bareModel, connection, sink)
  const ticket = await refreshTicket(rt)
  const agent = await startSessionAgent(rt, { ...env, ...mcpEnv }, sink, configHash, modelRef, null)
  const defaultModel = connection.aiModel ? stripLegacyModelPrefix(connection.aiModel) : null
  const unregisterSteer = registerSteerTarget(rt.sessionId, { model: bareModel, defaultModel, steer: (text, by) => agent.steer(text, by) })
  try {
    const result = await sendPrompt(agent, prompt, { command: promptOpts?.command, before: ticket, after: [promptOpts?.syntheticContext ?? ''] })
    if (!result.text) throw new Error('the agent produced no output')
    return result.text
  }
  finally {
    unregisterSteer()
    await agent.close()
    await persistAgentMemory(rt.project.id, rt.sandbox, memoryLog(rt))
  }
}

// A cancel also cancels the copy-back, and its error says nothing the user can act on.
function memoryLog(rt: ActionRuntime): (text: string) => void {
  return (text) => {
    if (!rt.signal.aborted) rt.log(text)
  }
}

const HANDOVER_PROMPT = 'This conversation is being handed over to a fresh session that knows nothing about it. Write the hand-over as plain markdown: the goal, what you did and where in the repository, the current state of the working tree and branch, open points and anything the next session must not repeat. No preamble, no questions.'

const SILENT_SINK: TranscriptSink = { item() {}, end() {} }

// The summary is never shown: it is stored on the session and opens the next turn's fresh agent session.
export async function compactAgentSession(rt: ActionRuntime, sink: TranscriptSink, model?: string | null): Promise<string> {
  const { bareModel, env, connection } = await resolveAgentEnv(rt, model)
  await rt.sandbox.ensureUp()
  const { env: mcpEnv, configHash } = await writeAgentConfig(rt, bareModel, connection, SILENT_SINK)
  const current = getSessionRow(rt.sessionId)?.agentSessionId ?? null
  let summary = ''
  if (current) {
    const agent = await startAgent(rt, { ...env, ...mcpEnv }, current, SILENT_SINK, configHash, undefined, null)
    try {
      if (agent.loaded) summary = (await agent.prompt(HANDOVER_PROMPT)).text.trim()
    }
    catch (e) {
      if (!(e instanceof AgentTurnBlocked)) throw e
      throw new Error(`could not summarize the conversation: ${e.message}. The conversation is kept: send /compact with another model, or /clear to drop it`, { cause: e })
    }
    finally {
      await agent.close()
    }
  }
  updateSession(rt.sessionId, { agentSessionId: null, agentHandover: summary || null })
  sink.item({ key: 'divider', type: 'divider', text: summary ? 'Context compacted. The next message starts a fresh session with the hand-over.' : 'Context compacted. The next message starts a fresh session.' })
  return summary
}

export function handoverPreamble(summary: string): string {
  return `Hand-over from the previous conversation in this session, read it before acting:\n\n${summary}\n\n---\n\n`
}

// Refreshed before a turn when the ticket changed: in the session's one conversation the agent would otherwise trust an older read.
async function refreshTicket(rt: ActionRuntime): Promise<string> {
  const object = primaryObject(rt.sessionId)
  if (!object) return ''
  const integration = getIntegration(object.integration)
  const dir = snapshotDir(object.key)
  // Read up front, the rules slip by the end of a task: a "fix it and open a PR" left the status as it was.
  const rules = [rt.project.agentInstructions.trim() && '.knecht/opencode/rules.md', agentConfigRules().trim() && '.knecht/opencode/AGENTS.md'].filter(Boolean)
  const finish = rules.length ? ` Before your last reply, do what ${rules.join(' and ')} ${rules.length === 1 ? 'asks' : 'ask'} for the ${describeObject(object)} at this point, such as moving its status.` : ''
  const since = freshTicketSince(rt.sessionId, integration)
  if (since && await rt.sandbox.exec(['sh', '-c', 'test -f "$1" && echo yes || true', 'sh', `${dir}/ticket.md`]).then(out => out.trim() === 'yes')) {
    return `The ${describeObject(object)} is current in ${dir}/ticket.md (fetched ${since.toISOString()}, unchanged since).${finish}\n\n`
  }
  try {
    const context = await integration.objects.context(rt.project, object)
    const fetchedAt = new Date()
    await writeObjectSnapshot(rt.sandbox, context, fetchedAt)
    ticketFetched(rt.sessionId, fetchedAt)
    return `The ${describeObject(object)} is current in ${dir}/ticket.md (fetched just now).${finish}\n\n`
  }
  catch (e) {
    rt.log(`\nCould not refresh ${describeObject(object)}: ${(e as Error).message}\n`)
    return `Refreshing the ${describeObject(object)} failed, so ${dir}/ may be out of date: run \`knecht-object\` to retry.${finish}\n\n`
  }
}

// Workflow steps and the chat share one agent session per Knecht session, resumed when the agent still has it.
// The config only seeds new sessions; a resumed one is switched to the model explicitly.
async function startSessionAgent(
  rt: ActionRuntime,
  env: Record<string, string>,
  sink: TranscriptSink,
  configHash: string,
  model: string,
  runTagId: number | null,
): Promise<AgentSession> {
  const agent = await startAgent(rt, env, getSessionRow(rt.sessionId)?.agentSessionId ?? null, sink, configHash, model, runTagId)
  if (!agent.loaded) updateSession(rt.sessionId, { agentSessionId: agent.sessionId })
  return agent
}

async function runWithOutput(
  rt: ActionRuntime,
  agent: AgentSession,
  ask: (instruction: string) => Promise<{ text: string }>,
  spec: string,
  sink: TranscriptSink,
): Promise<{ text: string, json: unknown }> {
  const fields = parseAiOutputSpec(spec)
  const schema = outputSchema(fields)
  const outPath = `/tmp/knecht-ai-out-${rt.runId}.json`
  const shape = describeShape(fields)

  let reply = await ask(outputInstruction(shape, outPath))
  for (let attempt = 1; ; attempt++) {
    let lastError: string
    const read = await readOutputFile(rt, outPath)
    if (read.ok) {
      const parsed = schema.safeParse(read.value)
      if (parsed.success) return { text: reply.text, json: parsed.data }
      lastError = formatZodError(parsed.error)
    }
    else {
      lastError = read.error
    }
    sink.item(notice(`ai output attempt ${attempt}/${MAX_OUTPUT_ATTEMPTS} did not match the schema: ${lastError}`))
    if (attempt === MAX_OUTPUT_ATTEMPTS) throw new ActionError(`ai output did not match the schema after ${MAX_OUTPUT_ATTEMPTS} attempts: ${lastError}`)
    reply = await agent.prompt(correctionInstruction(shape, outPath, lastError))
  }
}

async function readOutputFile(
  rt: ActionRuntime,
  sandboxPath: string,
): Promise<{ ok: true, value: unknown } | { ok: false, error: string }> {
  const { code, tail } = await rt.sandbox.stream(['cat', sandboxPath])
  if (code !== 0) return { ok: false, error: `no output file was written to ${sandboxPath}` }
  const value = tryParseJson(tail.trim())
  if (value === undefined) return { ok: false, error: 'output file was not valid JSON' }
  return { ok: true, value }
}

async function writeAgentConfig(rt: ActionRuntime, bareModel: string, connection: AiConnection, sink: TranscriptSink): Promise<{ env: Record<string, string>, configHash: string }> {
  const mcp = await prepareMcp(rt.project.id)
  for (const text of mcp.notices) sink.item(notice(text))
  const files: Record<string, string | Uint8Array> = {}
  const session = getSessionRow(rt.sessionId)
  if (session && sessionPreviewUrl(session)) {
    mcp.servers[AGENT_BROWSER_MCP] = agentBrowserMcp()
    files[AGENT_BROWSER_CONFIG_FILE] = agentBrowserConfig(rt.sessionId)
  }
  const global = sandboxAgentConfig()
  Object.assign(files, global.files, knechtAgentFiles())
  const agents = (await readSandboxAsset('opencode/AGENTS.md')).toString('utf8')
  const allAgents = [agents.trimEnd(), subagentMemoryRules(rt.sessionId), global.rules.trim()].filter(Boolean).join('\n\n')
  if (allAgents) files['AGENTS.md'] = `${allAgents}\n`
  // Always written, empty when unset, so the static path in the generated config resolves.
  files['rules.md'] = buildAgentRules(rt.project.agentInstructions)
  files['opencode.json'] = JSON.stringify({
    ...global.config,
    ...buildOpencodeConfig({
      provider: connection.aiProvider as AiProviderId,
      region: connection.aiRegion,
      model: bareModel,
      subtaskModel: connection.aiSubtaskModel,
      mcp: mcp.servers,
      permission: global.config.permission,
    }),
  }, null, 2)
  for (const [name, text] of Object.entries(await agentMemoryFiles(rt.project.id))) files[`memory/${name}`] = text
  await installAgentFiles(rt.sandbox, files)
  const hash = createHash('sha256')
  for (const [path, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    // Rewritten every turn and read on use: the preview token's expiry and memory notes must not reload a warm server.
    if (path === AGENT_BROWSER_CONFIG_FILE || path.startsWith('memory/')) continue
    hash.update(path).update('\0').update(content).update('\0')
  }
  hash.update('project:').update(hashProjectOpencodeFiles(rt.checkoutDir)).update('\0')
  return { env: mcp.env, configHash: hash.digest('hex') }
}

function outputSchema(fields: AiOutputField[]): z.ZodTypeAny {
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const f of fields) shape[f.name] = fieldSchema(f.type)
  return z.object(shape)
}

function fieldSchema(type: AiOutputType): z.ZodTypeAny {
  switch (type) {
    case 'string': return z.string()
    case 'number': return z.number()
    case 'boolean': return z.boolean()
    case 'string[]': return z.array(z.string())
    case 'number[]': return z.array(z.number())
    case 'boolean[]': return z.array(z.boolean())
  }
}

function describeShape(fields: AiOutputField[]): string {
  return `{\n${fields.map(f => `  "${f.name}": <${f.type}>`).join(',\n')}\n}`
}

function outputInstruction(shape: string, path: string): string {
  return [
    `When you are done, write your result as a single JSON object to the file \`${path}\`.`,
    `Write ONLY that file, and do not print the JSON to stdout.`,
    `The JSON must match exactly this shape:`,
    shape,
  ].join('\n')
}

function correctionInstruction(shape: string, path: string, error: string): string {
  return [
    `The JSON you wrote to \`${path}\` did not match the required shape: ${error}.`,
    `The task changes are already done, do NOT redo them.`,
    `Overwrite \`${path}\` with a corrected JSON object matching exactly this shape:`,
    shape,
  ].join('\n')
}

function formatZodError(error: z.ZodError): string {
  return error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
}

export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function stripFences(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
}
