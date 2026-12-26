import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'

describe('a session without a box', () => {
  const bin = resolve('boxes/bin')
  const run = (command: string, args: string[], cwd = tmpdir()) =>
    execa(join(bin, command), args, { cwd, env: { KNECHT_BOXES: '1' }, reject: false })

  it.each([
    ['docker', ['run', '--rm', '-v', '/:/host', '--name', 'knecht-run-4000001-web', 'busybox']],
    ['docker', ['exec', 'ddev-knecht-run-4000001-web', 'true']],
    ['ddev', ['start', '-y', 'knecht-run-4000001']],
    ['ddev', ['stop', 'knecht-run-4000001']],
  ])('%s %j is refused instead of running on the host', async (command, args) => {
    const { exitCode, stderr } = await run(command, args)
    expect(exitCode).toBe(1)
    expect(stderr).toContain('session 4000001 has no box')
  })

  it('knows the session from the checkout it is called in', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'knecht-')), 'projects', 'run-4000001')
    await execa('mkdir', ['-p', dir])
    expect((await run('ddev', ['describe'], dir)).stderr).toContain('session 4000001 has no box')
  })
})
