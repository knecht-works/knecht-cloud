import type { EnvRequest, EnvVar } from './env'
import type { DdevDatabase, EnvOverrides, RepoConfig } from './env-spec'
import type { EnvTransition } from './session'

// What the repo's files say about its boot.
export interface SetupGuess {
  bootCommands: { value: string, sources: string[] }
  devServer: { command: string, port: number, commandSource: string, portSource: string } | null
  // Only for an environment Knecht generates: a repo's own ddev config already defines its database.
  database: { value: DdevDatabase, source: string } | null
  // For a repo with its own ddev config, the connection variables already point at its database container.
  envExample: { file: string, vars: EnvVar[] } | null
}

type StepStatus = 'running' | 'success' | 'failed' | 'cancelled'

// One attempt: Knecht boots the project, and after a failure the agent works on the cause.
export interface SetupAttempt {
  id: number
  status: 'queued' | 'running' | 'success' | 'failed'
  // Null while it waits for its turn.
  boot: { status: StepStatus, error: string | null, logStart: number | null, startedAt: Date | null, finishedAt: Date | null } | null
  // It has no boot of its own: the agent goes on with what the user answered.
  answered: boolean
  // What the agent says it found and did.
  message: string | null
  error: string | null
}

// What the agent asked the user while it sets up the project.
export interface SetupQuestion {
  id: number
  text: string
  // Answers the user can pick. They can always write their own.
  options: string[]
  // A database dump answers it as well.
  dump: boolean
  // A database the agent proposes for the project. Only the user's click saves it.
  database: SetupDatabase | null
}

export type SetupDatabase = { from: 'repo', path: string, size: number } | { from: 'session' }

// `askedIn` is the follow-up the agent asked in. With `databaseSaved`, the user took the proposed database.
export type StoredSetupQuestion = SetupQuestion & { answer?: string, databaseSaved?: boolean, askedIn?: number | null }

// Kept with the project until its setup is saved.
export interface ProjectSetupState {
  // Null until the first test boot started.
  sessionId: number | null
  // The settings the agent wrote in that session.
  found?: RepoConfig
  // The ones the last boot that worked ran with. Only these are saved.
  tested?: RepoConfig
  // Answered ones stay, so every later turn of the agent knows what the user decided.
  questions?: StoredSetupQuestion[]
}

export type SettingChange = { [K in keyof EnvOverrides]: { key: K, from: EnvOverrides[K], to: EnvOverrides[K] } }[keyof EnvOverrides]

export interface ProjectSetup {
  sessionId: number
  // The run whose log shows the boots.
  runId: number
  // working: a boot or the agent runs. up: the last boot reached the start page. failed: it needs the user,
  // who can answer envRequests and questions or change the settings and boot again.
  status: 'working' | 'up' | 'failed'
  // Why there is no checkout to boot.
  error: string | null
  attempts: SetupAttempt[]
  envRequests: EnvRequest[]
  questions: SetupQuestion[]
  preview: { hosts: string[], online: boolean, busy: EnvTransition | null }
  // What the agent changed in the settings of this session, saved nowhere yet.
  changes: SettingChange[]
  pullRequest: { url: string, title: string | null } | null
}
