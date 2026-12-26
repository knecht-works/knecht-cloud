import type { EnvRequest, EnvVar } from './env'
import type { DdevDatabase, EnvOverrides } from './env-spec'
import type { EnvTransition } from './run'

// What the repo's files say about its boot.
export interface SetupGuess {
  bootCommands: { value: string, sources: string[] }
  devServer: { command: string, port: number, commandSource: string, portSource: string } | null
  // Only for an environment Knecht generates: a repo's own ddev config already defines its database.
  database: { value: DdevDatabase, source: string } | null
  // For a repo with its own ddev config, the connection variables already point at its database container.
  envExample: { file: string, vars: EnvVar[] } | null
}

export const SETUP_TARGETS = ['knecht', 'repo'] as const
export type SetupTarget = (typeof SETUP_TARGETS)[number]

type StepStatus = 'running' | 'success' | 'failed' | 'cancelled'

// One attempt: Knecht boots the project, and after a failure the agent works on the cause.
export interface SetupAttempt {
  id: number
  status: 'queued' | 'running' | 'success' | 'failed'
  // Null while it waits for its turn.
  boot: { status: StepStatus, error: string | null, logStart: number | null, startedAt: Date | null, finishedAt: Date | null } | null
  // What the agent says it found and did.
  message: string | null
  error: string | null
}

export type SettingChange = { [K in keyof EnvOverrides]: { key: K, from: EnvOverrides[K], to: EnvOverrides[K] } }[keyof EnvOverrides]

export interface ProjectSetup {
  sessionId: number
  // The run whose log shows the boots.
  runId: number
  // working: a boot or the agent runs. up: the last boot reached the start page. failed: it needs the user,
  // who can answer envRequests or change the settings and boot again.
  status: 'working' | 'up' | 'failed'
  // Why there is no checkout to boot.
  error: string | null
  attempts: SetupAttempt[]
  envRequests: EnvRequest[]
  preview: { hosts: string[], online: boolean, busy: EnvTransition | null }
  // What the agent changed in the settings of this session, saved nowhere yet.
  changes: SettingChange[]
  pullRequest: { url: string, title: string | null } | null
  // The repo has its own knecht.yaml, so its values can only change there.
  configInRepo: boolean
}
