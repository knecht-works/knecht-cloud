import { describe, expect, it } from 'vitest'
import { type DetectedEnv, type EnvOverrides, formatEnvSummary, projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'

const none: EnvOverrides = { phpVersion: null, nodeVersion: null, packageManager: null, database: null, devServer: null, previewPort: null }

const generated: DetectedEnv = {
  source: 'generated',
  fields: {
    phpVersion: { value: '8.2', source: 'composer.json' },
    nodeVersion: { value: '20', source: '.nvmrc' },
  },
  warnings: [],
}

const tracked: DetectedEnv = {
  source: 'ddev',
  fields: {
    hosts: { value: ['demo.ddev.site', 'alpha.ddev.site'], source: '.ddev/config.yaml' },
    hasDb: { value: true, source: '.ddev/config.yaml' },
    phpVersion: { value: '8.3', source: '.ddev/config.yaml' },
  },
  warnings: [],
}

describe('resolveEnv', () => {
  it('a generated environment gets a database only when the project picks one', () => {
    const env = resolveEnv(generated, { ...none, database: 'postgres:17' })
    expect(env.hasDb).toEqual({ value: true, source: 'setting' })
    expect(env.database).toEqual({ value: 'postgres:17', source: 'setting' })
    expect(formatEnvSummary(env)).toContain('PostgreSQL 17')
  })

  it('takes the package manager from detection unless a setting names another one', () => {
    const pinned: DetectedEnv = {
      ...generated,
      fields: { ...generated.fields, packageManager: { value: { name: 'pnpm', version: '9.1.0' }, source: 'package.json' } },
    }
    expect(resolveEnv(pinned, none).packageManager).toEqual({ value: { name: 'pnpm', version: '9.1.0' }, source: 'package.json' })
    expect(resolveEnv(pinned, { ...none, packageManager: 'pnpm' }).packageManager).toEqual({ value: { name: 'pnpm', version: '9.1.0' }, source: 'setting' })
    expect(resolveEnv(pinned, { ...none, packageManager: 'bun' }).packageManager).toEqual({ value: { name: 'bun', version: null }, source: 'setting' })
  })
})

describe('formatEnvSummary', () => {
  it('points at the repo config for ddev projects, naming a dev server next to it', () => {
    expect(formatEnvSummary(resolveEnv(tracked, none)))
      .toBe('from .ddev/config.yaml: hosts demo.ddev.site, alpha.ddev.site')
    expect(formatEnvSummary(resolveEnv({ ...tracked, fields: {} }, none)))
      .toBe('from .ddev/config.yaml')
    expect(formatEnvSummary(resolveEnv(tracked, { ...none, devServer: 'npm run dev', previewPort: 5173 })))
      .toBe('from .ddev/config.yaml: hosts demo.ddev.site, alpha.ddev.site, dev server \'npm run dev\' on port 5173')
    expect(formatEnvSummary(resolveEnv({ ...tracked, fields: {} }, { ...none, devServer: 'npm run dev', previewPort: 5173 })))
      .toBe('from .ddev/config.yaml: dev server \'npm run dev\' on port 5173')
  })
})

describe('projectDetectedEnv', () => {
  it('treats rows from before detection existed as ddev projects with a database', () => {
    for (const env of [null, undefined, {}]) {
      const detected = projectDetectedEnv(env)
      expect(detected.source).toBe('ddev')
      expect(resolveEnv(detected, none).hasDb.value).toBe(true)
    }
  })
})
