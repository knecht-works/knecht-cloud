import { readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stageSandboxAssets } from '#server/plugins/agent-tools'
import { sandboxToolMounts, sandboxToolNames } from '#server/utils/sandbox-tools'

const SANDBOX = resolve(import.meta.dirname, '../../sandbox')
const missing = new Set<string>()

// Nitro serves the bundled assets; here they come from the folder it bundles.
vi.mock('nitropack/runtime', async original => ({
  ...await original<object>(),
  useStorage: () => ({ getItemRaw: async (name: string) => missing.has(name) ? null : readFile(join(SANDBOX, name)) }),
}))

describe('sandbox tools', () => {
  let data: string
  beforeEach(async () => {
    data = await mkdtemp(join(tmpdir(), 'knecht-tools-'))
    vi.stubEnv('KNECHT_DATA_DIR', data)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    missing.clear()
  })

  it('names every script in sandbox/ and every binary the image builds', () => {
    const scripts = readdirSync(SANDBOX, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name)
    expect(sandboxToolNames('asset').sort()).toEqual(scripts.sort())
    const binaries = [...readFileSync('Dockerfile', 'utf8').matchAll(/^COPY --from=forward \S+ \/usr\/local\/lib\/knecht\/(\S+)$/gm)].map(m => m[1])
    expect(sandboxToolNames('image').sort()).toEqual(binaries.sort())
  })

  it('mounts every staged script, and works without the binaries and downloads', async () => {
    await stageSandboxAssets()
    const scripts = await readdir(join(data, 'tools'))
    expect(sandboxToolMounts().map(m => m.split(':')[0]).sort()).toEqual(scripts.map(name => join(data, 'tools', name)).sort())
  })

  it('refuses to stage from a build that lacks a script', async () => {
    missing.add('knecht-git')
    await expect(stageSandboxAssets()).rejects.toThrow('knecht-git')
  })

  it('refuses to boot a sandbox without one of its scripts', async () => {
    await stageSandboxAssets()
    await rm(join(data, 'tools', 'knecht-git'))
    expect(() => sandboxToolMounts()).toThrow('knecht-git')
  })
})
