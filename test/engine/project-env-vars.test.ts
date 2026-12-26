import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { runDataMigrations } from '#server/db/data-migrations'
import { configureSessionEnv } from '#server/daemon/ddev'
import { getProject, listProjects, updateProjectConfig } from '#server/stores/projects'
import { getProjectTool } from '#server/tools/projects'
import { sessionCheckoutDir } from '#server/utils/storage'
import type { EnvVar } from '#shared/utils/env'
import { callRoute } from '../helpers/routes'
import { makeProject, makeSession } from '../helpers/db'

const migrateOnStart = (await import('#server/plugins/migrate')).default as unknown as () => void
const listRoute = (await import('#server/api/projects/index.get')).default
const detailRoute = (await import('#server/api/projects/[id].get')).default
const patchRoute = (await import('#server/api/projects/[id].patch')).default

const VARS: EnvVar[] = [{ key: 'APP_ENV', value: 'local' }, { key: 'STRIPE_KEY', value: 'sk_live_geheim-ü$"\'' }]

const stored = (id: number) => db.get<{ v: string }>(sql`select env_vars as v from projects where id = ${id}`).v
const storePlain = (id: number, text: string) => db.run(sql`update projects set env_vars = ${text} where id = ${id}`)
const databaseFiles = () => ['', '-wal'].map(suffix => readFileSync(`${process.env.KNECHT_DB_PATH}${suffix}`, 'latin1')).join('')
function migrateAgain() {
  db.delete(schema.dataMigrations).where(eq(schema.dataMigrations.name, '0015_encrypt_env_vars')).run()
  runDataMigrations()
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('stored env variables', () => {
  it('are encrypted in the database and read back unchanged', () => {
    const project = makeProject({ envVars: VARS })
    expect(stored(project.id)).not.toMatch(/STRIPE_KEY|sk_live|APP_ENV/)
    expect(getProject(project.id)!.envVars).toEqual(VARS)
    expect(updateProjectConfig(project.id, { envVars: VARS.slice(1) })!.envVars).toEqual(VARS.slice(1))
    expect(updateProjectConfig(project.id, { envVars: [] })!.envVars).toEqual([])
  })

  it('stay out of the project list', async () => {
    makeProject({ envVars: VARS })
    const list = await callRoute(listRoute, { method: 'GET' })
    expect(list.status).toBe(200)
    expect(list.text).not.toMatch(/sk_live|envVars/)
  })
})

describe('the migration of plain env variables', () => {
  it('encrypts every value, also after it was interrupted, and leaves no copy in the file', () => {
    const [done, open, none] = [makeProject({ envVars: VARS }), makeProject(), makeProject()]
    storePlain(open.id, JSON.stringify([{ key: 'OLD_TOKEN', value: 'plain-old-token' }]))
    const alreadyEncrypted = stored(done.id)
    expect(databaseFiles()).toContain('plain-old-token')

    migrateAgain()
    expect(stored(done.id)).toBe(alreadyEncrypted)
    expect(getProject(open.id)!.envVars).toEqual([{ key: 'OLD_TOKEN', value: 'plain-old-token' }])
    expect(getProject(none.id)!.envVars).toEqual([])
    expect(databaseFiles()).not.toContain('plain-old-token')

    const once = stored(open.id)
    migrateAgain()
    expect(stored(open.id)).toBe(once)
  })

  it('never runs with the placeholder password from .env.example', () => {
    const project = makeProject()
    const plain = JSON.stringify(VARS)
    storePlain(project.id, plain)
    db.delete(schema.dataMigrations).where(eq(schema.dataMigrations.name, '0015_encrypt_env_vars')).run()
    vi.stubEnv('NUXT_SESSION_PASSWORD', readFileSync('.env.example', 'utf8').match(/^NUXT_SESSION_PASSWORD=(.*)$/m)![1]!)
    expect(migrateOnStart).toThrow(/still the placeholder/)
    expect(stored(project.id)).toBe(plain)

    vi.unstubAllEnvs()
    migrateOnStart()
    expect(getProject(project.id)!.envVars).toEqual(VARS)
  })
})

describe('after NUXT_SESSION_PASSWORD changed', () => {
  function locked() {
    const project = makeProject({ envVars: VARS })
    const other = makeProject()
    vi.stubEnv('NUXT_SESSION_PASSWORD', 'another-password-that-is-long-enough-1')
    return { project, other }
  }

  it('the projects still load and say that their variables cannot be read', async () => {
    const { project, other } = locked()
    expect(listProjects().map(p => p.id)).toEqual(expect.arrayContaining([project.id, other.id]))
    expect((await callRoute(listRoute, { method: 'GET' })).status).toBe(200)
    const detail = await callRoute(detailRoute, { method: 'GET', route: '/:id', path: `/${project.id}` })
    expect(detail.json).toMatchObject({ envVars: null })
    expect(getProject(other.id)!.envVars).toEqual([])
    expect(await getProjectTool.run({ projectId: project.id }, {} as never)).toMatchObject({ envVarKeys: null })
  })

  it('no environment is configured without its variables', async () => {
    const { project, other } = locked()
    const configure = (p: typeof project) => {
      const session = makeSession(p)
      const dir = sessionCheckoutDir(session.id)
      mkdirSync(join(dir, '.git', 'info'), { recursive: true })
      return configureSessionEnv(dir, getProject(p.id)!, session)
    }
    await expect(configure(project)).rejects.toThrow(/NUXT_SESSION_PASSWORD changed.*project settings/)
    await expect(configure(other)).resolves.toMatchObject({ injected: 0 })
  })

  it('other settings can be saved without losing them, and the old password brings them back', async () => {
    const { project } = locked()
    const patch = (body: object) => callRoute(patchRoute, { method: 'PATCH', route: '/:id', path: `/${project.id}`, body })
    expect((await patch({ bootCommands: 'npm ci' })).status).toBe(200)
    vi.unstubAllEnvs()
    expect(getProject(project.id)).toMatchObject({ envVars: VARS, bootCommands: 'npm ci' })
  })

  it('entering them again replaces them', async () => {
    const { project } = locked()
    await callRoute(patchRoute, { method: 'PATCH', route: '/:id', path: `/${project.id}`, body: { envVars: [{ key: 'NEW', value: '1' }] } })
    expect(getProject(project.id)!.envVars).toEqual([{ key: 'NEW', value: '1' }])
  })
})
