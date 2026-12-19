import type { Ref } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { useToast, $fetch } from '#imports'
import { useToastError } from '~/composables/useToastError'
import { computed } from 'vue'
import { useNow } from '~/composables/useNow'
import { useUploads } from '~/composables/useUploads'

interface DbBaseState {
  state: 'building' | 'ready' | 'failed'
  step?: 'starting' | 'importing' | 'emptying' | 'finishing' | 'copying' | 'exporting'
  percent?: number
  importingSince?: string
  emptying?: number
  replacing?: { sessionId?: number }
  error?: string
  replaceFailed?: { sessionId?: number, error: string }
}

export interface DumpProject {
  id: number
  dbDumpPath: string | null
  dbDumpSize?: number | null
  dbBase?: DbBaseState | null
}

export interface DumpProgress {
  step: string
  label: string
  percent: number
  detail: string
  short: string
}

export function useProjectDump<T extends DumpProject>(
  project: Ref<T | null | undefined>,
) {
  const toast = useToast()
  const toastError = useToastError()
  const dumpName = computed(() => project.value?.dbDumpPath?.split('/').pop() ?? null)
  const uploadKey = computed(() => `dump:${project.value?.id}`)
  const uploadUrl = (file: File) => `/api/projects/${project.value?.id}/dump?name=${encodeURIComponent(file.name)}`
  const settingsPath = computed(() => `/projects/${project.value?.id}/settings`)
  const now = useNow()
  const { find: findUpload, failure: uploadFailure } = useUploads()
  const upload = computed(() => findUpload(uploadKey.value))
  const uploadError = computed(() => uploadFailure(uploadKey.value))

  const progress = computed((): DumpProgress | null => {
    if (upload.value) {
      const { loaded, total } = upload.value
      const percent = total ? Math.floor(loaded / total * 100) : 0
      return { step: '1/3', label: 'Uploading the dump', percent, detail: `${percent}% of ${formatBytes(total)} sent to the server`, short: `${percent}%` }
    }
    const base = project.value?.dbBase
    if (base?.state !== 'building') return null
    if (base.step === 'copying') {
      return { step: '1/2', label: 'Copying the session database', percent: 0, detail: 'New environments wait for the copy', short: '' }
    }
    // Emptying tables of the dump in use starts at the import: nothing is uploaded first.
    const emptying = !!base.replacing && base.replacing.sessionId === undefined
    if (base.step === 'emptying') {
      const tables = base.emptying === 1 ? '1 table' : `${base.emptying} tables`
      return { step: '2/3', label: `Emptying ${tables}`, percent: 0, detail: 'Removing the rows of the tables you selected', short: '' }
    }
    if (base.step === 'exporting') {
      return emptying
        ? { step: '3/3', label: 'Saving the cleaned database', percent: 0, detail: 'Replacing the dump with the cleaned copy', short: '' }
        : { step: '2/2', label: 'Exporting the dump', percent: 0, detail: 'Writing the copy as the dump of this project', short: '' }
    }
    const importing = emptying ? '1/3' : '2/3'
    if (base.step === 'starting') {
      return { step: importing, label: 'Importing into the database', percent: 0, detail: 'Starting a fresh database for the import', short: '' }
    }
    if (base.step === 'finishing') {
      return { step: '3/3', label: 'Saving the database', percent: 100, detail: 'Writing everything to disk so every new environment starts from a clean copy', short: '' }
    }
    if (base.percent == null) {
      return { step: importing, label: 'Importing into the database', percent: 0, detail: 'Unpacking the dump before the import can start', short: '' }
    }
    // The whole dump is sent before the database has run its last statements.
    if (base.percent >= 100) {
      return { step: importing, label: 'Importing into the database', percent: 100, detail: 'The dump is read. The database is running its last statements.', short: '100%' }
    }
    return { step: importing, label: 'Importing into the database', percent: base.percent, detail: `Reading the dump into the database: ${base.percent}% done${timeLeft(base.percent, base.importingSince)}`, short: `${base.percent}%${timeLeft(base.percent, base.importingSince)}` }
  })

  const emptyingTables = computed(() => {
    const base = project.value?.dbBase
    return base?.state === 'building' && !!base.replacing && base.replacing.sessionId === undefined
  })
  const failure = computed(() => {
    const base = project.value?.dbBase
    if (!base || base.state === 'building') return null
    if (base.replaceFailed) return `${base.replaceFailed.sessionId === undefined ? 'Emptying the tables failed' : 'Copying the database of a session failed'}: ${base.replaceFailed.error}`
    return base.state === 'failed' ? `Import failed: ${base.error}` : null
  })

  function timeLeft(percent: number, since: string | undefined): string {
    if (!since || percent < 1) return ''
    const left = (now.value - new Date(since).getTime()) * (100 - percent) / percent / 60_000
    return left < 1 ? ' · under a minute left' : ` · about ${Math.round(left)} min left`
  }
  const uploaded = (result: unknown) => {
    project.value = result as T
  }

  async function remove() {
    if (!project.value) return
    try {
      project.value = await $fetch(`/api/projects/${project.value.id}/dump`, { method: 'DELETE' }) as T
      toast.add({ title: 'Dump removed', color: 'success' })
    }
    catch (e) {
      toastError('Failed to remove dump', e)
    }
  }

  async function rebuildBase() {
    if (!project.value) return
    try {
      project.value = await $fetch(`/api/projects/${project.value.id}/db-base`, { method: 'POST' }) as T
    }
    catch (e) {
      toastError('Failed to start the import', e)
    }
  }

  async function cancelBase() {
    if (!project.value) return
    try {
      project.value = await $fetch(`/api/projects/${project.value.id}/db-base`, { method: 'DELETE' }) as T
    }
    catch (e) {
      toastError('Failed to cancel the import', e)
    }
  }

  function cancel() {
    if (upload.value) upload.value.cancel()
    else void cancelBase()
  }

  return { dumpName, uploadKey, uploadUrl, settingsPath, upload, uploadError, progress, failure, emptyingTables, uploaded, remove, rebuildBase, cancel }
}
