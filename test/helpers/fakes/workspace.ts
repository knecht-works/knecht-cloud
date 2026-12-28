import { execFileSync } from 'node:child_process'
import type * as Workspace from '#server/daemon/workspace'
import { sessionCheckoutDir } from '#server/utils/storage'
import { registerFake } from './registry'

type Pure = 'WORKSPACE_LABEL' | 'workspaceContainerName' | 'readWebEnvironment'

export type WorkspaceEvent
  = | { op: 'up' | 'remove', sessionId: number }
    | { op: 'run', sessionId: number, command: string }

export const workspace = registerFake({
  running: new Set<number>(),
  events: [] as WorkspaceEvent[],
  around: null as null | (<T>(event: WorkspaceEvent, apply: () => T) => Promise<T>),

  reset() {
    this.running.clear()
    this.events = []
    this.around = null
  },
  ops(sessionId?: number) {
    return this.events.filter(e => sessionId === undefined || e.sessionId === sessionId).map(e => e.op)
  },
})

async function effect<T>(event: WorkspaceEvent, apply: () => T): Promise<T> {
  workspace.events.push(event)
  return workspace.around ? workspace.around(event, apply) : apply()
}

const fakes = {
  ensureWorkspaceUp: (sessionId: number, log?: (text: string) => void) => effect({ op: 'up', sessionId }, () => {
    log?.('Workspace starts\n')
    workspace.running.add(sessionId)
  }),
  removeWorkspace: (sessionId: number) => effect({ op: 'remove', sessionId }, () => {
    workspace.running.delete(sessionId)
  }),
  workspaceRunning: async (sessionId: number) => workspace.running.has(sessionId),
  // Runs on the host against the checkout the container would mount.
  runOnCheckout: (sessionId: number, command: string[], input?: string) => effect({ op: 'run', sessionId, command: command.join(' ') }, () => {
    return execFileSync(command[0]!, command.slice(1), { cwd: sessionCheckoutDir(sessionId), input, encoding: 'utf8' })
  }),
} satisfies Omit<typeof Workspace, Pure>

export async function module(importOriginal: () => Promise<typeof Workspace>): Promise<typeof Workspace> {
  return { ...await importOriginal(), ...fakes }
}
