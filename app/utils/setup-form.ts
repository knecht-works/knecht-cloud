import { emptyFirst, envVarsToText, mergeEnvVars, parseEnvText, type EnvVar } from '#shared/utils/env'
import { projectDetectedEnv, type DatabaseType, type DdevDatabase, type DetectedEnv, type EnvOverrides, type StackOverrides } from '#shared/utils/env-spec'
import { containerType, databaseOfVars, databaseTypeOf, DEFAULT_DATABASES, withContainerDatabase } from '#shared/utils/container-database'
import type { SettingChange, SetupGuess } from '#shared/utils/setup'
import { parsePort } from '~/utils/dev-server'

export interface SetupForm extends StackOverrides {
  envText: string
  bootCommands: string
  devServer: string
  previewPort: string
}

export interface RepoSetup {
  guess: SetupGuess | null
  // Set by knecht.yaml, so the form has no say in it.
  fixedDatabase: DdevDatabase | null
  // The one in the repo's own ddev config.
  ddevDatabase: DatabaseType | null
  // Only an environment Knecht generates can get another database.
  generated: boolean
}

export const UNREAD_REPO: RepoSetup = { guess: null, fixedDatabase: null, ddevDatabase: null, generated: false }

export interface RepoMeta {
  ddevEnv: { detected?: DetectedEnv, dbType: string | null }
  setup: SetupGuess
}

export function repoSetup({ ddevEnv, setup }: RepoMeta): RepoSetup {
  const { source, fields, repoConfig } = projectDetectedEnv(ddevEnv)
  const ddev = source === 'ddev'
  return {
    guess: setup,
    fixedDatabase: ddev ? null : repoConfig?.database ?? null,
    ddevDatabase: ddev && fields.hasDb?.value ? containerType(ddevEnv.dbType ?? 'mariadb') : null,
    generated: !ddev,
  }
}

export const emptyForm = (): SetupForm => ({
  envText: '',
  phpVersion: null,
  nodeVersion: null,
  packageManager: null,
  database: null,
  bootCommands: '',
  devServer: '',
  previewPort: '',
})

const guessed = ({ guess }: RepoSetup) => ({
  bootCommands: guess?.bootCommands.value ?? '',
  devServer: guess?.devServer?.command ?? '',
  previewPort: guess?.devServer ? String(guess.devServer.port) : '',
  database: guess?.database?.value ?? null,
})

// The database the environment runs, whatever the form says.
const effectiveDatabase = (repo: RepoSetup, database: DdevDatabase | null) => repo.ddevDatabase ?? repo.fixedDatabase ?? database

// What the repo's example file says, connected to the container of the database.
// For a ddev repo it comes connected already, or stays on SQLite.
function exampleVars(repo: RepoSetup, database: DdevDatabase | null): EnvVar[] {
  return withContainerDatabase(repo.guess?.envExample?.vars ?? [], repo.ddevDatabase ? null : effectiveDatabase(repo, database))
}

// Whoever brings SQLite does not want the container.
function connected(vars: EnvVar[], database: DdevDatabase | DatabaseType | null): EnvVar[] {
  const sqlite = databaseTypeOf(vars.find(v => v.key === 'DB_CONNECTION')?.value ?? '') === 'sqlite'
  return sqlite ? vars : withContainerDatabase(vars, database)
}

const sameServer = (type: DatabaseType, database: DdevDatabase | null) =>
  !!database && (type === 'postgres') === database.startsWith('postgres')

// The values that did not come from the repo's example file.
export function ownEnvVars(form: SetupForm, repo: RepoSetup): EnvVar[] {
  const example = new Map(exampleVars(repo, form.database).map(v => [v.key, v.value]))
  return parseEnvText(form.envText).filter(v => v.value && example.get(v.key) !== v.value)
}

const envText = (vars: EnvVar[], own: EnvVar[]) => envVarsToText(emptyFirst(mergeEnvVars(vars, own)))

// Another branch guesses anew; whatever the user typed stays.
export function guessedForm(form: SetupForm, next: RepoSetup, previous: RepoSetup): SetupForm {
  const before = guessed(previous)
  const after = guessed(next)
  const typedDevServer = form.devServer !== before.devServer || form.previewPort !== before.previewPort
  const database = form.database === before.database ? after.database : form.database
  const own = ownEnvVars(form, previous)
  const target = effectiveDatabase(next, database)
  const moved = target !== effectiveDatabase(previous, form.database)
  return {
    ...form,
    ...(!typedDevServer && { devServer: after.devServer, previewPort: after.previewPort }),
    ...(form.bootCommands === before.bootCommands && { bootCommands: after.bootCommands }),
    database,
    envText: envText(exampleVars(next, database), moved ? connected(own, target) : own),
  }
}

// The connection variables follow the database, or the app looks for the one before.
export function withDatabase(form: SetupForm, repo: RepoSetup, database: DdevDatabase | null): SetupForm {
  const own = withContainerDatabase(ownEnvVars(form, repo), effectiveDatabase(repo, database))
  return { ...form, database, envText: envText(exampleVars(repo, database), own) }
}

// A local .env points at a database on that machine. Here it is the container's, of the same type.
export function withPastedEnv(form: SetupForm, repo: RepoSetup, pasted: EnvVar[]): SetupForm {
  const vars = pasted.filter(v => v.value)
  const type = databaseOfVars(vars)
  const open = repo.generated && !repo.fixedDatabase && form.database === guessed(repo).database
  const next = open && type && !sameServer(type, form.database) ? withDatabase(form, repo, DEFAULT_DATABASES[type]) : form
  return { ...next, envText: envText(parseEnvText(next.envText), connected(vars, effectiveDatabase(repo, next.database))) }
}

export type SetupProject = Partial<EnvOverrides> & { envVars: EnvVar[] | null }

// What the last test ran with: the saved settings plus what the agent changed in them.
export function projectForm(project: SetupProject, repo: RepoSetup, changes: SettingChange[] = []): SetupForm {
  const settings = { ...project, ...Object.fromEntries(changes.map(c => [c.key, c.to])) as Partial<EnvOverrides> }
  const database = settings.database ?? null
  const missing = exampleVars(repo, database).filter(v => !v.value && !project.envVars?.some(own => own.key === v.key))
  return {
    envText: envVarsToText([...missing, ...project.envVars ?? []]),
    phpVersion: settings.phpVersion ?? null,
    nodeVersion: settings.nodeVersion ?? null,
    packageManager: settings.packageManager ?? null,
    database,
    bootCommands: settings.bootCommands ?? '',
    devServer: settings.devServer ?? '',
    previewPort: settings.previewPort == null ? '' : String(settings.previewPort),
  }
}

// An empty value stays out: set in the container, it would win over the one the app writes into its own .env.
export function formSettings(form: SetupForm, fromRepo: (key: keyof EnvOverrides) => boolean) {
  const settings: Partial<EnvOverrides> = {
    phpVersion: form.phpVersion,
    nodeVersion: form.nodeVersion,
    packageManager: form.packageManager,
    database: form.database,
    bootCommands: form.bootCommands,
    devServer: form.devServer.trim() || null,
    previewPort: form.devServer.trim() ? parsePort(form.previewPort) : null,
  }
  return {
    ...Object.fromEntries(Object.entries(settings).filter(([key]) => !fromRepo(key as keyof EnvOverrides))) as typeof settings,
    envVars: parseEnvText(form.envText).filter(v => v.value),
  }
}
