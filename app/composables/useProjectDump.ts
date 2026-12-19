import type { Ref } from 'vue'
import type { DumpUpload } from '#shared/utils/dump-tables'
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
  replacing?: { sessionId?: number, current?: true }
}

export interface DumpProgress {
  step: string
  label: string
  percent: number
  detail: string
  short: string
}

export function useProjectDump<T extends { id: number, dbDumpPath: string | null, dbBase?: DbBaseState | null, dbDumpUpload?: DumpUpload | null }>(
  project: Ref<T | null | undefined>,
) {
  const toast = useToast()
  const toastError = useToastError()
  const dumpName = computed(() => project.value?.dbDumpPath?.split('/').pop() ?? null)
  const uploadKey = computed(() => `dump:${project.value?.id}`)
  const uploadUrl = (file: File) => `/api/projects/${project.value?.id}/dump?name=${encodeURIComponent(file.name)}`
  const settingsPath = computed(() => `/projects/${project.value?.id}/settings`)
  const now = useNow()
  const { find: findUpload, failure, clearFailure } = useUploads()
  const upload = computed(() => findUpload(uploadKey.value))
  const uploadError = computed(() => failure(uploadKey.value))
  const clearUploadError = () => clearFailure(uploadKey.value)

  const progress = computed((): DumpProgress | null => {
    if (upload.value) {
      const { loaded, total } = upload.value
      const percent = total ? Math.floor(loaded / total * 100) : 0
      return { step: '1/4', label: 'Uploading the dump', percent, detail: `${percent}% of ${formatBytes(total)} sent to the server`, short: `${percent}%` }
    }
    const base = project.value?.dbBase
    if (base?.state !== 'building') {
      return project.value?.dbDumpUpload?.reading
        ? { step: '2/4', label: 'Reading the dump', percent: 0, detail: 'Finding the tables and what they hold', short: '' }
        : null
    }
    const fromCurrent = !!base.replacing?.current
    const fromUpload = !!base.replacing && base.replacing.sessionId === undefined && !fromCurrent
    if (base.step === 'copying') {
      return { step: '1/2', label: 'Copying the session database', percent: 0, detail: 'New environments wait for the copy', short: '' }
    }
    if (base.step === 'emptying') {
      const tables = base.emptying === 1 ? '1 table' : `${base.emptying} tables`
      return { step: fromCurrent ? '2/3' : '4/5', label: `Emptying ${tables}`, percent: 0, detail: 'Removing the rows of the tables you selected', short: '' }
    }
    if (base.step === 'exporting') {
      return fromUpload || fromCurrent
        ? { step: fromCurrent ? '3/3' : '5/5', label: 'Saving the cleaned database', percent: 0, detail: 'Replacing the dump with the cleaned copy', short: '' }
        : { step: '2/2', label: 'Exporting the dump', percent: 0, detail: 'Writing the copy as the dump of this project', short: '' }
    }
    // An uploaded dump counts its upload and its reading; editing the current dump starts at the import.
    const [importing, saving] = fromCurrent ? ['1/3', '3/3'] : fromUpload ? [base.emptying ? '3/5' : '3/4', '4/4'] : ['1/2', '2/2']
    if (base.step === 'starting') {
      return { step: importing, label: 'Importing into the database', percent: 0, detail: 'Starting a fresh database for the import', short: '' }
    }
    if (base.step === 'finishing') {
      return { step: saving, label: 'Saving the database', percent: 100, detail: 'Writing everything to disk so every new environment starts from a clean copy', short: '' }
    }
    if (base.percent == null) {
      return { step: importing, label: 'Importing into the database', percent: 0, detail: 'Unpacking the dump before the import can start', short: '' }
    }
    return { step: importing, label: 'Importing into the database', percent: base.percent, detail: `${base.percent}% of the dump imported${timeLeft(base.percent, base.importingSince)}`, short: `${base.percent}%${timeLeft(base.percent, base.importingSince)}` }
  })
  const building = computed(() => project.value?.dbBase?.state === 'building')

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

  async function discard() {
    if (!project.value) return
    try {
      project.value = await $fetch(`/api/projects/${project.value.id}/dump/upload`, { method: 'DELETE' }) as T
    }
    catch (e) {
      toastError('Failed to discard the upload', e)
    }
  }

  function cancel() {
    if (upload.value) upload.value.cancel()
    else if (building.value) void cancelBase()
    else void discard()
  }

  return { dumpName, uploadKey, uploadUrl, settingsPath, upload, uploadError, clearUploadError, progress, building, uploaded, remove, rebuildBase, cancel, discard }
}
