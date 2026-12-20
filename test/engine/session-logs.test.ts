import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeProject, makeRun } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { resetFakesBeforeEachTest } from '../helpers/fakes/registry'
import { callRoute } from '../helpers/routes'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const { appendRunLog, runLogBytes } = await import('#server/stores/runs')
const { createRunStep } = await import('#server/stores/run-steps')
const { callTool } = await import('#server/tools/registry')
const { getSessionLogsTool } = await import('#server/tools/runs')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const handler = (await import('#server/routes/agent-bridge.post')).default

resetFakesBeforeEachTest()

function session(logs?: Record<string, string>) {
  const run = makeRun(makeProject(), [], { status: 'success' })
  mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
  if (logs) sandbox.logs.set(run.sessionId, logs)
  return run
}

function boot(runId: number, log: string) {
  createRunStep({ runId, stepIndex: 0, stepId: 'boot', type: 'ddev-start', status: 'failed', logStart: runLogBytes(runId) })
  appendRunLog(runId, log)
}

function logs(sessionId: number, body: object = {}) {
  return callRoute(handler, { body: { op: 'logs', ...body }, headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) } })
}

describe('knecht-logs', () => {
  it('prints the end of the web container output unless asked for more', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`)
    const { sessionId } = session({ web: lines.join('\n') })

    const tail = await logs(sessionId)
    expect(tail.status).toBe(200)
    expect(tail.text.trimEnd().split('\n')).toEqual(lines.slice(-200))

    expect((await logs(sessionId, { lines: 2 })).text).toBe('line 299\nline 300\n')
    expect((await logs(sessionId, { lines: 'all' })).text.trimEnd().split('\n')).toHaveLength(300)
  })

  it('reads another service and strips colors', async () => {
    const { sessionId } = session({ web: 'nginx', db: '\x1B[31mInnoDB: out of disk\x1B[0m' })
    expect((await logs(sessionId, { source: 'db' })).text).toBe('InnoDB: out of disk\n')
  })

  it('prints the last boot of the session, the failed one included', async () => {
    const run = session()
    boot(run.id, '▶ composer install\nold failure\n')
    boot(run.id, '▶ composer install\nYour lock file is out of date\n')

    expect((await logs(run.sessionId, { source: 'boot' })).text).toBe('▶ composer install\nYour lock file is out of date\n')
    expect((await logs(run.sessionId, { source: 'boot', lines: 1 })).text).toBe('Your lock file is out of date\n')
  })

  it('names the logs a session has when the asked one is missing', async () => {
    const booted = session({ web: 'nginx', db: 'ready' })
    boot(booted.id, 'booted\n')
    const unknown = await logs(booted.sessionId, { source: 'redis' })
    expect(unknown.status).toBe(400)
    expect(unknown.text).toContain('no \'redis\' log. It has: web, db, boot')

    const code = await logs(session().sessionId)
    expect(code.status).toBe(400)
    expect(code.text).toContain('has not booted a preview')
  })
})

describe('get_session_logs', () => {
  const system = { actor: { kind: 'system' }, channel: 'daemon' } as const

  it('reads a container of the run\'s session', async () => {
    const run = session({ web: 'vite: port 5173 is in use' })
    expect(await callTool(getSessionLogsTool, { runId: run.id }, system)).toEqual({ source: 'web', text: 'vite: port 5173 is in use', omittedChars: 0, sources: ['web'] })
  })

  it('lists what a session has instead of failing on a missing source', async () => {
    const run = session({ web: 'nginx' })
    expect(await callTool(getSessionLogsTool, { runId: run.id, source: 'db' }, system)).toEqual({ source: 'db', text: null, omittedChars: 0, sources: ['web'] })
  })

  it('keeps the end of output too long for a model', async () => {
    const run = session({ web: `${'x'.repeat(50_000)}\nvite: port 5173 is in use` })
    const all = await callTool(getSessionLogsTool, { runId: run.id, lines: 'all' }, system)
    expect(all.text).toHaveLength(24_000)
    expect(all.text).toMatch(/vite: port 5173 is in use$/)
    expect(all.omittedChars).toBe(26_026)

    expect(await callTool(getSessionLogsTool, { runId: run.id, maxChars: 4 }, system)).toMatchObject({ text: ' use', omittedChars: 50_022 })
  })
})
