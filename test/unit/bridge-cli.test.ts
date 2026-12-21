import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'

const SANDBOX = resolve(import.meta.dirname, '../../sandbox')

// The sandbox mounts the shared lib at /usr/local/lib; here it comes from the repo.
function cli(name: string, args: string[]) {
  const script = readFileSync(`${SANDBOX}/${name}`, 'utf8').replace('/usr/local/lib/knecht-bridge-lib', `${SANDBOX}/knecht-bridge-lib`)
  return execa('bash', ['-c', script, name, ...args], {
    reject: false,
    input: '',
    env: { KNECHT_BRIDGE_URL: 'http://127.0.0.1:9', KNECHT_BRIDGE_TOKEN: 'token', KNECHT_RUN_ID: '1', KNECHT_OBJECT: 'GH-1' },
  })
}

describe('bridge CLIs', () => {
  // opencode shows the agent both streams, but in `knecht-logs web -n -300 | grep error` grep
  // swallows stdout, and an empty result reads as "no errors".
  it.each([
    ['knecht-preview', ['check the footer']],
    ['knecht-logs', ['web', '-n', '-300']],
    ['knecht-label', ['add']],
    ['knecht-reply', []],
    ['knecht-status', []],
    ['knecht-git', ['open-pr']],
  ])('%s prints its usage where a pipe cannot swallow it', async (name, args) => {
    const result = await cli(name, args)
    expect(result.exitCode).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('usage:')
  })

  it('prints help that was asked for on stdout', async () => {
    const result = await cli('knecht-logs', ['--help'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('usage: knecht-logs')
  })
})
