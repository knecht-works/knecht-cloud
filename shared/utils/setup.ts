import type { AgentRequest } from './agent-requests'
import type { EnvOverrides } from './env-spec'
import type { PreviewAction } from './followup'
import type { EnvTransition } from './session'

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
  status: 'queued' | 'running' | 'success' | 'failed'
  action: PreviewAction | null
  boot: { status: 'running' | 'success' | 'failed' | 'cancelled', error: string | null, startedAt: Date | null, finishedAt: Date | null } | null
  // What the agent said last.
  text: string | null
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
  // opened: the agent has looked at the page in its browser. The containers answer before anything is installed in them.
  preview: { hosts: string[], online: boolean, opened: boolean, busy: EnvTransition | null }
  // What the agent has written to knecht.yaml, and empty until it has. Saved nowhere yet.
  settings: Partial<EnvOverrides>
  pullRequest: { url: string, title: string | null } | null
}

export function looksAtPage({ status, text, input }: { status: string | null, text: string, input: unknown }): boolean {
  return status === 'completed' && /browser_(?:navigate|take_screenshot)/.test(`${text} ${JSON.stringify(input)}`)
}
