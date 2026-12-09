import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { stageOpencode } = await import('#server/plugins/agent-tools')

let tools: string

afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(tools, { recursive: true, force: true })
})

describe('stageOpencode', () => {
  it('refuses a release archive whose checksum is not the pinned one and stages nothing', async () => {
    tools = mkdtempSync(join(tmpdir(), 'knecht-tools-'))
    const fetchMock = vi.fn(async () => new Response('not the real archive'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(stageOpencode(tools, 'arm64')).rejects.toThrow(/archive for linux-arm64 has checksum .*, expected 23ca0076/)
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/download\/v2\.5\.0\/opencode-linux-arm64\.tar\.gz$/))
    expect(readdirSync(tools)).toEqual([])
  })

  it('downloads the x64 build on x64 and fails on an HTTP error', async () => {
    tools = mkdtempSync(join(tmpdir(), 'knecht-tools-'))
    const fetchMock = vi.fn(async () => new Response('gone', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(stageOpencode(tools, 'x64')).rejects.toThrow('download failed: HTTP 404')
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/opencode-linux-x64\.tar\.gz$/))
    expect(existsSync(join(tools, 'opencode'))).toBe(false)
  })
})
