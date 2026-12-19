import type { Ref } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { useToast, $fetch } from '#imports'
import { useToastError } from '~/composables/useToastError'
import { computed } from 'vue'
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
  const { find: findUpload, failure: uploadFailure } = useUploads()
  const upload = computed(() => findUpload(uploadKey.value))
  const uploadError = computed(() => uploadFailure(uploadKey.value))

  const progress = computed((): DumpProgress | null => {
    if (upload.value) {
      const { loaded, total } = upload.value
      const percent = total ? Math.floor(loaded / total * 100) : 0
      return { step: '1/3', label: 'Uploading the dump', percent, detail: `${percent}% of ${formatBytes(total)} sent to the server` }
    }
    const base = project.value?.dbBase
    if (base?.state !== 'building') return null
    // Emptying tables of the dump in use starts at the import: nothing is uploaded first.
    const emptying = !!base.replacing && base.replacing.sessionId === undefined
    if (base.step === 'copying') {
      return emptying
        ? { step: '1/3', label: 'Copying the database', percent: 0, detail: 'The checked tables are emptied in a copy' }
        : { step: '1/2', label: 'Copying the session database', percent: 0, detail: 'New environments wait for the copy' }
    }
    if (base.step === 'emptying') {
      const tables = base.emptying === 1 ? '1 table' : `${base.emptying} tables`
      return { step: '2/3', label: `Emptying ${tables}`, percent: 0, detail: 'Removing the rows of the tables you selected' }
    }
    if (base.step === 'exporting') {
      return emptying
        ? { step: '3/3', label: 'Saving the cleaned database', percent: 0, detail: 'Replacing the dump with the cleaned copy' }
        : { step: '2/2', label: 'Exporting the dump', percent: 0, detail: 'Writing the copy as the dump of this project' }
    }
    const importing = emptying ? '1/3' : '2/3'
    if (base.step === 'starting') {
      return { step: importing, label: 'Importing into the database', percent: 0, detail: 'Starting a fresh database for the import' }
    }
    if (base.step === 'finishing') {
      return { step: '3/3', label: 'Saving the database', percent: 100, detail: 'Writing the database to disk' }
    }
    if (base.percent == null) {
      return { step: importing, label: 'Importing into the database', percent: 0, detail: 'Unpacking the dump for the import' }
    }
    // The whole dump is sent before the database has run its last statements.
    if (base.percent >= 100) {
      return { step: importing, label: 'Importing into the database', percent: 100, detail: 'Finishing the import' }
    }
    return { step: importing, label: 'Importing into the database', percent: base.percent, detail: 'Reading the dump into the database' }
  })

  const failure = computed(() => {
    const base = project.value?.dbBase
    if (!base || base.state === 'building') return null
    if (base.replaceFailed) return `${base.replaceFailed.sessionId === undefined ? 'Emptying the tables failed' : 'Copying the database of a session failed'}: ${base.replaceFailed.error}`
    return base.state === 'failed' ? `Import failed: ${base.error}` : null
  })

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

  return { dumpName, uploadKey, uploadUrl, settingsPath, upload, uploadError, progress, failure, uploaded, remove, rebuildBase, cancel }
}
