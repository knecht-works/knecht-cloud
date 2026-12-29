import { describe, expect, it, vi } from 'vitest'
import type { ProjectMeta } from '#server/utils/framework'
import { detectEnv } from '#server/utils/env-detect'
import { callRoute } from '../helpers/routes'

const projectMeta = vi.fn<() => Promise<ProjectMeta>>().mockRejectedValue(new Error('offline'))
vi.mock('#server/git', () => ({ gitProvider: () => ({ projectMeta }) }))
const { requireProject } = await import('#server/stores/projects')
const handler = (await import('#server/api/projects/index.post')).default

let nextRepoId = 9000
function repo() {
  const id = nextRepoId++
  return { repoProvider: 'github', repoId: String(id), owner: 'knecht-works', name: `repo-${id}`, fullName: `knecht-works/repo-${id}`, defaultBranch: 'main', private: false }
}

describe('POST /api/projects', () => {
  it('creates the project with the setup config in one go', async () => {
    const res = await callRoute(handler, {
      body: {
        ...repo(),
        envVars: [{ key: 'APP_ENV', value: 'local' }],
        bootCommands: 'pnpm install',
        database: 'mysql:8.0',
        devServer: 'pnpm dev',
        previewPort: 3000,
      },
    })
    expect(res.status).toBe(200)
    const project = requireProject((res.json as { id: number }).id)
    expect(project).toMatchObject({
      envVars: [{ key: 'APP_ENV', value: 'local' }],
      bootCommands: 'pnpm install',
      database: 'mysql:8.0',
      devServer: 'pnpm dev',
      previewPort: 3000,
    })
  })

  it.each([
    ['rewrite', 'its own ddev config', 'name: shop\n'],
    ['env', 'no ddev config', null],
  ])('starts a Shopware project in %s mode with %s', async (urlMode, _, config) => {
    const detected = detectEnv(path => path === '.ddev/config.yaml' ? config : null, 'shop')
    const ddevEnv = { webserver: null, phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null, detected }
    projectMeta.mockResolvedValueOnce({ framework: 'shopware6', frameworkVersion: null, ddevEnv })
    const res = await callRoute(handler, { body: repo() })
    expect(requireProject((res.json as { id: number }).id).urlMode).toBe(urlMode)
  })

  it('refuses a dev server without a preview port', async () => {
    const res = await callRoute(handler, { body: { ...repo(), devServer: 'pnpm dev' } })
    expect(res.status).toBe(400)
  })
})
