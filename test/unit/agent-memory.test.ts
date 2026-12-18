import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionRuntime } from '#server/workflows/actions/types'
import { AGENT_CONFIG_SUBDIR, agentMemoryFiles, installAgentFiles, MEMORY_SUBDIR, persistAgentMemory, projectMemoryDir } from '#server/utils/agent-memory'

const PROJECT = 7

beforeEach(() => {
  vi.stubEnv('KNECHT_DATA_DIR', mkdtempSync(join(tmpdir(), 'knecht-memtest-')))
})

// Stands in for the session container: every command runs with the checkout as its working dir.
function sandboxAt(dir: string): ActionRuntime['sandbox'] {
  return {
    exec: async (command: string[], opts?: { input?: string | Uint8Array }) =>
      String((await execa(command[0]!, command.slice(1), { cwd: dir, input: opts?.input, stripFinalNewline: false })).stdout),
  } as ActionRuntime['sandbox']
}

function checkout(): string {
  return mkdtempSync(join(tmpdir(), 'knecht-memco-'))
}

function checkoutMemoryDir(dir: string): string {
  const memory = join(dir, MEMORY_SUBDIR)
  mkdirSync(memory, { recursive: true })
  return memory
}

function store(files: Record<string, string>): void {
  const dir = projectMemoryDir(PROJECT)
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
}

async function seed(dir: string, files: Record<string, string> = {}): Promise<void> {
  const memory = Object.entries(await agentMemoryFiles(PROJECT)).map(([name, text]) => [`memory/${name}`, text])
  await installAgentFiles(sandboxAt(dir), { ...files, ...Object.fromEntries(memory) })
}

describe('installAgentFiles', () => {
  it('replaces planted links instead of writing or deleting through them', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'knecht-outside-'))
    writeFileSync(join(outside, 'knecht.db'), 'DB')
    mkdirSync(join(outside, 'memory'))
    writeFileSync(join(outside, 'memory', 'other.md'), 'other project\n')
    const dir = checkout()
    mkdirSync(join(dir, AGENT_CONFIG_SUBDIR), { recursive: true })
    symlinkSync(join(outside, 'knecht.db'), join(dir, AGENT_CONFIG_SUBDIR, 'opencode.json'))
    symlinkSync(join(outside, 'memory'), join(dir, MEMORY_SUBDIR))
    await seed(dir, { 'opencode.json': '{}' })
    expect(readFileSync(join(outside, 'knecht.db'), 'utf8')).toBe('DB')
    expect(readFileSync(join(outside, 'memory', 'other.md'), 'utf8')).toBe('other project\n')
    expect(readFileSync(join(dir, AGENT_CONFIG_SUBDIR, 'opencode.json'), 'utf8')).toBe('{}')
  })
})

describe('persistAgentMemory', () => {
  it('keeps the previous store when the index exceeds its cap', async () => {
    store({ 'MEMORY.md': 'kept\n' })
    const dir = checkout()
    writeFileSync(join(checkoutMemoryDir(dir), 'MEMORY.md'), 'x'.repeat(3 * 1024))
    const log = vi.fn()
    await persistAgentMemory(PROJECT, sandboxAt(dir), log)
    expect(readFileSync(join(projectMemoryDir(PROJECT), 'MEMORY.md'), 'utf8')).toBe('kept\n')
    expect(log).toHaveBeenCalledOnce()
  })

  it('keeps the previous store when the directory exceeds its cap', async () => {
    store({ 'MEMORY.md': 'kept\n' })
    const dir = checkout()
    const memory = checkoutMemoryDir(dir)
    writeFileSync(join(memory, 'MEMORY.md'), 'ok\n')
    writeFileSync(join(memory, 'big.md'), 'x'.repeat(65 * 1024))
    const log = vi.fn()
    await persistAgentMemory(PROJECT, sandboxAt(dir), log)
    expect(existsSync(join(projectMemoryDir(PROJECT), 'big.md'))).toBe(false)
    expect(readFileSync(join(projectMemoryDir(PROJECT), 'MEMORY.md'), 'utf8')).toBe('kept\n')
    expect(log).toHaveBeenCalledOnce()
  })

  it('does not follow a memory dir that is a link to another checkout', async () => {
    store({ 'MEMORY.md': 'kept\n' })
    const other = checkout()
    writeFileSync(join(other, 'README.md'), 'other session\n')
    const dir = checkout()
    mkdirSync(join(dir, AGENT_CONFIG_SUBDIR), { recursive: true })
    symlinkSync(other, join(dir, MEMORY_SUBDIR))
    await persistAgentMemory(PROJECT, sandboxAt(dir), vi.fn())
    expect(readdirSync(projectMemoryDir(PROJECT))).toEqual(['MEMORY.md'])
  })

  it('reads all notes in one call, and a crafted file name cannot shift the others', async () => {
    const dir = checkout()
    const memory = checkoutMemoryDir(dir)
    writeFileSync(join(memory, 'MEMORY.md'), 'index\n')
    writeFileSync(join(memory, 'x\nevil.md'), 'smuggled\n')
    writeFileSync(join(memory, 'notes.md'), 'a b\nc\n')
    const sandbox = sandboxAt(dir)
    const exec = vi.spyOn(sandbox, 'exec')
    await persistAgentMemory(PROJECT, sandbox, vi.fn())
    expect(exec).toHaveBeenCalledOnce()
    expect(readdirSync(projectMemoryDir(PROJECT)).sort()).toEqual(['MEMORY.md', 'notes.md'])
    expect(readFileSync(join(projectMemoryDir(PROJECT), 'notes.md'), 'utf8')).toBe('a b\nc\n')
  })

  it('never throws, even without a checkout memory dir', async () => {
    store({ 'MEMORY.md': 'kept\n' })
    await persistAgentMemory(PROJECT, sandboxAt(checkout()), vi.fn())
    expect(readFileSync(join(projectMemoryDir(PROJECT), 'MEMORY.md'), 'utf8')).toBe('kept\n')
  })
})
