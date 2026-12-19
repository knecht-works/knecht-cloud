import { liveTopics } from '#shared/utils/live-topics'
import { useToast, $fetch, navigateTo, onNuxtReady } from '#imports'
import { onLiveTopics } from '~/composables/useLiveTopics'
import { onScopeDispose } from 'vue'

interface ProjectBase {
  id: number
  fullName: string
  dbBase: SettledBase & { replaceFailed?: { sessionId?: number, error: string }, replacing?: { sessionId?: number, prior: SettledBase | null } } | null
}

interface SettledBase { state: 'building' | 'ready' | 'failed', error?: string, volume?: string, builtAt?: string }

const baseKey = (base: SettledBase | null | undefined) => base ? [base.state, base.volume, base.error, base.builtAt].join('|') : null

const building = new Map<number, { replacing: boolean, emptying: boolean, prior: string | null }>()
const inView = new Map<number, number>()
let watching = false

// The dialog that shows the dump says itself when the import is done.
export function showingDbImport(projectId: number): () => void {
  inView.set(projectId, (inView.get(projectId) ?? 0) + 1)
  return () => {
    const left = inView.get(projectId)! - 1
    if (left) inView.set(projectId, left)
    else inView.delete(projectId)
  }
}

// Only a build seen running in this tab reports its end, so a reload never repeats old results.
export function useDbImportToasts(): void {
  if (import.meta.server) return
  if (watching) return
  watching = true
  const toast = useToast()

  // One at a time: a slower, older answer would otherwise put a finished build back to running.
  let checking = Promise.resolve()
  const check = () => (checking = checking.then(compare))

  async function compare() {
    const projects = await $fetch<ProjectBase[]>('/api/projects').catch(() => null)
    if (!projects) return
    for (const project of projects) {
      const state = project.dbBase?.state
      if (state === 'building') {
        const replacing = project.dbBase?.replacing
        building.set(project.id, { replacing: !!replacing, emptying: !!replacing && replacing.sessionId === undefined, prior: baseKey(replacing?.prior) })
        continue
      }
      const built = building.get(project.id)
      if (!built) continue
      building.delete(project.id)
      if (inView.has(project.id)) continue
      const to = `/projects/${project.id}/settings`
      const replaceFailed = project.dbBase?.replaceFailed
      if (replaceFailed) {
        toast.add({ title: replaceFailed.sessionId === undefined ? 'Emptying the tables failed' : 'Copying the database of a session failed', description: `${project.fullName}: ${replaceFailed.error}`, color: 'error', onClick: () => navigateTo(to) })
      }
      // A replacement that ends on the base it started from was cancelled: nothing was imported.
      else if (built.replacing && built.prior !== null && baseKey(project.dbBase) === built.prior) {
        continue
      }
      else if (state === 'ready') {
        toast.add({ title: built.emptying ? 'Tables emptied' : 'Database imported', description: project.fullName, color: 'success', onClick: () => navigateTo(to) })
      }
      else if (state === 'failed') {
        toast.add({
          title: 'Database import failed',
          description: `${project.fullName}: ${project.dbBase?.error}`,
          color: 'error',
          duration: 0,
          actions: [{ label: 'Retry', onClick: () => void $fetch(`/api/projects/${project.id}/db-base`, { method: 'POST' }).catch(() => {}) }],
        })
      }
    }
  }

  onNuxtReady(() => void check())
  onLiveTopics(() => [liveTopics.projects], check)
  onScopeDispose(() => {
    watching = false
  })
}
