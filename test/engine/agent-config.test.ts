import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import type { AgentConfigView } from '#shared/utils/agent-config'

const access = vi.hoisted(() => ({ owner: true }))
vi.mock('#server/utils/owner', async () => {
  const { createError } = await import('h3')
  return {
    requireOwner: async () => {
      if (!access.owner) throw createError({ statusCode: 403, statusMessage: 'Only an owner can do this.' })
    },
  }
})

const repo = vi.hoisted(() => ({
  sha: 'c0ffee0000000000000000000000000000000000',
  files: {} as Record<string, { content: string, mode?: string }>,
  fail: null as string | null,
  blobReads: 0,
  onReadTree: null as (() => Promise<void>) | null,
}))
vi.mock('#server/utils/github-app', () => ({
  readRepoTree: async (_owner: string, _repo: string, _branch: string, dir = '', skipSha?: string) => {
    if (repo.onReadTree) await repo.onReadTree()
    if (repo.fail) throw new Error(repo.fail)
    if (skipSha && skipSha === repo.sha) return { status: 'unchanged' as const, sha: repo.sha }
    const prefix = dir ? `${dir}/` : ''
    const entries = Object.entries(repo.files)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, f]) => ({ path: path.slice(prefix.length), mode: f.mode ?? '100644', size: f.content.length, sha: `blob:${path}` }))
    if (dir && !entries.length) return { status: 'missing-dir' as const, sha: repo.sha }
    return { status: 'ok' as const, sha: repo.sha, entries }
  },
  readRepoBlob: async (_owner: string, _repo: string, sha: string) => {
    repo.blobReads++
    return Buffer.from(repo.files[sha.slice('blob:'.length)]!.content)
  },
}))

const { getAgentConfigRow, prepareAgentConfig, replaceAgentConfig, switchToKnechtConfig, onAgentConfigRepoPush } = await import('#server/utils/agent-config')
const { readProjectOpencodeFiles } = await import('#server/utils/agent-catalog')
const get = (await import('#server/api/agent-config/index.get')).default
const putSource = (await import('#server/api/agent-config/source.put')).default
const sync = (await import('#server/api/agent-config/sync.post')).default
const putFile = (await import('#server/api/agent-config/files.put')).default
const deleteFile = (await import('#server/api/agent-config/files.delete')).default
const importFolder = (await import('#server/api/agent-config/import.post')).default

const view = async () => (await callRoute(get, { method: 'GET' })).json as AgentConfigView
const put = (body: object) => callRoute(putFile, { method: 'POST', body })
const prepared = (files: Record<string, string>) => prepareAgentConfig(Object.entries(files).map(([p, c]) => [p, Buffer.from(c)]))

beforeEach(() => {
  access.owner = true
  repo.sha = 'c0ffee0000000000000000000000000000000000'
  repo.files = {}
  repo.fail = null
  repo.blobReads = 0
  repo.onReadTree = null
  switchToKnechtConfig()
  replaceAgentConfig([])
})

describe('prepareAgentConfig', () => {
  it('rejects invalid JSON and oversized rules', () => {
    expect(() => prepared({ 'opencode.json': '{ nope' })).toThrow('not valid JSON')
    expect(() => prepared({ 'opencode.json': '[]' })).toThrow('must contain a JSON object')
    expect(() => prepared({ 'AGENTS.md': 'x'.repeat(33 * 1024) })).toThrow('part of every prompt')
  })

  it('keeps only the opencode.json keys Knecht uses, so imported secrets are not stored', () => {
    const files = prepared({
      'opencode.json': JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        provider: { anthropic: { options: { apiKey: 'sk-secret' } } },
        mcp: { docs: { type: 'remote', url: 'https://x', headers: { Authorization: 'Bearer t' } } },
        agent: { reviewer: { description: 'Reviews' } },
      }),
    })
    expect(JSON.parse(files.get('opencode.json')!.toString('utf8'))).toEqual({
      $schema: 'https://opencode.ai/config.json',
      agent: { reviewer: { description: 'Reviews' } },
    })
  })

  it('rejects paths where a file and a folder share the same path', () => {
    expect(() => prepared({
      'commands/x.md': 'a',
      'commands/x.md-extra.md': 'b',
      'commands/x.md/y.md': 'c',
    })).toThrow('cannot be both a file and a folder')
  })
})

describe('readProjectOpencodeFiles', () => {
  it('reads .opencode commands, agents, skills and opencode.json while ignoring symlinks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'knecht-proj-oc-'))
    const outside = mkdtempSync(join(tmpdir(), 'knecht-outside-'))
    try {
      mkdirSync(join(dir, '.opencode/commands/git'), { recursive: true })
      mkdirSync(join(dir, '.opencode/agents'), { recursive: true })
      writeFileSync(join(dir, '.opencode/commands/git/commit.md'), '---\ndescription: Commit\n---\n')
      writeFileSync(join(dir, '.opencode/agents/reviewer.md'), '---\ndescription: Review\n---\n')
      writeFileSync(join(dir, '.opencode/opencode.json'), '{"command":{"lint":{"description":"Lint"}}}')
      mkdirSync(join(dir, '.opencode/skills/deploy'), { recursive: true })
      mkdirSync(join(dir, '.claude/skills/review-pr'), { recursive: true })
      writeFileSync(join(dir, '.opencode/skills/deploy/SKILL.md'), '---\ndescription: Deploy\n---\n')
      writeFileSync(join(dir, '.claude/skills/review-pr/SKILL.md'), '---\ndescription: Review a PR\n---\n')
      writeFileSync(join(outside, 'secret.md'), 'secret')
      symlinkSync(join(outside, 'secret.md'), join(dir, '.opencode/commands/leak.md'))
      symlinkSync(outside, join(dir, '.opencode/agents/linked'))

      const files = readProjectOpencodeFiles(dir)
      expect(files.map(([p]) => p).sort()).toEqual([
        'agents/reviewer.md',
        'commands/git/commit.md',
        'opencode.json',
        'skills/deploy/SKILL.md',
        'skills/review-pr/SKILL.md',
      ])
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('agent config managed in Knecht', () => {
  it('imports a folder and edits files verbatim', async () => {
    const form = new FormData()
    form.append('AGENTS.md', new Blob(['# Rules\n']), 'f')
    form.append('skills/review/SKILL.md', new Blob(['---\ndescription: Review\n---\n']), 'f')
    const imported = (await callRoute(importFolder, { form })).json as AgentConfigView
    expect(imported.files.map(f => f.path)).toEqual(['AGENTS.md', 'skills/review/SKILL.md'])

    const edited = await put({ path: 'AGENTS.md', content: '# Rules v2\n' })
    expect(edited.status).toBe(200)
    const after = edited.json as AgentConfigView
    expect(after.revision).not.toBe(imported.revision)
    expect(after.files.find(f => f.path === 'AGENTS.md')?.content).toBe('# Rules v2\n')
  })
  it('refuses paths opencode would not read and deletes files', async () => {
    expect((await put({ path: 'plugins/x.ts', content: '' })).status).toBe(400)
    expect((await put({ path: '../escape.md', content: '' })).status).toBe(400)
    await put({ path: 'agents/a.md', content: 'A' })
    expect((await put({ path: 'agents/a.md/b.md', content: 'B' })).status).toBe(400)
    const removed = await callRoute(deleteFile, { method: 'DELETE', body: { path: 'agents/a.md' } })
    expect((removed.json as AgentConfigView).files).toEqual([])
    await put({ path: 'commands/x.md/y.md', content: 'Y' })
    expect((await put({ path: 'commands/x.md', content: 'X' })).status).toBe(400)
  })
})

describe('agent config from GitHub', () => {
  const source = { source: 'github', repo: 'acme/agent-config', branch: 'main', dir: '/opencode/' }

  it('skips fetching blobs when the branch commit has not changed', async () => {
    repo.files = { 'opencode/AGENTS.md': { content: '# v1' } }
    await callRoute(putSource, { method: 'POST', body: source })
    expect(repo.blobReads).toBe(1)

    const res = await callRoute(sync, { method: 'POST' })
    expect(res.status).toBe(200)
    expect(repo.blobReads).toBe(1)
  })

  it('refuses a folder that is not in the repo', async () => {
    repo.files = { 'opencode/AGENTS.md': { content: '# Team rules' } }
    const res = await callRoute(putSource, { method: 'POST', body: { ...source, dir: 'opencod' } })
    expect(res.status).toBe(400)
    expect((await view()).source).toBe('knecht')
  })

  it('keeps the last good snapshot and shows the error when a sync fails', async () => {
    repo.files = { 'opencode/AGENTS.md': { content: '# v1' } }
    await callRoute(putSource, { method: 'POST', body: source })
    repo.sha = 'deadbeef'
    repo.fail = 'Bad credentials'
    expect((await callRoute(sync, { method: 'POST' })).status).toBe(502)
    const config = await view()
    expect(config.error).toBe('Bad credentials')
    expect(config.files.map(f => f.content)).toEqual(['# v1'])
  })

  it('discards an in-flight sync if the owner switches back to Knecht', async () => {
    repo.files = { 'opencode/AGENTS.md': { content: '# v1' } }
    await callRoute(putSource, { method: 'POST', body: source })
    repo.sha = 'beef'
    repo.files = { 'opencode/AGENTS.md': { content: '# v2 from github' } }
    let release!: () => void
    const started = new Promise<void>((resolve) => {
      repo.onReadTree = () => {
        resolve()
        return new Promise<void>(r => release = r)
      }
    })
    const inflight = callRoute(sync, { method: 'POST' })
    await started
    switchToKnechtConfig()
    await put({ path: 'AGENTS.md', content: '# local edit' })
    release()
    await inflight
    const config = await view()
    expect(config.source).toBe('knecht')
    expect(config.files.find(f => f.path === 'AGENTS.md')?.content).toBe('# local edit')
  })

  it('syncs on a push to the configured branch only', async () => {
    repo.files = { 'opencode/AGENTS.md': { content: '# v1' } }
    await callRoute(putSource, { method: 'POST', body: source })
    repo.files = { 'opencode/AGENTS.md': { content: '# v2' } }
    repo.sha = 'beef'
    onAgentConfigRepoPush('acme/agent-config', 'feature')
    onAgentConfigRepoPush('acme/other', 'main')
    await new Promise(r => setTimeout(r, 50))
    expect((await view()).files[0]?.content).toBe('# v1')
    onAgentConfigRepoPush('ACME/agent-config', 'main')
    await vi.waitFor(async () => expect((await view()).files[0]?.content).toBe('# v2'))
  })

  it('only lets an owner change the config or sync it', async () => {
    access.owner = false
    const form = new FormData()
    form.append('AGENTS.md', new Blob(['# Rules']), 'f')
    expect((await callRoute(get, { method: 'GET' })).status).toBe(200)
    expect((await callRoute(putSource, { method: 'POST', body: { source: 'knecht' } })).status).toBe(403)
    expect((await put({ path: 'AGENTS.md', content: '# x' })).status).toBe(403)
    expect((await callRoute(deleteFile, { method: 'DELETE', body: { path: 'AGENTS.md' } })).status).toBe(403)
    expect((await callRoute(importFolder, { form })).status).toBe(403)
    expect((await callRoute(sync, { method: 'POST' })).status).toBe(403)
    expect(getAgentConfigRow().source).toBe('knecht')
  })
})
