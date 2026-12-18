import { describe, expect, it } from 'vitest'
import { withSessionEnv } from '#server/utils/run-view'

const env = { webserver: 'nginx-fpm', phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null }
const generated = { ...env, detected: { source: 'generated' as const, fields: {}, warnings: [] } }
const booted = { envState: 'up' as const, tier: 'preview' as const, previewHosts: [], previewPort: null, steps: null, status: 'success' as const, workflowId: null, projectEnv: generated, projectDevServer: null, projectPreviewPort: null }

describe('withSessionEnv', () => {
  it('a booted session has a ready preview only when it serves something', () => {
    expect(withSessionEnv(booted).previewReady).toBe(false)
    expect(withSessionEnv({ ...booted, previewPort: 3000 }).previewReady).toBe(true)
    expect(withSessionEnv({ ...booted, previewPort: 3000, tier: 'code' as const }).previewReady).toBe(false)
  })
})
