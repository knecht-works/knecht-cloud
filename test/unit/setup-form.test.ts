import { describe, expect, it } from 'vitest'
import { parseEnvText, type EnvVar } from '#shared/utils/env'
import type { SetupGuess } from '#shared/utils/setup'
import { emptyForm, formSettings, guessedForm, ownEnvVars, projectForm, repoSetup, UNREAD_REPO, withDatabase, withPastedEnv, type RepoMeta, type RepoSetup, type SetupForm } from '~/utils/setup-form'

const LARAVEL_EXAMPLE: EnvVar[] = [
  { key: 'APP_ENV', value: 'local' },
  { key: 'STRIPE_SECRET', value: '' },
  { key: 'DB_CONNECTION', value: 'mysql' },
  { key: 'DB_HOST', value: '127.0.0.1' },
]
const repo = (guess: Partial<SetupGuess> = {}, over: Partial<RepoSetup> = {}): RepoSetup => ({
  fixedDatabase: null,
  ddevDatabase: null,
  generated: true,
  ...over,
  guess: {
    bootCommands: { value: 'composer install', sources: ['composer.json'] },
    devServer: { command: 'npm run dev', port: 5173, commandSource: 'package.json', portSource: 'vite.config.js' },
    database: { value: 'mysql:8.4', source: '.env.example' },
    envExample: { file: '.env.example', vars: LARAVEL_EXAMPLE },
    ...guess,
  },
})
const env = (form: SetupForm) => Object.fromEntries(parseEnvText(form.envText).map(v => [v.key, v.value]))
const sqlite = repo({ database: null, envExample: { file: '.env.example', vars: [{ key: 'DB_CONNECTION', value: 'sqlite' }] } })

describe('the setup form', () => {
  it('takes over what the repo shows, with the database of the environment', () => {
    const form = guessedForm(emptyForm(), repo(), UNREAD_REPO)
    expect(form).toMatchObject({ bootCommands: 'composer install', devServer: 'npm run dev', previewPort: '5173', database: 'mysql:8.4' })
    expect(parseEnvText(form.envText)[0]).toEqual({ key: 'STRIPE_SECRET', value: '' })
    expect(env(form)).toMatchObject({ APP_ENV: 'local', DB_CONNECTION: 'mysql', DB_HOST: 'db', DB_PASSWORD: 'db' })
    expect(ownEnvVars(form, repo())).toEqual([])
  })

  it('keeps what the user typed when another branch is read', () => {
    const form = { ...guessedForm(emptyForm(), repo(), UNREAD_REPO), bootCommands: 'make setup' }
    const filled = withPastedEnv(form, repo(), [{ key: 'STRIPE_SECRET', value: 'sk_test' }, { key: 'OWN', value: '1' }])
    const next = guessedForm(filled, repo({
      bootCommands: { value: 'npm ci', sources: ['package-lock.json'] },
      devServer: null,
      database: { value: 'postgres:17', source: 'compose.yaml' },
      envExample: { file: '.env.example', vars: [{ key: 'APP_ENV', value: 'dev' }, { key: 'STRIPE_SECRET', value: '' }] },
    }), repo())
    expect(next).toMatchObject({ bootCommands: 'make setup', devServer: '', previewPort: '', database: 'postgres:17' })
    expect(env(next)).toEqual({ APP_ENV: 'dev', STRIPE_SECRET: 'sk_test', OWN: '1' })
  })

  it('moves the connection along when the user picks another database, and back', () => {
    const start = guessedForm(emptyForm(), sqlite, UNREAD_REPO)
    expect(env(start)).toEqual({ DB_CONNECTION: 'sqlite' })
    const postgres = withDatabase(start, sqlite, 'postgres:17')
    expect(env(postgres)).toMatchObject({ DB_CONNECTION: 'pgsql', DB_HOST: 'db', DB_PORT: '5432' })
    expect(env(withDatabase(postgres, sqlite, 'mysql:8.4'))).toMatchObject({ DB_CONNECTION: 'mysql', DB_PORT: '3306' })
    expect(env(withDatabase(postgres, sqlite, null))).toEqual({ DB_CONNECTION: 'sqlite' })
  })

  it('connects a pasted .env to the container instead of the machine it comes from', () => {
    const local = [{ key: 'APP_KEY', value: 'base64:abc' }, { key: 'DB_CONNECTION', value: 'pgsql' }, { key: 'DB_HOST', value: '127.0.0.1' }, { key: 'DB_PASSWORD', value: 'secret' }]
    const form = withPastedEnv(guessedForm(emptyForm(), sqlite, UNREAD_REPO), sqlite, local)
    expect(form.database).toBe('postgres:17')
    expect(env(form)).toMatchObject({ APP_KEY: 'base64:abc', DB_CONNECTION: 'pgsql', DB_HOST: 'db', DB_PASSWORD: 'db', DB_PORT: '5432' })
  })

  it('keeps the MariaDB of the repo when the pasted .env uses the mysql driver', () => {
    const mariadb = repo({ database: { value: 'mariadb:10.11', source: 'compose.yaml' } })
    const form = withPastedEnv(guessedForm(emptyForm(), mariadb, UNREAD_REPO), mariadb, [{ key: 'DB_CONNECTION', value: 'mysql' }, { key: 'DB_HOST', value: '127.0.0.1' }])
    expect(form.database).toBe('mariadb:10.11')
    expect(env(form)).toMatchObject({ DB_CONNECTION: 'mysql', DB_HOST: 'db' })
  })

  it('moves a pasted connection to the database of another branch, but not a pasted SQLite', () => {
    const noExample = { envExample: null }
    const mysql = repo(noExample)
    const postgres = repo({ ...noExample, database: { value: 'postgres:17', source: 'compose.yaml' } })
    const start = guessedForm(emptyForm(), mysql, UNREAD_REPO)
    const url = withPastedEnv(start, mysql, [{ key: 'DATABASE_URL', value: 'mysql://root@127.0.0.1/app' }])
    expect(env(guessedForm(url, postgres, mysql))).toEqual({ DATABASE_URL: 'postgresql://db:db@db:5432/db' })
    const lite = withPastedEnv(start, mysql, [{ key: 'DB_CONNECTION', value: 'sqlite' }])
    expect(env(guessedForm(lite, postgres, mysql))).toEqual({ DB_CONNECTION: 'sqlite' })
  })

  it('does not replace a database the user or the repo has chosen', () => {
    const mysql = [{ key: 'DB_CONNECTION', value: 'mysql' }, { key: 'DB_HOST', value: 'localhost' }]
    const chosen = withPastedEnv(withDatabase(emptyForm(), sqlite, 'postgres:16'), sqlite, mysql)
    expect(chosen.database).toBe('postgres:16')
    expect(env(chosen)).toMatchObject({ DB_CONNECTION: 'pgsql', DB_HOST: 'db' })

    const ddev = withPastedEnv(emptyForm(), repo({ database: null, envExample: null }, { ddevDatabase: 'mariadb', generated: false }), mysql)
    expect(ddev.database).toBeNull()
    expect(env(ddev)).toMatchObject({ DB_CONNECTION: 'mysql', DB_HOST: 'db' })

    const fixed = repo({ database: null }, { fixedDatabase: 'postgres:16' })
    expect(env(guessedForm(emptyForm(), fixed, UNREAD_REPO))).toMatchObject({ DB_CONNECTION: 'pgsql', DB_HOST: 'db' })
  })

  it('keeps a pasted connection to an outside database where the environment has none', () => {
    const outside = [{ key: 'DB_CONNECTION', value: 'mysql' }, { key: 'DB_HOST', value: 'db.example.com' }, { key: 'DB_PASSWORD', value: 'secret' }]
    const meta: RepoMeta = { ddevEnv: { detected: { source: 'ddev', fields: { hasDb: { value: false, source: '.ddev/config.yaml' } }, warnings: [] }, dbType: null }, setup: { bootCommands: { value: '', sources: [] }, devServer: null, database: null, envExample: null } }
    for (const setup of [repoSetup(meta), UNREAD_REPO]) {
      const form = withPastedEnv(emptyForm(), setup, outside)
      expect(form.database).toBeNull()
      expect(env(form)).toEqual({ DB_CONNECTION: 'mysql', DB_HOST: 'db.example.com', DB_PASSWORD: 'secret' })
    }
  })

  it('leaves a pasted SQLite connection alone', () => {
    expect(env(withPastedEnv(emptyForm(), sqlite, [{ key: 'DB_CONNECTION', value: 'sqlite' }, { key: 'A', value: '1' }]))).toEqual({ DB_CONNECTION: 'sqlite', A: '1' })
  })

  it('saves neither empty values nor what knecht.yaml sets', () => {
    const form = { ...emptyForm(), envText: 'APP_ENV=local\nSTRIPE_SECRET=', bootCommands: 'make', phpVersion: '8.3', devServer: 'npm run dev', previewPort: '5173' }
    const settings = formSettings(form, key => key === 'bootCommands')
    expect(settings.envVars).toEqual([{ key: 'APP_ENV', value: 'local' }])
    expect(settings).not.toHaveProperty('bootCommands')
    expect(settings).toMatchObject({ phpVersion: '8.3', devServer: 'npm run dev', previewPort: 5173 })
  })

  it('drops the port together with the dev server', () => {
    expect(formSettings({ ...emptyForm(), devServer: ' ', previewPort: '3000' }, () => false)).toMatchObject({ devServer: null, previewPort: null })
  })

  it('goes on with the saved settings and the changes of the agent', () => {
    const form = projectForm(
      { bootCommands: 'composer install', nodeVersion: '20', database: 'mysql:8.4', envVars: [{ key: 'APP_ENV', value: 'local' }] },
      repo(),
      [{ key: 'nodeVersion', from: '20', to: '22' }],
    )
    expect(form).toMatchObject({ bootCommands: 'composer install', nodeVersion: '22', devServer: '', database: 'mysql:8.4' })
    expect(parseEnvText(form.envText)).toEqual([{ key: 'STRIPE_SECRET', value: '' }, { key: 'APP_ENV', value: 'local' }])
  })
})
