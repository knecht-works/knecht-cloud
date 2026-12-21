import type * as Envs from '#server/daemon/envs'
import { envOperation } from '#server/daemon/session-env'
import { notFaked, registerFake } from './registry'

export type EnvOp
  = | 'check-out' | 'boot' | 'reboot' | 'drop' | 'rehydrate' | 'revive' | 'revive-without-preview' | 'release'
    | 'apply-definition' | 'stop' | 'archive' | 'delete' | 'teardown'

export const envs = registerFake({
  events: [] as { op: EnvOp, sessionId: number }[],
  reset() {
    this.events = []
  },
  sessions(op: EnvOp) {
    return this.events.filter(e => e.op === op).map(e => e.sessionId)
  },
})

function record(op: EnvOp) {
  return async (sessionId: number) => {
    envs.events.push({ op, sessionId })
  }
}

export const module = {
  envTransition: envOperation,
  markCheckedOut: record('check-out'),
  runningPreviewCount: () => 0,
  bootSessionEnv: record('boot'),
  bootEnv: record('boot'),
  rebootEnv: record('reboot'),
  dropPreview: record('drop'),
  rehydrateEnv: record('rehydrate'),
  reviveEnv: record('revive'),
  wakeEnv: record('revive'),
  reviveWithoutPreview: async (sessionId: number) => {
    envs.events.push({ op: 'revive-without-preview', sessionId })
    return { inWorkspace: true }
  },
  releaseWorkspace: record('release'),
  applyEnvDefinition: record('apply-definition'),
  lostPreviews: () => new Set<number>(),
  reconcileEnvStates: () => notFaked('reconcileEnvStates'),
  stopEnv: record('stop'),
  reapIdleEnvs: () => notFaked('reapIdleEnvs'),
  stopStrayStacks: () => notFaked('stopStrayStacks'),
  archiveStaleEnvs: () => notFaked('archiveStaleEnvs'),
  archiveEnv: record('archive'),
  archiveExpiresAt: () => null,
  reapExpiredArchives: () => notFaked('reapExpiredArchives'),
  deleteEnv: record('delete'),
  teardownSession: record('teardown'),
} satisfies typeof Envs
