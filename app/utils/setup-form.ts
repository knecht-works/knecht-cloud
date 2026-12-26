import { emptyFirst, envVarsToText, mergeEnvVars, parseEnvText, type EnvVar } from '#shared/utils/env'
import type { EnvOverrides, StackOverrides } from '#shared/utils/env-spec'
import type { SettingChange, SetupGuess } from '#shared/utils/setup'
import { parsePort } from '~/utils/dev-server'

export interface SetupForm extends StackOverrides {
  envText: string
  bootCommands: string
  devServer: string
  previewPort: string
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

const guessed = (guess: SetupGuess | null) => ({
  bootCommands: guess?.bootCommands.value ?? '',
  devServer: guess?.devServer?.command ?? '',
  previewPort: guess?.devServer ? String(guess.devServer.port) : '',
})

// The values that did not come from the repo's example file.
export function ownEnvVars(vars: EnvVar[], guess: SetupGuess | null): EnvVar[] {
  const example = new Map(guess?.envExample?.vars.map(v => [v.key, v.value]))
  return vars.filter(v => v.value && example.get(v.key) !== v.value)
}

export function fillEnvText(text: string, vars: EnvVar[]): string {
  return envVarsToText(emptyFirst(mergeEnvVars(parseEnvText(text), vars)))
}

// Another branch guesses anew; whatever the user typed stays.
export function guessedForm(form: SetupForm, next: SetupGuess | null, previous: SetupGuess | null): SetupForm {
  const before = guessed(previous)
  const after = guessed(next)
  const typedDevServer = form.devServer !== before.devServer || form.previewPort !== before.previewPort
  return {
    ...form,
    ...(!typedDevServer && { devServer: after.devServer, previewPort: after.previewPort }),
    ...(form.bootCommands === before.bootCommands && { bootCommands: after.bootCommands }),
    envText: fillEnvText(envVarsToText(next?.envExample?.vars ?? []), ownEnvVars(parseEnvText(form.envText), previous)),
  }
}

export type SetupProject = Partial<EnvOverrides> & { envVars: EnvVar[] | null }

// What the last test ran with: the saved settings plus what the agent changed in them.
export function projectForm(project: SetupProject, guess: SetupGuess | null, changes: SettingChange[] = []): SetupForm {
  const settings = { ...project, ...Object.fromEntries(changes.map(c => [c.key, c.to])) as Partial<EnvOverrides> }
  const missing = (guess?.envExample?.vars ?? []).filter(v => !v.value && !project.envVars?.some(own => own.key === v.key))
  return {
    envText: envVarsToText([...missing, ...project.envVars ?? []]),
    phpVersion: settings.phpVersion ?? null,
    nodeVersion: settings.nodeVersion ?? null,
    packageManager: settings.packageManager ?? null,
    database: settings.database ?? null,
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
