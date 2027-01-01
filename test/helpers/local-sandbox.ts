import { mkdirSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execa, type Options } from 'execa'
import { toSandboxProcess, type SandboxProcess } from '#server/daemon/sandbox-process'
import type { Project } from '#server/db/schema'
import { sessionCheckoutDir } from '#server/utils/storage'
import type { ActionRuntime } from '#server/workflows/actions/types'

// Keyed by sessionId so a resumed run gets the same dir back, marker files included.
const checkouts = new Map<number, string>()

export async function fakeCheckout(_project: Project, sessionId: number): Promise<string> {
  const existing = checkouts.get(sessionId)
  if (existing) return existing
  const dir = sessionCheckoutDir(sessionId)
  mkdirSync(join(dir, '.ddev'), { recursive: true })
  await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  checkouts.set(sessionId, dir)
  return dir
}

export function checkoutDirOf(sessionId: number): string {
  const dir = checkouts.get(sessionId)
  if (!dir) throw new Error(`no fake checkout for session ${sessionId}`)
  return dir
}

function mapSandboxPath(sessionId: number, text: string): string {
  return text.replaceAll(`/tmp/knecht-js-${sessionId}.mjs`, join(checkoutDirOf(sessionId), `knecht-js-${sessionId}.mjs`))
}

// A real opencode on the developer's PATH costs over a second a call and writes to their own session store.
const STUB_PATH = `${join(import.meta.dirname, 'bin')}:${process.env.PATH}`

export function execInSandbox(sessionId: number, command: string[], options?: Options, env?: Record<string, string>) {
  const mapped = command.map(part => mapSandboxPath(sessionId, part))
  const [cmd, ...args] = mapped
  return execa(cmd!, args, { ...options, cwd: checkoutDirOf(sessionId), env: { PATH: STUB_PATH, ...env } })
}

export async function copyIntoSandbox(sessionId: number, hostPath: string, sandboxPath: string): Promise<void> {
  await copyFile(hostPath, mapSandboxPath(sessionId, sandboxPath))
}

const STREAM_TAIL_CHARS = 128 * 1024

export function streamInSandbox(sessionId: number, command: string[], log: (text: string) => void, env?: Record<string, string>, signal?: AbortSignal): Promise<{ code: number, tail: string }> {
  const sub = execInSandbox(sessionId, command, { reject: false, buffer: false, cancelSignal: signal }, env)
  const chunks: string[] = []
  let size = 0
  const capture = (d: Buffer) => {
    const text = d.toString()
    log(text)
    chunks.push(text)
    size += text.length
    while (size > STREAM_TAIL_CHARS && chunks.length > 1) {
      size -= chunks.shift()!.length
    }
  }
  sub.stdout?.on('data', capture)
  sub.stderr?.on('data', capture)
  return sub.then(r => ({ code: r.exitCode ?? 1, tail: chunks.join('').slice(-STREAM_TAIL_CHARS) }))
}

const STUB_AGENT = join(import.meta.dirname, 'opencode-stub-server.mjs')

// The one binary the checkout does not have: `opencode serve` becomes the stub server.
export function spawnInSandbox(sessionId: number, command: string[], env?: Record<string, string>): SandboxProcess {
  const [cmd, ...args] = command[0] === 'opencode' && command[1] === 'serve' ? ['node', STUB_AGENT] : command
  return toSandboxProcess(execa(cmd!, args, {
    cwd: checkoutDirOf(sessionId),
    env: { ...env },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', buffer: false, reject: false,
  }))
}

export function sessionSandbox(sessionId: number, log: (text: string) => void, signal?: AbortSignal): ActionRuntime['sandbox'] {
  return {
    projectDir: '/var/www/html',
    ensureUp: async () => {},
    withoutPreview: async () => ({
      stream: (command, opts) => streamInSandbox(sessionId, command, log, opts?.env, signal),
      exec: async (command, opts) => String((await execInSandbox(sessionId, command, { cancelSignal: signal, input: opts?.input, stripFinalNewline: false }, opts?.env)).stdout),
      release: async () => {},
    }),
    stream: (command, opts) => streamInSandbox(sessionId, command, log, opts?.env, signal),
    exec: async (command, opts) => String((await execInSandbox(sessionId, command, { cancelSignal: signal, input: opts?.input, stripFinalNewline: false }, opts?.env)).stdout),
    spawn: (command, opts) => spawnInSandbox(sessionId, command, opts?.env),
    copyIn: (hostPath, sandboxPath) => copyIntoSandbox(sessionId, hostPath, sandboxPath),
  }
}
