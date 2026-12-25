import { setTimeout as sleep } from 'node:timers/promises'
import { execa } from 'execa'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { DEV_DAEMON, previewTargetPort } from '#server/daemon/ddev'
import { resolvePreview, webContainerName } from '#server/daemon/sandbox'
import { devServerOrigin, devServerUseNote } from '#server/utils/dev-origin'
import { fetchFrom } from '#server/utils/favicon'
import { getSessionRow } from '#server/stores/sessions'

// ddev starts webextradaemons before boot commands run; stopping knecht-dev first keeps it
// from starting mid-install or colliding with a restart after setup finishes.
const SUPERVISOR_NOT_RUNNING = 7

export const DEV_SERVER_TIMEOUT_MS = 120_000
const POLL_MS = 2_000
const OUTPUT_TAIL_LINES = 40

export async function stopDevServer(exec: (command: string[]) => Promise<number>): Promise<void> {
  const code = await exec(['supervisorctl', 'stop', DEV_DAEMON])
  if (code !== 0 && code !== SUPERVISOR_NOT_RUNNING) {
    throw new Error(`Could not stop the dev server (supervisorctl exited with code ${code})`)
  }
}

export async function startDevServer(exec: (command: string[]) => Promise<number>): Promise<void> {
  const code = await exec(['supervisorctl', 'start', DEV_DAEMON])
  if (code !== 0) throw new Error(`Could not start the dev server (supervisorctl exited with code ${code})`)
}

// supervisord writes the daemon's stdout to the web container's own, not to the exec stream.
export async function devServerOutput(sessionId: number, since: Date): Promise<string> {
  const { all } = await execa('docker', [
    'logs', '--since', String(Math.floor(since.getTime() / 1000)), '--tail', String(OUTPUT_TAIL_LINES), webContainerName(sessionId),
  ], { all: true, reject: false })
  return all ?? ''
}

export async function devServerAnswers(sessionId: number): Promise<boolean> {
  const ip = await resolvePreview(sessionId)
  if (!ip) return false
  try {
    await fetch(`http://${ip}:${PREVIEW_FORWARD_PORT}/`, { signal: AbortSignal.timeout(POLL_MS), redirect: 'manual' })
    return true
  }
  catch {
    return false
  }
}

export async function waitForDevServer(sessionId: number, port: number, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + DEV_SERVER_TIMEOUT_MS
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    if (await devServerAnswers(sessionId)) return
    await sleep(POLL_MS, undefined, { signal })
  }
  throw new Error(`The dev server did not answer on port ${port} within ${DEV_SERVER_TIMEOUT_MS / 1000}s; check the boot log for its output.`)
}

const START_PAGE_MAX_BYTES = 2_000_000

// Only for a repo's own ddev config: in a generated environment the dev server serves the page itself.
export async function noteDevServerUse(sessionId: number, log: (text: string) => void): Promise<void> {
  try {
    const session = getSessionRow(sessionId)
    const primary = session?.previewHosts[0]
    if (!session || session.previewPort == null || !primary) return
    const addr = await resolvePreview(sessionId)
    if (!addr) return
    const page = await fetchFrom(addr, previewTargetPort(session), primary, '/', START_PAGE_MAX_BYTES)
    if (!page || !/text\/html/i.test(page.contentType ?? '')) return
    const devOrigin = devServerOrigin(sessionId)
    const dev = { port: session.previewPort, hosts: session.previewHosts }
    const note = devServerUseNote(page.body.toString('utf8'), dev, devOrigin && new URL(devOrigin).host)
    if (note) log(`\n${note}\n`)
  }
  catch {
    // Best-effort.
  }
}
