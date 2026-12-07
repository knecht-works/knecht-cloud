import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { startDevServer, stopDevServer } from '#server/daemon/dev-server'

let binary: string

// A cold `go build` in CI compiles the standard library first.
beforeAll(() => {
  binary = join(mkdtempSync(join(tmpdir(), 'knecht-run-')), 'knecht-run')
  execFileSync('go', ['build', '-o', binary, '.'], { cwd: join(__dirname, '..', '..', 'cmd', 'knecht-run'), stdio: 'inherit' })
}, 120_000)

function bindPort(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => server.close(() => resolve()))
  })
}

describe('knecht-run', () => {
  it('waits until an async-stopping grandchild releases its port even when the direct child exits immediately', async () => {
    const grandchild = [
      'const net = require("node:net");',
      'const s = net.createServer().listen(0, "127.0.0.1", () => console.log("READY:" + s.address().port));',
      'process.on("SIGTERM", () => setTimeout(() => s.close(() => process.exit(0)), 200));',
    ].join(' ')
    const parent = [
      'const { spawn } = require("node:child_process");',
      `spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit' });`,
      'process.on("SIGTERM", () => process.exit(0));',
      'setInterval(() => {}, 1000);',
    ].join(' ')

    const proc = spawn(binary, ['--', process.execPath, '-e', parent], { stdio: ['ignore', 'pipe', 'inherit'] })
    const port = await new Promise<number>((resolve, reject) => {
      let buf = ''
      proc.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString()
        const match = /READY:(\d+)/.exec(buf)
        if (match) resolve(Number(match[1]))
      })
      proc.once('exit', code => reject(new Error(`knecht-run exited early with code ${code}`)))
    })

    const stoppedAt = Date.now()
    const exited = new Promise<number | null>(resolve => proc.once('exit', code => resolve(code)))
    proc.kill('SIGTERM')
    const code = await exited
    const elapsed = Date.now() - stoppedAt

    expect(code).toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(150)
    await expect(bindPort(port)).resolves.toBeUndefined()
  })

  it('aborts the crash backoff right away on SIGTERM', async () => {
    const proc = spawn(binary, [process.execPath, '-e', 'console.log("FAILING"); process.exit(1)'], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    await new Promise<void>((resolve, reject) => {
      proc.stdout.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('FAILING')) resolve()
      })
      proc.once('exit', code => reject(new Error(`knecht-run exited early with code ${code}`)))
    })

    const sentAt = Date.now()
    const exited = new Promise<number | null>(resolve => proc.once('exit', code => resolve(code)))
    proc.kill('SIGTERM')
    const code = await exited
    expect(code).toBe(0)
    expect(Date.now() - sentAt).toBeLessThan(1000)
  })

  it('caps crash backoff by child runtime so a 1.3s crash still exits before ddev startsecs=3', async () => {
    const startedAt = Date.now()
    const proc = spawn(binary, [process.execPath, '-e', 'setTimeout(() => process.exit(1), 1300)'], {
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    const code = await new Promise<number | null>(resolve => proc.once('exit', c => resolve(c)))
    const elapsed = Date.now() - startedAt
    expect(code).toBe(1)
    expect(elapsed).toBeGreaterThanOrEqual(1900)
    expect(elapsed).toBeLessThan(2800)
  })

  it('passes exit code 0 and stdout straight through', async () => {
    const proc = spawn(binary, [process.execPath, '-e', 'process.stdout.write("ok")'], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    proc.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
    })
    const code = await new Promise<number | null>(resolve => proc.once('exit', c => resolve(c)))
    expect(code).toBe(0)
    expect(out).toBe('ok')
  })

  it('refuses to start without a command', async () => {
    const code = await new Promise<number | null>(resolve => spawn(binary, []).once('exit', c => resolve(c)))
    expect(code).toBe(2)
  })
})

describe('stopDevServer and startDevServer', () => {
  it('stops only knecht-dev and treats supervisorctl code 7 (not running) as already stopped', async () => {
    const seen: string[][] = []
    await expect(stopDevServer(async (cmd) => {
      seen.push(cmd)
      return 7
    })).resolves.toBeUndefined()
    expect(seen).toEqual([['supervisorctl', 'stop', 'webextradaemons:knecht-dev']])

    await expect(stopDevServer(async () => 4)).rejects.toThrow('exited with code 4')
  })

  it('starts only knecht-dev and fails on any non-zero exit code', async () => {
    const seen: string[][] = []
    await expect(startDevServer(async (cmd) => {
      seen.push(cmd)
      return 0
    })).resolves.toBeUndefined()
    expect(seen).toEqual([['supervisorctl', 'start', 'webextradaemons:knecht-dev']])

    await expect(startDevServer(async () => 7)).rejects.toThrow('exited with code 7')
  })
})
