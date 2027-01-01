import type { AgentRequest } from './agent-requests'
import type { EnvOverrides } from './env-spec'
import type { PreviewAction } from './followup'
import type { EnvTransition } from './session'
import type { ItemStatus, RunStepStatus, TurnStatus } from './status'

// The name of the run a setup starts with, which tells its session from the others.
export const SETUP_RUN_NAME = 'Project setup'

// Kept with the project until its setup is saved or skipped.
export interface ProjectSetupState {
  // Null until the user started the preview.
  sessionId: number | null
  // Set once a fresh boot worked and the agent saw the site: the settings it worked with.
  settings?: Partial<EnvOverrides>
}

// One turn of the agent, with what Knecht did for it before.
export interface SetupTurn {
  id: number
  status: TurnStatus
  action: PreviewAction | null
  boot: { status: RunStepStatus, error: string | null, startedAt: Date | null, finishedAt: Date | null } | null
  // What the agent said last.
  text: string | null
  // The last command it started.
  doing: string | null
  error: string | null
}

export interface ProjectSetup {
  sessionId: number
  // Its log tells which command a boot is at.
  runId: number
  // working: a boot or the agent runs. waiting: the user has to answer. stopped: the agent ended without a result.
  status: 'working' | 'waiting' | 'done' | 'stopped'
  // Why there is no checkout to work in.
  error: string | null
  turns: SetupTurn[]
  requests: AgentRequest[]
  // online: there is a page to see, not only running containers.
  preview: { hosts: string[], online: boolean, busy: EnvTransition | null }
  // What the agent has written to knecht.yaml, and empty until it has. Saved nowhere yet.
  settings: Partial<EnvOverrides>
  pullRequest: { url: string, title: string | null } | null
}

const usesBrowser = (text: string, input: unknown) => /browser_/.test(`${text} ${JSON.stringify(input)}`)

// Null for what says nothing to the user, such as reading a file.
export function setupActivity({ kind, text, input }: { kind: string | null, text: string, input: unknown }): string | null {
  // A tool shows up before its command does, under the name `shell`.
  if (kind === 'execute') return (input as { command?: string } | null)?.command?.trim().split('\n')[0] ?? null
  return usesBrowser(text, input) ? 'Looking at the page' : null
}

export function looksAtPage({ status, text, input }: { status: ItemStatus | null, text: string, input: unknown }): boolean {
  return status === 'completed' && /browser_(?:navigate|take_screenshot)/.test(`${text} ${JSON.stringify(input)}`)
}
