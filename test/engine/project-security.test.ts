import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ecosystem, Notice, Release } from '@knecht-works/bote'
import { makeProject } from '../helpers/db'

let files: Record<string, string> = {}
const readFile = vi.fn(async (_: unknown, path: string) => files[path] ?? null)
// The content stands in for the blob SHA: it changes exactly when the file does.
const fileShas = async () => ({ ...files })
vi.mock('#server/git', () => ({ gitProvider: () => ({ readFile, fileShas }) }))

let releases: Record<string, Release[]> = {}
// The server caches the notices, so every test fills the same array.
const notices: Notice[] = []
vi.mock('@knecht-works/bote', async importOriginal => ({
  ...await importOriginal<typeof import('@knecht-works/bote')>(),
  loadNotices: async () => notices,
  loadVersions: async (_: unknown, name: string) => releases[name] ?? [],
}))

const { projectSecurity } = await import('#server/utils/security')

function notice(id: string, name: string, fixed: string, ecosystem: Ecosystem = 'Packagist'): Notice {
  return {
    id,
    ids: [id],
    related: [],
    kind: 'advisory',
    affected: [{ ecosystem, name, ranges: [{ introduced: '0', fixed }], rangeConfidence: 'parsed', affectedRaw: null, patchedRaw: null, affectedText: `< ${fixed}`, patched: [fixed] }],
    severity: 'high',
    sourceSeverity: 'high',
    title: `Issue in ${name}`,
    titleSource: 'generated',
    url: `https://example.test/${id}`,
    sources: [],
    license: 'NOASSERTION',
    publishedAt: '2026-01-01T00:00:00Z',
    modifiedAt: '2026-01-01T00:00:00Z',
  }
}

describe('projectSecurity', () => {
  beforeEach(() => {
    files = {}
    releases = {}
    readFile.mockClear()
    notices.length = 0
  })

  it('plans the Composer updates of a PHP project and leaves its npm build tooling out', async () => {
    files['composer.json'] = JSON.stringify({ require: { 'craftcms/cms': '^5.0' } })
    files['composer.lock'] = JSON.stringify({ packages: [
      { name: 'craftcms/cms', version: '5.10.9', require: { 'twig/twig': '~3.27.0', 'guzzlehttp/psr7': '^2.0' } },
      { name: 'twig/twig', version: '3.27.0' },
      { name: 'guzzlehttp/psr7', version: '2.6.0' },
    ] })
    files['package-lock.json'] = JSON.stringify({ packages: { '': {} } })
    releases['craftcms/cms'] = [{ version: '5.10.9', requires: { 'twig/twig': '~3.27.0' } }, { version: '5.11.5', requires: { 'twig/twig': '~3.31.0' } }]
    releases['twig/twig'] = [{ version: '3.27.0', requires: {} }, { version: '3.31.1', requires: {} }]
    releases['guzzlehttp/psr7'] = [{ version: '2.6.0', requires: {} }, { version: '2.7.1', requires: {} }]
    notices.push(notice('TWIG-1', 'twig/twig', '3.31.1'), notice('PSR7-1', 'guzzlehttp/psr7', '2.7.1'))

    const { plans } = await projectSecurity(makeProject({ framework: 'craftcms' }))

    expect(plans).toHaveLength(1)
    expect(plans[0]).toMatchObject({ manager: 'composer' })
    expect(plans[0]!.fixes.map(f => [f.kind, f.package, f.target, f.closes.map(i => i.id)])).toEqual([
      ['update', 'craftcms/cms', '5.11.5', ['TWIG-1']],
      ['transitive', 'guzzlehttp/psr7', '2.7.1', ['PSR7-1']],
    ])
    expect(plans[0]!.fixes[0]!.unlocks).toEqual([{ package: 'twig/twig', installed: '3.27.0', target: '3.31.1' }])
  })

  it('plans from pnpm-lock.yaml over a stale package-lock.json', async () => {
    files['package.json'] = JSON.stringify({ dependencies: { 'vendor-lib': '^1.0.0' } })
    files['package-lock.json'] = JSON.stringify({ packages: { '': {} } })
    files['pnpm-lock.yaml'] = [
      'lockfileVersion: \'9.0\'',
      'importers:',
      '  .:',
      '    dependencies:',
      '      vendor-lib:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0',
      'packages:',
      '  vendor-lib@1.0.0: {}',
      'snapshots:',
      '  vendor-lib@1.0.0: {}',
    ].join('\n')
    releases['vendor-lib'] = [{ version: '1.0.0', requires: {} }, { version: '1.0.1', requires: {} }]
    notices.push(notice('LIB-1', 'vendor-lib', '1.0.1', 'npm'))

    const { plans } = await projectSecurity(makeProject({ framework: 'nuxt' }))

    expect(plans.map(p => p.manager)).toEqual(['pnpm'])
    expect(plans[0]!.fixes.map(f => [f.package, f.target, f.closes.map(i => i.id)])).toEqual([['vendor-lib', '1.0.1', ['LIB-1']]])
  })

  it('still answers when package.json does not parse', async () => {
    files['package.json'] = '{'
    files['package-lock.json'] = JSON.stringify({ packages: { '': {} } })

    expect(await projectSecurity(makeProject({ framework: 'nuxt' }))).toEqual({ plans: [{ ecosystem: 'npm', manager: 'npm', fixes: [] }] })
  })

  it('answers from the cache until a lockfile changes', async () => {
    const project = makeProject({ framework: 'craftcms' })
    files['composer.lock'] = JSON.stringify({ packages: [{ name: 'twig/twig', version: '3.27.0' }] })
    releases['twig/twig'] = [{ version: '3.27.0', requires: {} }, { version: '3.31.1', requires: {} }]
    notices.push(notice('TWIG-1', 'twig/twig', '3.31.1'))

    const first = await projectSecurity(project)
    expect(await projectSecurity(project)).toBe(first)
    expect(readFile).toHaveBeenCalledTimes(2)

    files['composer.lock'] = JSON.stringify({ packages: [{ name: 'twig/twig', version: '3.31.1' }] })
    expect(await projectSecurity(project)).toEqual({ plans: [{ ecosystem: 'Packagist', manager: 'composer', fixes: [] }] })
  })

  it('answers with the old plan past an hour while a new one picks up the latest notices', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const project = makeProject({ framework: 'craftcms' })
      files['composer.lock'] = JSON.stringify({ packages: [{ name: 'twig/twig', version: '3.27.0' }] })
      releases['twig/twig'] = [{ version: '3.27.0', requires: {} }, { version: '3.31.1', requires: {} }]
      const first = await projectSecurity(project)

      notices.push(notice('TWIG-1', 'twig/twig', '3.31.1'))
      vi.advanceTimersByTime(61 * 60 * 1000)
      expect(await projectSecurity(project)).toBe(first)
      await vi.waitFor(async () => expect((await projectSecurity(project)).plans[0]!.fixes).toHaveLength(1))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('plans from the lockfile of the package manager package.json names', async () => {
    files['package.json'] = JSON.stringify({ packageManager: 'npm@10.9.0', dependencies: { 'vendor-lib': '^1.0.0' } })
    files['package-lock.json'] = JSON.stringify({ packages: { '': { dependencies: { 'vendor-lib': '^1.0.0' } }, 'node_modules/vendor-lib': { version: '1.0.0' } } })
    files['yarn.lock'] = '# yarn lockfile v1\n'
    releases['vendor-lib'] = [{ version: '1.0.0', requires: {} }, { version: '1.0.1', requires: {} }]
    notices.push(notice('LIB-1', 'vendor-lib', '1.0.1', 'npm'))

    const { plans } = await projectSecurity(makeProject({ framework: 'nuxt' }))

    expect(plans.map(p => p.manager)).toEqual(['npm'])
    expect(plans[0]!.fixes.map(f => [f.package, f.target])).toEqual([['vendor-lib', '1.0.1']])
  })

  it('falls back to the lockfile order when the named package manager has no lockfile', async () => {
    files['package.json'] = JSON.stringify({ packageManager: 'pnpm@9.1.0' })
    files['package-lock.json'] = JSON.stringify({ packages: { '': {} } })

    expect((await projectSecurity(makeProject({ framework: 'nuxt' }))).plans.map(p => p.manager)).toEqual(['npm'])
  })

  it('keeps the plan in the database across a restart and forgets it with the project', async () => {
    const project = makeProject({ framework: 'craftcms' })
    files['composer.lock'] = JSON.stringify({ packages: [{ name: 'twig/twig', version: '3.27.0' }] })
    releases['twig/twig'] = [{ version: '3.27.0', requires: {} }, { version: '3.31.1', requires: {} }]
    notices.push(notice('TWIG-1', 'twig/twig', '3.31.1'))
    const first = await projectSecurity(project)
    readFile.mockClear()

    vi.resetModules()
    const restarted = await import('#server/utils/security')
    expect(await restarted.projectSecurity(project)).toEqual(first)
    expect(readFile).not.toHaveBeenCalled()

    const { deleteProjectCascade } = await import('#server/stores/projects')
    const { getSecurityPlan } = await import('#server/stores/security-plans')
    deleteProjectCascade(project.id, [])
    expect(getSecurityPlan(project.id)).toBeUndefined()
  })

  it('drops stored plans nobody asked for in a month', async () => {
    const { getSecurityPlan, saveSecurityPlan } = await import('#server/stores/security-plans')
    const old = makeProject()
    const current = makeProject()
    saveSecurityPlan(old.id, 'old', { plans: [] }, new Date(Date.now() - 31 * 24 * 60 * 60 * 1000))
    saveSecurityPlan(current.id, 'current', { plans: [] }, new Date())

    expect(getSecurityPlan(old.id)).toBeUndefined()
    expect(getSecurityPlan(current.id)?.key).toBe('current')
  })
})
