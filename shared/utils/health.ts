export type LifecycleStatus = 'lts' | 'active' | 'security' | 'eol'

export interface CoreDependency {
  key: 'framework' | 'php' | 'node' | 'database'
  label: string
  version: string
  cycle: string | null
  status: LifecycleStatus | null
  // Until when the cycle gets bug fixes, then until when it gets security fixes.
  activeUntil: string | null
  supportedUntil: string | null
  latest: string | null
  newestCycle: string | null
  source: string | null
}
