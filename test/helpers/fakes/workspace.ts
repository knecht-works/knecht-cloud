import { execFileSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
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

// The tar of a Mac takes ./vendor for any folder of that name, unless told that it starts there.
const hostArg = (arg: string) => process.platform === 'darwin' ? arg.replace(/^--exclude=\.\//, '--exclude=^./') : arg

const fakes = {
  ensureWorkspaceUp: (sessionId: number, log?: (text: string) => void) => effect({ op: 'up', sessionId }, () => {
    log?.('Workspace starts\n')
    workspace.running.add(sessionId)
  }),
  removeWorkspace: (sessionId: number) => effect({ op: 'remove', sessionId }, () => {
    workspace.running.delete(sessionId)
  }),
  workspaceRunning: async (sessionId: number) => workspace.running.has(sessionId),
  // Runs on the host against the checkout the container would mount. What it starts can tell by IN_CONTAINER.
  runOnCheckout: (sessionId: number, [command, ...args]: string[], { from, to }: { from?: string, to?: string } = {}) => effect({ op: 'run', sessionId, command: [command, ...args].join(' ') }, () => {
    const files = [from ? openSync(from, 'r') : 'ignore', to ? openSync(to, 'w') : 'pipe'] as const
    try {
      return execFileSync(command!, args.map(hostArg), { cwd: sessionCheckoutDir(sessionId), env: { ...process.env, IN_CONTAINER: '1' }, stdio: [...files, 'pipe'], encoding: 'utf8' }) ?? ''
    }
    finally {
      for (const file of files) if (typeof file === 'number') closeSync(file)
    }
  }),
} satisfies Omit<typeof Workspace, Pure>

export async function module(importOriginal: () => Promise<typeof Workspace>): Promise<typeof Workspace> {
  return { ...await importOriginal(), ...fakes }
}
