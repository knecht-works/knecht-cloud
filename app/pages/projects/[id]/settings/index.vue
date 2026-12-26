<script setup lang="ts">
import { DDEV_DATABASE_GROUPS, DDEV_PHP_VERSIONS, GENERATED_ENV_DEFAULTS, NODE_LTS_MAJORS, PACKAGE_MANAGERS, type EnvOverrides, type EnvSpec, type DdevDatabase, type PackageManagerName, formatDatabase, formatPackageManager, fromRepoConfig, projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { sessionWorkspacePath } from '#shared/utils/routes'
import { useToastError } from '~/composables/useToastError'
import { useRoute, $fetch } from '#imports'
import { useProject } from '~/composables/useProjects'
import { computed, ref, watch } from 'vue'
import { frameworkMeta } from '~/utils/dashboard'
import { useAutosave } from '~/composables/useAutosave'
import { ENV_VARS_UNREADABLE, envVarsToText, parseEnvText } from '#shared/utils/env'
import { useProjectDump } from '~/composables/useProjectDump'
import { emptyingFailed } from '#shared/utils/dump-tables'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KPanel from '~/components/KPanel.vue'
import KDumpFile from '~/components/KDumpFile.vue'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KDumpModal from '~/components/KDumpModal.vue'
import KUploadButton from '~/components/KUploadButton.vue'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KIconButton from '~/components/KIconButton.vue'
import KLink from '~/components/KLink.vue'
import KSegmented from '~/components/KSegmented.vue'
import { UIcon, UInput, USelectMenu, UButton } from '#components'

const toastError = useToastError()
const id = Number(useRoute().params.id)

const { data: project } = await useProject(id)

const fwLabel = computed(() => {
  const label = frameworkMeta(project.value?.framework).label
  return project.value?.frameworkVersion ? `${label} ${project.value.frameworkVersion}` : label
})

const detectedEnv = computed(() => projectDetectedEnv(project.value?.ddevEnv))
const envSource = computed(() => detectedEnv.value.source)

const phpOverride = ref<string | null>(project.value?.phpVersion ?? null)
const nodeOverride = ref<string | null>(project.value?.nodeVersion ?? null)
const packageManagerOverride = ref<PackageManagerName | null>(project.value?.packageManager ?? null)
const databaseOverride = ref<DdevDatabase | null>(project.value?.database ?? null)
const envOverrides = computed(() => ({
  phpVersion: phpOverride.value,
  nodeVersion: nodeOverride.value,
  packageManager: packageManagerOverride.value,
  database: databaseOverride.value,
}))
function overrideItems<K extends 'phpVersion' | 'nodeVersion' | 'packageManager'>(field: K, choices: readonly string[], format: (value: EnvSpec[K]) => string) {
  const detected = detectedEnv.value.fields[field]
  const label = detected
    ? `Detected: ${format(detected.value)}`
    : `Default: ${format(GENERATED_ENV_DEFAULTS[field])}`
  return [{ label, value: null as string | null }, ...choices.map(v => ({ label: v, value: v }))]
}
const phpItems = computed(() => overrideItems('phpVersion', [...DDEV_PHP_VERSIONS].reverse(), String))
const nodeItems = computed(() => overrideItems('nodeVersion', NODE_LTS_MAJORS, String))
const packageManagerItems = computed(() => overrideItems('packageManager', PACKAGE_MANAGERS, formatPackageManager))
const databaseItems = [
  [{ label: 'None', value: null as DdevDatabase | null }],
  ...DDEV_DATABASE_GROUPS.map(group => group.map(value => ({ label: formatDatabase(value), value }))),
]

const { state: envState, error: envError, schedule: scheduleEnv } = useAutosave(async () => {
  const body = envOverrides.value
  await $fetch(`/api/projects/${id}`, { method: 'PATCH', body })
  // The watcher compares against the project, so keep it at the saved value
  // or a second edit back to the original would count as unchanged.
  if (project.value) project.value = { ...project.value, ...body }
})
watch(envOverrides, (next) => {
  const saved = project.value
  if (saved && (Object.keys(next) as (keyof typeof next)[]).every(key => next[key] === (saved[key] ?? null))) return
  scheduleEnv()
})

const devServer = ref(project.value?.devServer ?? '')
const previewPort = ref(project.value?.previewPort == null ? '' : String(project.value.previewPort))
const previewPortNumber = computed(() => /^\d+$/.test(previewPort.value.trim()) ? Number(previewPort.value.trim()) : null)
const devServerBody = computed(() => {
  const command = devServer.value.trim() || null
  return { devServer: command, previewPort: command ? previewPortNumber.value : null }
})
const { state: devState, error: devError, schedule: scheduleDev, invalid: devInvalid } = useAutosave(async () => {
  const body = devServerBody.value
  await $fetch(`/api/projects/${id}`, { method: 'PATCH', body })
  if (project.value) project.value = { ...project.value, ...body }
})
watch(devServerBody, ({ devServer: command, previewPort: port }) => {
  if (command && port === null) return devInvalid('Add the port the dev server listens on')
  if (port !== null && (port < 1 || port > 65535)) return devInvalid('The port must be between 1 and 65535')
  if (port === PREVIEW_FORWARD_PORT) return devInvalid(`Port ${PREVIEW_FORWARD_PORT} is reserved for the preview`)
  if (command === (project.value?.devServer ?? null) && port === (project.value?.previewPort ?? null)) return
  scheduleDev()
})

const resolvedEnv = computed(() => resolveEnv(detectedEnv.value, {
  ...envOverrides.value,
  ...devServerBody.value,
  sharedFolders: project.value?.sharedFolders ?? [],
  bootCommands: bootCommands.value,
  urlMode: urlMode.value,
}))
const locked = (key: keyof EnvOverrides) => fromRepoConfig(resolvedEnv.value[key])
const lockedItem = (label: string) => ({ label, value: null })

const envText = ref(envVarsToText(project.value?.envVars ?? []))
const { state: envVarsState, error: envVarsError, schedule: scheduleEnvVars } = useAutosave(async () => {
  const envVars = parseEnvText(envText.value)
  await $fetch(`/api/projects/${id}`, { method: 'PATCH', body: { envVars } })
  if (project.value) project.value = { ...project.value, envVars }
})
watch(envText, () => {
  if (envText.value === envVarsToText(project.value?.envVars ?? [])) return
  scheduleEnvVars()
})

const urlMode = ref<'env' | 'rewrite'>(project.value?.urlMode ?? 'env')
const urlModeOptions = [
  {
    value: 'env' as const,
    label: 'From env',
    description: 'The site builds every URL from its env variables. Previews are fastest and most accurate.',
  },
  {
    value: 'rewrite' as const,
    label: 'In database',
    description: 'Absolute URLs live in content, config or templates (e.g. WordPress, imported dumps). Knecht rewrites every response so links keep working.',
  },
]
async function setUrlMode(mode: 'env' | 'rewrite') {
  if (urlMode.value === mode) return
  const previous = urlMode.value
  urlMode.value = mode
  try {
    await $fetch(`/api/projects/${id}`, { method: 'PATCH', body: { urlMode: mode } })
  }
  catch (e) {
    urlMode.value = previous
    toastError('Failed to save', e)
  }
}

const { dumpName, settingsPath, upload: dumpUpload, uploadError: dumpUploadError, progress: dumpProgress, failure: dumpFailure, uploaded: dumpUploaded, remove: removeDump, rebuildBase, cancel: cancelDump } = useProjectDump(project)
const startingBase = ref(false)
async function startBase() {
  startingBase.value = true
  await rebuildBase()
  startingBase.value = false
}
// The bar replaces the upload buttons, so nothing else takes the new project from the finished upload.
watch(dumpUpload, (started) => {
  started?.promise.then(dumpUploaded, () => {})
})
const dumpState = computed(() => {
  const build = project.value?.dbBuild
  const base = project.value?.dbBase
  if (build?.state === 'running') return null
  if (!dumpFailure.value) return base ? null : { text: 'Not imported yet', action: 'Import' }
  const session = build?.from === 'session' ? build.sessionId : undefined
  if (session !== undefined || emptyingFailed(build)) return { text: dumpFailure.value, failed: true, session, action: base ? undefined : 'Import' }
  return { text: dumpFailure.value, failed: true, action: 'Retry' }
})
const dumpModalOpen = ref(false)
const confirmRemoveDump = ref(false)
const removingDump = ref(false)
async function confirmDumpRemoval() {
  removingDump.value = true
  await removeDump()
  removingDump.value = false
  confirmRemoveDump.value = false
}

const sharedFolders = computed(() => resolvedEnv.value.sharedFolders.value)
const newFolder = ref('')
const savingFolders = ref(false)

async function saveFolders(folders: string[]) {
  savingFolders.value = true
  try {
    project.value = await $fetch(`/api/projects/${id}`, {
      method: 'PATCH',
      body: { sharedFolders: folders },
    }) as typeof project.value
  }
  catch (e) {
    toastError('Failed to save', e)
  }
  finally {
    savingFolders.value = false
  }
}

const removeFolderTarget = ref<string | null>(null)
const confirmingFolderRemoval = computed({
  get: () => removeFolderTarget.value !== null,
  set: (open) => { if (!open) removeFolderTarget.value = null },
})
async function removeFolder() {
  await saveFolders(sharedFolders.value.filter(f => f !== removeFolderTarget.value))
  removeFolderTarget.value = null
}

async function addFolder() {
  const path = newFolder.value.trim()
  if (!path) return
  await saveFolders([...sharedFolders.value, path])
  newFolder.value = ''
}

const seedUrl = (folder: string) => () => `/api/projects/${id}/shared?path=${encodeURIComponent(folder)}`

const bootCommands = ref(project.value?.bootCommands ?? '')
const { state: bootState, error: bootError, schedule: scheduleBoot } = useAutosave(async () => {
  await $fetch(`/api/projects/${id}`, {
    method: 'PATCH',
    body: { bootCommands: bootCommands.value },
  })
})
watch(bootCommands, () => {
  if (bootCommands.value === (project.value?.bootCommands ?? '')) return
  scheduleBoot()
})
</script>

<template>
  <div
    v-if="project"
    class="flex flex-col gap-4.5"
  >
    <KPanel
      title="Environment"
      icon="i-lucide-database"
    >
      <template #action>
        <span class="flex items-center gap-3">
          <KSaveStatus
            :state="envState"
            :error-text="envError"
          />
          <KSaveStatus
            :state="bootState"
            :error-text="bootError"
          />
          <KSaveStatus
            :state="devState"
            :error-text="devError"
          />
        </span>
      </template>
      <div>
        <KSettingRow
          v-if="envSource !== 'ddev'"
          label="Stack"
          :from-repo="locked('phpVersion') || locked('nodeVersion') || locked('packageManager') || locked('database')"
          :hint="`${fwLabel}, detected from the repository. Override a version if it is wrong.`"
        >
          <div class="grid grid-cols-2 gap-x-2 gap-y-2.5">
            <label class="flex flex-col gap-1 text-sm text-muted">
              PHP
              <USelectMenu
                :model-value="locked('phpVersion') ? lockedItem(resolvedEnv.phpVersion.value) : phpItems.find(i => i.value === phpOverride)"
                :disabled="locked('phpVersion')"
                :items="phpItems"
                :search-input="false"
                class="w-full"
                @update:model-value="(item: { value: string | null } | undefined) => phpOverride = item?.value ?? null"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Node
              <USelectMenu
                :model-value="locked('nodeVersion') ? lockedItem(resolvedEnv.nodeVersion.value) : nodeItems.find(i => i.value === nodeOverride)"
                :disabled="locked('nodeVersion')"
                :items="nodeItems"
                :search-input="false"
                class="w-full"
                @update:model-value="(item: { value: string | null } | undefined) => nodeOverride = item?.value ?? null"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Package manager
              <USelectMenu
                :model-value="locked('packageManager') ? lockedItem(formatPackageManager(resolvedEnv.packageManager.value)) : packageManagerItems.find(i => i.value === packageManagerOverride)"
                :disabled="locked('packageManager')"
                :items="packageManagerItems"
                :search-input="false"
                class="w-full"
                @update:model-value="(item: { value: string | null } | undefined) => packageManagerOverride = (item?.value ?? null) as PackageManagerName | null"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Database
              <USelectMenu
                :model-value="databaseItems.flat().find(i => i.value === (locked('database') ? resolvedEnv.database.value : databaseOverride))"
                :disabled="locked('database')"
                :items="databaseItems"
                class="w-full"
                @update:model-value="(item: { value: DdevDatabase | null } | undefined) => databaseOverride = item?.value ?? null"
              />
            </label>
          </div>
        </KSettingRow>
        <KSettingRow
          v-if="resolvedEnv.hasDb.value"
          label="Database dump"
          hint="Imported into every new environment."
        >
          <div
            v-if="dumpProgress || dumpName"
            class="w-full"
          >
            <KDumpProgress
              v-if="dumpProgress"
              :progress="dumpProgress"
              :uploading="!!dumpUpload"
              @cancel="cancelDump"
            />
            <KDumpFile
              v-else
              :name="dumpName!"
              :size="project?.dbDumpSize"
            >
              <KIconButton
                size="xs"
                icon="i-lucide-pencil"
                label="Edit dump"
                @click="dumpModalOpen = true"
              />
              <KIconButton
                size="xs"
                icon="i-lucide-trash-2"
                label="Remove dump"
                @click="confirmRemoveDump = true"
              />
            </KDumpFile>
            <p
              v-if="!dumpProgress && project?.dbDumpSession"
              class="mt-1 text-sm text-muted"
            >
              Copied from the database of
              <KLink
                v-if="!project.dbDumpSession.deleted"
                :to="sessionWorkspacePath(id, project.dbDumpSession.id)"
              >
                a session
              </KLink>
              <template v-else>
                a deleted session
              </template>
            </p>
            <div
              v-if="!dumpProgress && dumpState"
              class="mt-1 flex min-h-6 items-start gap-2"
            >
              <span
                class="min-w-0 flex-1 self-center wrap-break-word text-sm"
                :class="dumpState.failed ? '' : 'text-muted'"
                :style="dumpState.failed ? { color: 'var(--status-error)' } : undefined"
              >{{ dumpState.text }}</span>
              <KLink
                v-if="dumpState.session"
                :to="sessionWorkspacePath(id, dumpState.session)"
                class="flex-none self-center text-sm"
              >
                Open session
              </KLink>
              <UButton
                v-if="dumpState.action"
                size="xs"
                color="neutral"
                variant="subtle"
                :label="dumpState.action"
                :loading="startingBase"
                @click="startBase"
              />
            </div>
          </div>
          <div
            v-else
            class="flex @2xl:justify-end"
          >
            <UButton
              label="Upload dump"
              variant="subtle"
              color="neutral"
              size="sm"
              @click="dumpModalOpen = true"
            />
          </div>
          <p
            v-if="!dumpName && !dumpProgress && dumpState?.session"
            class="mt-1 wrap-break-word text-sm"
            :style="{ color: 'var(--status-error)' }"
          >
            {{ dumpState.text }}
            <KLink :to="sessionWorkspacePath(id, dumpState.session)">
              Open session
            </KLink>
          </p>
          <p
            v-if="dumpUploadError && !dumpModalOpen"
            class="mt-1 wrap-break-word text-sm"
            :style="{ color: 'var(--status-error)' }"
          >
            {{ dumpUploadError }}
          </p>
        </KSettingRow>
        <KSettingRow
          label="Persistent folders"
          :from-repo="locked('sharedFolders')"
          hint="Folders that keep their files across all runs and previews, like a CMS uploads folder that is not in git."
        >
          <div
            v-for="folder in sharedFolders"
            :key="folder"
            class="mb-2 flex w-full items-center gap-2"
          >
            <UIcon
              name="i-lucide-folder-sync"
              class="size-4 flex-none text-dimmed"
            />
            <span class="flex-1 truncate text-sm text-muted">{{ folder }}</span>
            <KUploadButton
              :upload-key="`shared:${id}:${folder}`"
              :url="seedUrl(folder)"
              :to="settingsPath"
              accept=".zip"
              tooltip="Fill this folder from a zip"
              :aria-label="`Fill ${folder} from a zip`"
              icon="i-lucide-upload"
              size="xs"
              color="neutral"
              variant="ghost"
            />
            <KIconButton
              v-if="!locked('sharedFolders')"
              size="xs"
              icon="i-lucide-trash-2"
              :label="`Stop persisting ${folder}`"
              @click="removeFolderTarget = folder"
            />
          </div>
          <form
            v-if="!locked('sharedFolders')"
            class="flex items-center gap-2"
            @submit.prevent="addFolder"
          >
            <UInput
              v-model="newFolder"
              placeholder="web/uploads"
              aria-label="Folder"
              class="flex-1"
            />
            <KIconButton
              type="submit"
              icon="i-lucide-plus"
              label="Add folder"
              variant="subtle"
              :loading="savingFolders"
              :disabled="!newFolder.trim()"
              size="md"
            />
          </form>
        </KSettingRow>
        <KSettingRow
          label="Boot commands"
          :from-repo="locked('bootCommands')"
          hint="Runs once per session after the environment and database are up, before workflow boot commands. One command per line."
        >
          <div class="k-code-box">
            <WorkflowCodeEditor
              :model-value="resolvedEnv.bootCommands.value"
              :disabled="locked('bootCommands')"
              lang="bash"
              :rows="3"
              placeholder="ddev composer install"
              @update:model-value="bootCommands = $event ?? ''"
            />
          </div>
        </KSettingRow>
        <KSettingRow
          label="Dev server"
          :from-repo="locked('devServer')"
        >
          <template #hint>
            Command and port, like <code class="k-code">npm run dev</code>. Previewed without a ddev config.
          </template>
          <div class="grid grid-cols-[1fr_5.5rem] items-start gap-2">
            <div class="k-code-box">
              <WorkflowCodeEditor
                :model-value="locked('devServer') ? resolvedEnv.devServer.value ?? '' : devServer"
                :disabled="locked('devServer')"
                lang="bash"
                :rows="1"
                placeholder="npm run dev"
                @update:model-value="devServer = $event ?? ''"
              />
            </div>
            <UInput
              :model-value="locked('previewPort') ? String(resolvedEnv.previewPort.value) : previewPort"
              :disabled="locked('previewPort')"
              placeholder="Port"
              aria-label="Port"
              inputmode="numeric"
              @update:model-value="previewPort = $event"
            />
          </div>
        </KSettingRow>
        <KSettingRow
          v-if="envSource === 'ddev'"
          label="Base URLs"
          :from-repo="locked('urlMode')"
          hint="Where the site's base URLs live. Applies to new runs."
        >
          <KSegmented
            :model-value="resolvedEnv.urlMode.value"
            :options="urlModeOptions"
            :inert="locked('urlMode')"
            class="h-9"
            :class="locked('urlMode') && 'opacity-60'"
            @update:model-value="setUrlMode"
          />
        </KSettingRow>
      </div>
      <p
        v-for="warning in detectedEnv.warnings"
        :key="warning"
        class="mt-3 text-sm text-(--status-orange)"
      >
        {{ warning }}
      </p>
    </KPanel>

    <KPanel
      title="Env variables"
      icon="i-lucide-key-round"
      accent="var(--text-primary)"
    >
      <template #action>
        <KSaveStatus
          :state="envVarsState"
          :error-text="envVarsError"
        />
      </template>
      <p class="mb-2.5 text-sm text-muted">
        One <code class="k-code">KEY=value</code> per line, like a .env file. Values can use
        <code class="k-code">$KNECHT_PREVIEW_URL</code> and <code class="k-code">$KNECHT_DEV_SERVER_URL</code>
        to follow the run's URLs. They are stored encrypted.
      </p>
      <KAlertBanner
        v-if="project?.envVars === null"
        icon="i-lucide-triangle-alert"
        tone="error"
        class="mb-2.5"
      >
        {{ ENV_VARS_UNREADABLE }} What you enter here replaces them.
      </KAlertBanner>
      <div class="k-code-box">
        <WorkflowCodeEditor
          v-model="envText"
          lang="bash"
          :rows="10"
          :max-height="350"
          :placeholder="'DATABASE_URL=mysql://db/app\nAPI_KEY=sk-abc123'"
        />
      </div>
    </KPanel>

    <KDumpModal
      v-model:open="dumpModalOpen"
      v-model:project="project"
    />

    <KConfirmModal
      v-model:open="confirmRemoveDump"
      title="Remove database dump"
      description="New environments start without its data."
      :detail="`Removes ${dumpName}. New environments no longer import a dump until you upload another one.`"
      confirm-label="Remove"
      :loading="removingDump"
      @confirm="confirmDumpRemoval"
    />

    <KConfirmModal
      v-model:open="confirmingFolderRemoval"
      :title="`Stop persisting ${removeFolderTarget}?`"
      description="Its files stay stored. Add the folder again to get them back."
      :detail="`From now on, every run and preview gets ${removeFolderTarget} as it is in the repository, without the shared files.`"
      confirm-label="Stop persisting"
      :loading="savingFolders"
      @confirm="removeFolder"
    />
  </div>
</template>
