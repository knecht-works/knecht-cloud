import { mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { writeDdevConfig } from '#server/daemon/ddev'
import { KNECHT_CONFIG_FILE } from '#server/daemon/sandbox'
import { readWebEnvironment } from '#server/daemon/workspace'
import { resolveEnv } from '#shared/utils/env-spec'
import type { EnvVar } from '#shared/utils/env'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

async function configured(envVars: EnvVar[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-workspace-'))
  mkdirSync(join(dir, '.ddev'))
  writeFileSync(join(dir, '.ddev', 'config.yaml'), 'name: demo\ntype: craftcms\ncomposer_root: app\n')
  await writeDdevConfig(dir, {
    sessionId: 7,
    env: resolveEnv({
      source: 'ddev',
      fields: {
        hosts: { value: ['demo.ddev.site'], source: '.ddev/config.yaml' },
        hasDb: { value: true, source: '.ddev/config.yaml' },
      },
      warnings: [],
    }, { phpVersion: null, nodeVersion: null, packageManager: null, database: null, devServer: null, previewPort: null }),
    urlMode: 'rewrite',
    envVars,
    shared: { projectId: 3, folders: [] },
  })
  return dir
}

describe('readWebEnvironment', () => {
  it('hands on values with quotes, backslashes, dollars and newlines as the project has them', async () => {
    const vars = ['{"a": "b"}', 'C:\\new', 'pa$$word', '-----BEGIN KEY-----\nab==\n-----END KEY-----'].map((value, i) => ({ key: `V${i}`, value }))
    expect(readWebEnvironment(await configured(vars))).toEqual(expect.arrayContaining(vars.map(v => `${v.key}=${v.value}`)))
  })

  it('refuses a checkout Knecht has not configured yet', () => {
    expect(() => readWebEnvironment(mkdtempSync(join(tmpdir(), 'knecht-workspace-')))).toThrow(/no Knecht environment config/)
  })

  it('refuses a Knecht config that links to another session\'s', async () => {
    const other = await configured([{ key: 'SECRET', value: 'other project' }])
    const dir = await configured([])
    const own = join(dir, '.ddev', KNECHT_CONFIG_FILE)
    renameSync(own, `${own}.bak`)
    symlinkSync(join(other, '.ddev', KNECHT_CONFIG_FILE), own)
    expect(() => readWebEnvironment(dir)).toThrow(/no Knecht environment config/)
  })

  it('refuses a .ddev dir that links elsewhere', async () => {
    const other = await configured([])
    const dir = mkdtempSync(join(tmpdir(), 'knecht-workspace-'))
    symlinkSync(join(other, '.ddev'), join(dir, '.ddev'))
    expect(() => readWebEnvironment(dir)).toThrow(/no Knecht environment config/)
  })
})
