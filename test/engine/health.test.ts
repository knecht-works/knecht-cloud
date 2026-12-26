import { afterEach, describe, expect, it, vi } from 'vitest'
import { coreDependencies } from '#server/utils/health'
import { makeProject } from '../helpers/db'

const releases: Record<string, unknown[]> = {
  'craft-cms': [
    { name: '5', label: '5', isLts: false, isEoas: false, eoasFrom: '2030-12-31', isEol: false, eolFrom: '2031-12-31', latest: { name: '5.12.5' } },
    { name: '4', label: '4', isLts: false, isEoas: true, eoasFrom: '2025-04-30', isEol: true, eolFrom: '2026-04-30', latest: { name: '4.18.9' } },
  ],
  'php': [
    { name: '8.4', label: '8.4', isLts: false, isEoas: false, eoasFrom: '2026-12-31', isEol: false, eolFrom: '2028-12-31', latest: { name: '8.4.28' } },
    { name: '8.1', label: '8.1', isLts: false, isEoas: true, eoasFrom: '2023-11-25', isEol: false, eolFrom: '2025-12-31', latest: { name: '8.1.33' } },
  ],
  'nodejs': [{ name: '24', label: '24 (LTS)', isLts: true, isEoas: false, eoasFrom: '2026-10-20', isEol: false, eolFrom: '2028-04-30', latest: { name: '24.11.0' } }],
}

describe('core dependencies', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('matches each version to its release cycle and leaves products without data unrated', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const product = url.split('/').pop()!
      return product in releases ? new Response(JSON.stringify({ result: { releases: releases[product], links: { html: `https://endoflife.date/${product}` } } })) : new Response('', { status: 404 })
    }))
    const project = makeProject({
      framework: 'craftcms',
      frameworkVersion: '4.17.8',
      ddevEnv: { webserver: 'nginx-fpm', phpVersion: '8.1', dbType: 'mysql', dbVersion: '8.0', nodeVersion: '24', packageManager: null },
    })

    const deps = await coreDependencies(project)
    expect(deps.map(d => [d.key, d.label, d.version, d.cycle, d.status, d.supportedUntil, d.latest])).toEqual([
      ['framework', 'Craft CMS', '4.17.8', '4', 'eol', '2026-04-30', '4.18.9'],
      ['php', 'PHP', '8.1', '8.1', 'security', '2025-12-31', '8.1.33'],
      ['node', 'Node.js', '24', '24', 'lts', '2028-04-30', '24.11.0'],
      ['database', 'MySQL', '8.0', null, null, null, null],
    ])
    expect(deps[0]!.newestCycle).toBe('5')
    expect(deps.map(d => d.source)).toEqual(['https://endoflife.date/craft-cms', 'https://endoflife.date/php', 'https://endoflife.date/nodejs', null])
  })

  it('rates the Node and PHP versions ddev falls back to when its config names none', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const project = makeProject({
      ddevEnv: { webserver: 'nginx-fpm', phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null },
    })

    const deps = await coreDependencies(project)
    expect(deps.map(d => [d.key, d.version])).toEqual([['php', '8.4'], ['node', '24']])
  })

  it('rates the Node version Knecht writes into an environment it generates', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const project = makeProject({
      ddevEnv: {
        webserver: null, phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null,
        detected: { source: 'generated', fields: {}, warnings: [] },
      },
    })

    const deps = await coreDependencies(project)
    expect(deps.map(d => [d.key, d.version])).toEqual([['php', '8.4'], ['node', '22']])
  })
})
