import { liveTopics } from '#shared/utils/live-topics'
import { useToast, $fetch, navigateTo, onNuxtReady } from '#imports'
import { onLiveTopics } from '~/composables/useLiveTopics'
import { onScopeDispose } from 'vue'
import { buildEmpties, type DumpProject } from '~/composables/useProjectDump'
import { emptyingFailed } from '#shared/utils/dump-tables'

interface ProjectBase extends DumpProject {
  fullName: string
  setup?: object | null
}

const building = new Map<number, { empties: boolean, builtAt: string | null }>()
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
      const build = project.dbBuild
      if (build?.state === 'running') {
        building.set(project.id, { empties: buildEmpties(project), builtAt: project.dbBase?.builtAt ?? null })
        continue
      }
      const built = building.get(project.id)
      if (!built) continue
      building.delete(project.id)
      if (inView.has(project.id)) continue
      const to = `/projects/${project.id}/settings`
      if (build?.state === 'failed' && (build.from === 'session' || emptyingFailed(build))) {
        toast.add({ title: build.from === 'session' ? 'Copying the database of a session failed' : 'Emptying the tables failed', description: `${project.fullName}: ${build.error}`, color: 'error', onClick: () => navigateTo(to) })
      }
      else if (build?.state === 'failed') {
        toast.add({
          title: 'Database import failed',
          description: `${project.fullName}: ${build.error}`,
          color: 'error',
          duration: 0,
          actions: [{ label: 'Retry', onClick: () => void $fetch(`/api/projects/${project.id}/db-base`, { method: 'POST' }).catch(() => {}) }],
        })
      }
      // A build that ends without a new base was cancelled. In a setup the import is one of its
      // steps, and the setup says when it is done.
      else if (!project.setup && project.dbBase && project.dbBase.builtAt !== built.builtAt) {
        toast.add({ title: built.empties ? 'Tables emptied' : 'Database imported', description: project.fullName, color: 'success', onClick: () => navigateTo(to) })
      }
    }
  }

  onNuxtReady(() => void check())
  onLiveTopics(() => [liveTopics.projects], check)
  onScopeDispose(() => {
    watching = false
  })
}
