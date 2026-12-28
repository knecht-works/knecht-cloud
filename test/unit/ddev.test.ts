import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it, vi } from 'vitest'
import { devServerIsPreview, previewTargetPort, readDdevHosts, reservedHostPortsIn, writeDdevConfig } from '#server/daemon/ddev'
import { normalizeSharedFolder } from '#server/utils/storage'
import { parseEnvText } from '#shared/utils/env'
import { resolveEnv, type ResolvedEnv } from '#shared/utils/env-spec'
import { stageSandboxScripts } from '../helpers/sandbox-tools'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

function tracked(hosts: string[] = []): ResolvedEnv {
  return resolveEnv({
    source: 'ddev',
    fields: {
      hosts: { value: hosts, source: '.ddev/config.yaml' },
      hasDb: { value: true, source: '.ddev/config.yaml' },
    },
    warnings: [],
  }, { phpVersion: null, nodeVersion: null, packageManager: null, database: null, devServer: null, previewPort: null })
}

function checkout(configYaml?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-ddev-'))
  mkdirSync(join(dir, '.ddev'))
  if (configYaml) writeFileSync(join(dir, '.ddev', 'config.yaml'), configYaml)
  return dir
}

const cacheEnv = [
  'COMPOSER_CACHE_DIR=/mnt/knecht-package-cache/composer',
  'npm_config_cache=/mnt/knecht-package-cache/npm',
  'COREPACK_HOME=/mnt/knecht-package-cache/corepack',
  'pnpm_config_store_dir=/mnt/knecht-package-cache/pnpm-store',
  'YARN_CACHE_FOLDER=/mnt/knecht-package-cache/yarn',
  'YARN_GLOBAL_FOLDER=/mnt/knecht-package-cache/yarn-berry',
  'BUN_INSTALL_CACHE_DIR=/mnt/knecht-package-cache/bun',
]

const previewDdevEnv = [
  'DDEV_PRIMARY_URL=http://7.preview.knecht.test',
  'DDEV_PRIMARY_URL_WITHOUT_PORT=http://7.preview.knecht.test',
  'DDEV_PRIMARY_URL_PORT=80',
  'DDEV_SCHEME=http',
  'DDEV_HOSTNAME=7.preview.knecht.test',
  'XDEBUG_MODE=off',
]

describe('writeDdevConfig', () => {
  it('renames the project per run and injects env vars as the editor stored them', async () => {
    const dir = checkout()
    const written = await writeDdevConfig(dir, {
      sessionId: 7,
      env: tracked(),
      urlMode: 'rewrite',
      envVars: [
        { key: 'PRIMARY_SITE_URL', value: '"https://demo.ddev.site"' },
        { key: 'PLAIN', value: 'value' },
        { key: 'HALF', value: '"unbalanced' },
      ],
    })
    expect(written.injected).toBe(3)
    const doc = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8'))
    expect(doc.name).toBe('knecht-run-7')
    expect(doc.web_environment).toEqual([
      'PRIMARY_SITE_URL=\\"https://demo.ddev.site\\"',
      'PLAIN=value',
      'HALF=\\"unbalanced',
      'KNECHT_PREVIEW_URL=http://7.preview.knecht.test',
      'KNECHT_INTERNAL_URL=http://localhost',
      ...previewDdevEnv,
      ...cacheEnv,
      '__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=7.preview.knecht.test',
    ])
  })

  it('removes the override files from before the zzz- rename, and counts that as a change', async () => {
    const dir = checkout()
    writeFileSync(join(dir, '.ddev', 'config.knecht.yaml'), 'web_environment:\n  - STALE=1\n')
    writeFileSync(join(dir, '.ddev', 'docker-compose.knecht.yaml'), 'services: {}\n')
    await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env' })
    expect(existsSync(join(dir, '.ddev', 'config.knecht.yaml'))).toBe(false)
    expect(existsSync(join(dir, '.ddev', 'docker-compose.knecht.yaml'))).toBe(false)
    expect((await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env' })).changed).toBe(false)
    writeFileSync(join(dir, '.ddev', 'config.knecht.yaml'), 'web_environment:\n  - STALE=1\n')
    expect((await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env' })).changed).toBe(true)
  })

  it('starts a preview from the shared web image, and drops the browser layer older checkouts carry', async () => {
    const dir = checkout('name: demo\n')
    const layer = join(dir, '.ddev', 'web-build', 'Dockerfile.knecht-browser')
    mkdirSync(join(dir, '.ddev', 'web-build'))
    writeFileSync(layer, 'RUN npm install -g @playwright/mcp\n')
    expect((await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env' })).changed).toBe(true)
    expect(parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).webimage).toBe('knecht-web:test')
    expect(existsSync(layer)).toBe(false)
    expect((await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env' })).changed).toBe(false)
  })

  it.each(['config.yaml', 'config.web.yaml', 'config.local.yml'])('keeps the web image a repo sets in %s and adds the browser on top', async (file) => {
    const dir = checkout('name: demo\n')
    writeFileSync(join(dir, '.ddev', file), 'name: demo\nwebimage: registry.example:5000/web:1\n')
    await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env' })
    expect(parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).webimage).toBeUndefined()
    expect(readFileSync(join(dir, '.ddev', 'web-build', 'Dockerfile.knecht-browser'), 'utf8')).toContain('@playwright/mcp')
  })

  it('bind-mounts shared folders writable and creates their host dirs', async () => {
    const data = mkdtempSync(join(tmpdir(), 'knecht-data-'))
    vi.stubEnv('KNECHT_DATA_DIR', data)
    stageSandboxScripts(data)
    try {
      const dir = checkout()
      await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: [], urlMode: 'env', shared: { projectId: 5, folders: ['web/uploads', '/etc', ''] } })
      const compose = parse(readFileSync(join(dir, '.ddev', 'docker-compose.zzz-knecht.yaml'), 'utf8'))
      const host = join(data, 'shared', '5', 'web/uploads')
      expect(compose.services.web.volumes).toContain(`${host}:/var/www/html/web/uploads`)
      expect(compose.services.web.volumes.filter((v: string) => !v.endsWith(':ro') && !v.startsWith('knecht-package-cache:'))).toHaveLength(1)
      // The host dir exists (docker would create a root-owned one otherwise).
      expect(existsSync(host)).toBe(true)
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('normalizeSharedFolder', () => {
  it('rejects empty, absolute and escaping paths and knecht internals', () => {
    for (const bad of ['', '  ', '/etc', 'C:/x', 'a/../../b', '..', '.git/hooks', '.ddev/x', '.knecht', 'web:ro', 'web/${SECRET}', 'web\nx']) {
      expect(normalizeSharedFolder(bad)).toBeNull()
    }
  })
})

describe('readDdevHosts', () => {
  it('degrades to nulls on a missing or nameless config', () => {
    expect(readDdevHosts(checkout())).toEqual({ primary: null, all: [] })
    expect(readDdevHosts(checkout('webserver_type: nginx-fpm'))).toEqual({ primary: null, all: [] })
  })
})

describe('previewTargetPort', () => {
  const generated = { previewHosts: [], previewPort: 3000 }
  const trackedWithDev = { previewHosts: ['demo.ddev.site'], previewPort: 5173 }
  const trackedPlain = { previewHosts: ['demo.ddev.site'], previewPort: null }

  it('serves a generated environment from its dev server, a repo with its own config from its web server', () => {
    expect(devServerIsPreview(generated)).toBe(true)
    expect(devServerIsPreview(trackedWithDev)).toBe(false)
    expect(devServerIsPreview({ previewHosts: [], previewPort: null })).toBe(false)
    expect(previewTargetPort(generated)).toBe(41000)
    expect(previewTargetPort(trackedWithDev)).toBe(80)
    expect(previewTargetPort(trackedPlain)).toBe(80)
  })
})

describe('env value references', () => {
  it('expands $NAME from the session and earlier lines, keeps unknown names and escapes $ for compose', async () => {
    const dir = checkout()
    await writeDdevConfig(dir, {
      sessionId: 7,
      env: tracked(),
      envVars: [
        { key: 'APP_URL', value: '$KNECHT_PREVIEW_URL' },
        { key: 'SITE_URL', value: '${APP_URL}/en' },
        { key: 'PASS', value: 'pa$$word' },
        { key: 'OTHER', value: '$UNKNOWN' },
      ],
      urlMode: 'env',
    })
    const doc = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8'))
    expect(doc.web_environment.slice(0, 4)).toEqual([
      'APP_URL=http://7.preview.knecht.test',
      'SITE_URL=http://7.preview.knecht.test/en',
      'PASS=pa$$$$word',
      'OTHER=$$UNKNOWN',
    ])
  })

  it('escapes quotes, backslashes and newlines so the value survives ddev pasting it between double quotes', async () => {
    const dir = checkout()
    const values = ['{"a": "b", "n": [1, 2]}', 'it\'s "x"', 'C:\\path\\n', 'foo #bar: baz', '-----BEGIN KEY-----\nab"c==\n-----END KEY-----']
    await writeDdevConfig(dir, { sessionId: 7, env: tracked(), envVars: values.map((value, i) => ({ key: `V${i}`, value })), urlMode: 'env' })
    const entries = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).web_environment.slice(0, values.length) as string[]
    const compose = parse(entries.map(e => `- "${e}"`).join('\n'))
    expect(compose).toEqual(values.map((value, i) => `V${i}=${value}`))
  })
})

describe('ddev URL variables', () => {
  const read = (dir: string) => (parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).web_environment as string[])
    .filter(l => l.startsWith('DDEV_'))

  it('are what ddev writes locally in rewrite mode', async () => {
    const dir = checkout()
    await writeDdevConfig(dir, { sessionId: 7, env: tracked(['demo.ddev.site', 'alpha.ddev.site']), envVars: [], urlMode: 'rewrite' })
    expect(read(dir)).toEqual([
      'DDEV_PRIMARY_URL=https://demo.ddev.site',
      'DDEV_PRIMARY_URL_WITHOUT_PORT=https://demo.ddev.site',
      'DDEV_PRIMARY_URL_PORT=443',
      'DDEV_SCHEME=https',
      'DDEV_HOSTNAME=demo.ddev.site,alpha.ddev.site',
    ])
  })
})

describe('the site address', () => {
  const siteUrls = async (config: string, envVars: { key: string, value: string }[] = []) => {
    const dir = checkout(`name: demo\n${config}`)
    await writeDdevConfig(dir, { sessionId: 7, env: tracked(['demo.ddev.site', 'alpha.ddev.site']), envVars, urlMode: 'env' })
    return Object.fromEntries(parseEnvText(readFileSync(join(dir, '.ddev', '.env.web.zzz-knecht'), 'utf8')).map(v => [v.key, v.value]))
  }

  it('is the preview under the name the project type uses', async () => {
    expect(await siteUrls('type: craftcms')).toMatchObject({ PRIMARY_SITE_URL: 'http://7.preview.knecht.test' })
    expect(await siteUrls('type: wp-bedrock')).toMatchObject({ WP_HOME: 'http://7.preview.knecht.test', WP_SITEURL: 'http://7.preview.knecht.test/wp' })
  })

  it('is what the project says, then what the repository says', async () => {
    const repo = 'type: laravel\nweb_environment:\n  - APP_URL=https://alpha.ddev.site/shop'
    expect(await siteUrls(repo)).toMatchObject({ APP_URL: 'http://alpha--7.preview.knecht.test/shop' })
    expect(await siteUrls(repo, [{ key: 'APP_URL', value: 'https://demo.ddev.site/own' }])).toMatchObject({ APP_URL: 'http://7.preview.knecht.test/own' })
  })

  it('is left to a project that keeps ddev out of its settings', async () => {
    expect(await siteUrls('type: craftcms\ndisable_settings_management: true')).not.toHaveProperty('PRIMARY_SITE_URL')
  })
})

describe('freeHostPorts', () => {
  it('reads every project\'s used_host_ports from ddev\'s registry, and nothing from a broken one', () => {
    const registry = [
      'knecht-run-5:',
      '    approot: /data/knecht/projects/run-5',
      '    used_host_ports: ["41213", "40939", "42285"]',
      'knecht-run-6:',
      '    approot: /data/knecht/projects/run-6',
      '    used_host_ports: ["36865", "37521", "38293"]',
      'legacy:',
      '    approot: /somewhere',
    ].join('\n')
    expect([...reservedHostPortsIn(registry)].sort()).toEqual([36865, 37521, 38293, 40939, 41213, 42285].sort())
    expect(reservedHostPortsIn('')).toEqual(new Set())
    expect(reservedHostPortsIn('[not: a: map')).toEqual(new Set())
  })
})
