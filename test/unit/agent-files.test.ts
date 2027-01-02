import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'
import type { ActionRuntime } from '#server/workflows/actions/types'
import { AGENT_CONFIG_SUBDIR, installAgentFiles } from '#server/utils/agent-files'

// Stands in for the session container: every command runs with the checkout as its working dir.
function sandboxAt(dir: string): ActionRuntime['sandbox'] {
  return {
    exec: async (command: string[], opts?: { input?: string | Uint8Array }) =>
      String((await execa(command[0]!, command.slice(1), { cwd: dir, input: opts?.input, stripFinalNewline: false })).stdout),
  } as ActionRuntime['sandbox']
}

function checkout(): { dir: string, config: string } {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-checkout-'))
  const config = join(dir, AGENT_CONFIG_SUBDIR)
  mkdirSync(config, { recursive: true })
  return { dir, config }
}

describe('installAgentFiles', () => {
  it('replaces planted links instead of writing or deleting through them', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'knecht-outside-'))
    writeFileSync(join(outside, 'knecht.db'), 'DB')
    mkdirSync(join(outside, 'skills'))
    writeFileSync(join(outside, 'skills', 'other.md'), 'other project\n')
    const { dir, config } = checkout()
    symlinkSync(join(outside, 'knecht.db'), join(config, 'opencode.json'))
    symlinkSync(join(outside, 'skills'), join(config, 'skills'))
    await installAgentFiles(sandboxAt(dir), { 'opencode.json': '{}' })
    expect(readFileSync(join(outside, 'knecht.db'), 'utf8')).toBe('DB')
    expect(readFileSync(join(outside, 'skills', 'other.md'), 'utf8')).toBe('other project\n')
    expect(readFileSync(join(config, 'opencode.json'), 'utf8')).toBe('{}')
  })

  it('takes the files of the old project memory out of the checkout', async () => {
    const { dir, config } = checkout()
    mkdirSync(join(config, 'memory'))
    writeFileSync(join(config, 'memory', 'MEMORY.md'), 'stale\n')
    await installAgentFiles(sandboxAt(dir), { 'AGENTS.md': 'current\n' })
    expect(existsSync(join(config, 'memory'))).toBe(false)
    expect(readFileSync(join(config, 'AGENTS.md'), 'utf8')).toBe('current\n')
  })
})
