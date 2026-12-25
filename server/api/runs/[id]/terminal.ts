import { openRunTerminal, type RunTerminal } from '#server/daemon/terminal'
import { sessionMember } from '#server/utils/member-session'
import { touchSessionPreview } from '#server/stores/sessions'
import { actionFacts } from '#server/utils/session-actions'
import { getRun } from '#server/stores/runs'
import { defineWebSocketHandler } from 'h3'
import { isPreviewHost } from '#shared/utils/preview-host'
import { actionRefusal } from '#shared/utils/run'
import { isForeignOrigin } from '#server/utils/origin'
import { useNitroApp } from 'nitropack/runtime'

// The /api auth middleware does not cover the upgrade request: session and membership are checked here.
// Rejections are Responses: crossws leaves the socket hanging on any other error.
// Client frames are JSON ({t:'i',d} input, {t:'r',cols,rows} resize, {t:'a',n} n bytes shown), server frames are raw TTY bytes.

const terminals = new Map<string, { terminal: RunTerminal, sessionId: number, unshown: number }>()
const closedEarly = new Set<string>()

// A shutdown drops the sockets and would exit before their terminals are closed.
useNitroApp().hooks.hook('close', async () => {
  await Promise.all([...terminals.values()].map(({ terminal }) => terminal.close()))
})

const lastBump = new Map<number, number>()
function bumpPreviewSeen(sessionId: number): void {
  const now = Date.now()
  if (now - (lastBump.get(sessionId) ?? 0) < 30_000) return
  lastBump.set(sessionId, now)
  touchSessionPreview(sessionId)
}

// Output beyond this waits in the container, where Ctrl-C still discards it. More makes Ctrl-C slower on a
// slow line, less makes output slower on a fast line with a long round trip.
const MAX_UNSHOWN_BYTES = 2 * 1024 * 1024

function parseTerminalUrl(url: string): { runId: number, service: string, cols: number, rows: number, acks: boolean } | null {
  const parsed = new URL(url, 'http://localhost')
  const match = /^\/api\/runs\/(\d+)\/terminal$/.exec(parsed.pathname)
  if (!match) return null
  const service = parsed.searchParams.get('service') ?? 'web'
  if (!/^[a-z0-9-]+$/i.test(service)) return null
  return {
    runId: Number(match[1]),
    service,
    cols: Math.max(2, Number(parsed.searchParams.get('cols')) || 80),
    rows: Math.max(2, Number(parsed.searchParams.get('rows')) || 24),
    // A tab opened before an update sends no acks and must not be held back.
    acks: parsed.searchParams.has('acks'),
  }
}

export default defineWebSocketHandler({
  async upgrade(request) {
    // Upgrades skip the HTTP middleware, so a preview host would otherwise reach this route too.
    const host = request.headers.get('host') ?? ''
    if (isPreviewHost(host) || isForeignOrigin(request.headers.get('origin'), host)) {
      throw new Response('Cross-origin request refused', { status: 403 })
    }
    if (!await sessionMember(request.headers.get('cookie'))) {
      throw new Response('Login required', { status: 401 })
    }
    const target = parseTerminalUrl(request.url)
    if (!target) {
      throw new Response('Bad terminal target', { status: 400 })
    }
    const run = getRun(target.runId)
    if (!run) {
      throw new Response('Run not found', { status: 404 })
    }
    const refusal = actionRefusal('terminal', actionFacts(run))
    if (refusal) {
      throw new Response(refusal, { status: 409 })
    }
  },

  async open(peer) {
    const target = parseTerminalUrl(peer.request?.url ?? '')
    if (!target) return peer.close(1008, 'Bad terminal target')
    const anchor = getRun(target.runId)
    if (!anchor) return peer.close(1008, 'Bad terminal target')
    try {
      const terminal = await openRunTerminal(anchor.sessionId, target.service, target)
      // close() ran before this terminal existed: discard it, or the
      // container-side shell leaks forever.
      if (closedEarly.delete(peer.id)) {
        void terminal.close()
        return
      }
      const entry = { terminal, sessionId: anchor.sessionId, unshown: 0 }
      terminals.set(peer.id, entry)
      terminal.stream.on('data', (chunk: Buffer) => {
        peer.send(chunk)
        entry.unshown += chunk.length
        if (target.acks && entry.unshown > MAX_UNSHOWN_BYTES) terminal.stream.pause()
      })
      terminal.stream.on('close', () => peer.close(1000, 'Session ended'))
      terminal.stream.on('error', () => peer.close(1011, 'Session error'))
      bumpPreviewSeen(anchor.sessionId)
    }
    catch {
      closedEarly.delete(peer.id)
      peer.close(1011, 'Could not open a shell in the container')
    }
  },

  message(peer, message) {
    const entry = terminals.get(peer.id)
    if (!entry) return
    try {
      const frame = JSON.parse(message.text()) as { t?: string, d?: string, cols?: number, rows?: number, n?: number }
      if (frame.t === 'i' && typeof frame.d === 'string') {
        entry.terminal.stream.write(frame.d)
        bumpPreviewSeen(entry.sessionId)
      }
      else if (frame.t === 'r' && frame.cols && frame.rows) {
        entry.terminal.resize(frame.cols, frame.rows)
      }
      else if (frame.t === 'a' && typeof frame.n === 'number') {
        entry.unshown -= frame.n
        if (entry.unshown <= MAX_UNSHOWN_BYTES) entry.terminal.stream.resume()
      }
    }
    catch {
      // Not a frame of ours.
    }
  },

  close(peer) {
    const entry = terminals.get(peer.id)
    if (entry) {
      void entry.terminal.close().finally(() => terminals.delete(peer.id))
    }
    else {
      closedEarly.add(peer.id)
    }
  },
})
