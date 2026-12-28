import { z } from 'zod'
import type { Step } from '#shared/utils/workflow'
import { detectPreviewFavicon } from '#server/utils/favicon'
import { sessionPreviewUrl } from '#server/utils/preview-target'
import { configureSessionEnv, readDdevConfig } from '#server/daemon/ddev'
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'
import { waitForDevServer } from '#server/daemon/dev-server'
import { bootSessionEnv, type BootPlan } from '#server/daemon/envs'
import { sessionDbBase } from '#server/daemon/db-base'
import { defineAction, type ActionRuntime } from '#server/workflows/actions/types'
import { getSessionRow, updateSession } from '#server/stores/sessions'

const yamlParams = z.object({ commands: z.string().optional() })

export const ddevStartAction = defineAction({
  type: 'ddev-start',
  params: {
    commands: z.string().optional(),
  },
  yaml: z.union([
    z.literal('ddev-start').transform((): Step => ({ type: 'ddev-start' })),
    z.literal('boot').transform((): Step => ({ type: 'ddev-start' })),
    z.object({ 'ddev-start': yamlParams })
      .transform(({ 'ddev-start': p }): Step => ({ type: 'ddev-start', ...p })),
    z.object({ boot: yamlParams })
      .transform(({ boot: p }): Step => ({ type: 'ddev-start', ...p })),
  ]),
  legacyKey: 'preview',
  run: (step, rt) => bootPreview(rt, { stepCommands: step.commands }),
})

export async function bootPreview(
  rt: ActionRuntime,
  { stepCommands, bare = false, keepRunning }: Pick<BootPlan, 'stepCommands' | 'keepRunning'> & { bare?: boolean } = {},
): Promise<{ url: string } | undefined> {
  rt.log(`\n▶ ddev-start\n`)
  // Boot once per session: re-running the DB import and setup would wipe live state.
  const session = getSessionRow(rt.sessionId)!
  if (session.tier === 'preview') {
    await rt.sandbox.ensureUp()
    rt.log(`Environment already booted in this session: nothing to do\n`)
    const port = getSessionRow(rt.sessionId)?.previewPort
    if (port != null) await waitForDevServer(rt.sessionId, port, rt.signal)
    return previewOutputs(rt)
  }
  // Again, not only at the run's start: the agent may have changed the definition since.
  const { env, urlMode, devServerPort, configError } = await configureSessionEnv(rt.checkoutDir, rt.project, session)
  if (configError) throw new Error(`${REPO_CONFIG_FILE}: ${configError}`)
  updateSession(rt.sessionId, { previewHosts: env.hosts.value, urlMode, previewPort: devServerPort })
  const hasDb = readDdevConfig(rt.checkoutDir)?.hasDb ?? true
  if (!hasDb && rt.project.dbDumpPath) {
    throw new Error('A database dump is configured, but this environment has no database container. Remove the dump or give the environment a database.')
  }
  await bootSessionEnv(rt.sessionId, async () => ({
    dbBase: rt.project.dbDumpPath ? await sessionDbBase(rt.project.id, rt.checkoutDir, rt.log, rt.signal) : null,
    projectCommands: bare ? '' : env.bootCommands.value,
    projectCommandsSource: env.bootCommands.source,
    stepCommands,
    startDevServer: !bare,
    keepRunning,
    log: rt.log,
    signal: rt.signal,
    runId: rt.runId,
  }))
  const outputs = previewOutputs(rt)
  if (outputs && !rt.project.favicon) void detectPreviewFavicon(rt.sessionId, rt.project)
  return outputs
}

function previewOutputs(rt: ActionRuntime): { url: string } | undefined {
  const session = getSessionRow(rt.sessionId)
  const url = session && sessionPreviewUrl(session)
  return url ? { url } : undefined
}
