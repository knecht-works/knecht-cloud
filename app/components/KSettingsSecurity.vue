<script setup lang="ts">
import { ALERT_SEVERITIES, securityChecks, type AlertSeverity } from '#shared/utils/security'
import { useSettings, isPreset, patchSettings } from '~/composables/useSettings'
import { computed, reactive, ref, watch } from 'vue'
import { useAutosave } from '~/composables/useAutosave'
import { useProjectSecurity } from '~/composables/useProjectSecurity'
import { $fetch } from '#imports'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KPanel from '~/components/KPanel.vue'
import { UInput, USelect, USwitch } from '#components'

// With a project it edits that project's overrides, where null means the global default.
const props = defineProps<{
  editable: boolean
  project?: { id: number, framework: string | null, securityMinSeverity: AlertSeverity | null, securityNpm: boolean | null, securityNpmDir: string }
}>()

const { data: settings } = useSettings()

interface SecurityForm { minSeverity: AlertSeverity | null, npm: boolean | null, npmDir: string }
const source = computed<SecurityForm | null>(() => {
  if (props.project) return { minSeverity: props.project.securityMinSeverity, npm: props.project.securityNpm, npmDir: props.project.securityNpmDir }
  return settings.value ? { minSeverity: settings.value.securityMinSeverity, npm: settings.value.securityNpm, npmDir: '' } : null
})
const form = reactive<SecurityForm>({ minSeverity: null, npm: null, npmDir: '' })
const saved = ref<SecurityForm | null>(null)
watch(source, (s) => {
  if (!s) return
  Object.assign(form, s)
  saved.value = { ...s }
}, { immediate: true })

const MIN_LABELS: Record<AlertSeverity, string> = { critical: 'Critical only', high: 'High and above', moderate: 'Moderate and above', low: 'Every issue' }
const minItems = computed(() => [
  ...(props.project ? [{ label: `Default (${MIN_LABELS[settings.value?.securityMinSeverity ?? 'high'].toLowerCase()})`, value: 'inherit' }] : []),
  ...ALERT_SEVERITIES.map(s => ({ label: MIN_LABELS[s], value: s })),
])

const npmDefault = computed(() => props.project && settings.value
  ? securityChecks({ ...props.project, securityNpm: null }, settings.value).npm
  : false)
const npmItems = computed(() => [
  { label: `Default (${npmDefault.value ? 'on' : 'off'})`, value: 'inherit' },
  { label: 'On', value: 'on' },
  { label: 'Off', value: 'off' },
])
const npmOn = computed(() => form.npm ?? npmDefault.value)

const security = props.project ? useProjectSecurity(props.project.id).data : ref(null)
const LOCK_NAME = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|package\.json)$/
const inDir = (dir: string, name: string) => dir ? `${dir}/${name}` : name
// The lockfile the plan read, so the field shows a path instead of a placeholder.
const foundLockfile = computed(() => {
  const checks = security.value?.checks
  const lockfile = security.value?.plan?.lockfiles.find(l => l.ecosystem === 'npm')
  return lockfile && checks?.npmDir === form.npmDir ? inDir(form.npmDir, lockfile.lockfile) : null
})
const lockfilePath = ref('')
const typing = ref(false)
// Until the server checks npm in this folder and has planned again, an empty field would read as "nothing found".
const searching = computed(() => {
  const s = security.value
  return !!s && npmOn.value && !foundLockfile.value && !typing.value && (s.planning || !s.checks.npm || s.checks.npmDir !== form.npmDir)
})
watch([foundLockfile, () => form.npmDir], () => {
  if (!typing.value) lockfilePath.value = foundLockfile.value ?? (form.npmDir ? `${form.npmDir}/` : '')
}, { immediate: true })
function setLockfilePath(value: string) {
  lockfilePath.value = value
  form.npmDir = value.trim().replace(LOCK_NAME, '').replace(/^\.?\/+/, '').replace(/\/+$/, '')
}

const preset = (key: string) => !props.project && isPreset(settings.value, key)

const changed = () => !!saved.value && (
  form.minSeverity !== saved.value.minSeverity
  || form.npm !== saved.value.npm
  || form.npmDir !== saved.value.npmDir
)

const { state: saveState, error: saveError, schedule } = useAutosave(async () => {
  const prev = saved.value
  if (!prev) return
  if (props.project) {
    const body: Record<string, unknown> = {}
    if (form.minSeverity !== prev.minSeverity) body.securityMinSeverity = form.minSeverity
    if (form.npm !== prev.npm) body.securityNpm = form.npm
    if (form.npmDir !== prev.npmDir) body.securityNpmDir = form.npmDir
    if (!Object.keys(body).length) return
    await $fetch(`/api/projects/${props.project.id}`, { method: 'PATCH', body })
  }
  else {
    const body: { securityMinSeverity?: AlertSeverity, securityNpm?: boolean } = {}
    if (!preset('securityMinSeverity') && form.minSeverity !== prev.minSeverity) body.securityMinSeverity = form.minSeverity ?? 'high'
    if (!preset('securityNpm') && form.npm !== prev.npm) body.securityNpm = form.npm ?? false
    if (!Object.keys(body).length) return
    await patchSettings(settings, body)
  }
  saved.value = { ...form }
})
watch(form, () => {
  if (changed()) schedule()
})
</script>

<template>
  <KPanel
    title="Security"
    icon="i-lucide-shield"
    accent="var(--primary)"
  >
    <template #action>
      <KSaveStatus
        :state="saveState"
        :error-text="saveError"
      />
    </template>
    <KSettingRow
      label="Alert from"
      :hint="project
        ? 'Which issues count in the project list and on the project page. The Health page always lists all of them.'
        : 'Which issues count in the project list and on the project pages. The Health page always lists all of them. A project can override this in its settings.'"
      :preset="preset('securityMinSeverity')"
    >
      <USelect
        :model-value="form.minSeverity ?? 'inherit'"
        :items="minItems"
        :disabled="!editable || preset('securityMinSeverity')"
        aria-label="Alert from"
        class="w-full"
        @update:model-value="form.minSeverity = $event === 'inherit' ? null : $event as AlertSeverity"
      />
    </KSettingRow>
    <KSettingRow
      label="npm packages"
      :hint="project
        ? 'Also checks package.json and its lockfile. Default: on for Node projects, else the global setting.'
        : 'Also checks package.json and its lockfile in PHP projects, for example a headless frontend. Node projects always check them unless a project turns it off.'"
      :preset="preset('securityNpm')"
    >
      <USelect
        v-if="project"
        :model-value="form.npm === null ? 'inherit' : form.npm ? 'on' : 'off'"
        :items="npmItems"
        :disabled="!editable"
        aria-label="npm packages"
        class="w-full"
        @update:model-value="form.npm = $event === 'inherit' ? null : $event === 'on'"
      />
      <div
        v-else
        class="flex @2xl:justify-end"
      >
        <USwitch
          :model-value="form.npm ?? false"
          :disabled="!editable || preset('securityNpm')"
          aria-label="npm packages"
          @update:model-value="form.npm = $event"
        />
      </div>
    </KSettingRow>
    <KSettingRow
      v-if="project && npmOn"
      label="npm lockfile"
      hint="Path to the lockfile, e.g. frontend/package-lock.json for a frontend in its own folder."
    >
      <UInput
        :model-value="lockfilePath"
        :placeholder="searching ? 'Searching…' : 'package-lock.json'"
        :loading="searching"
        :disabled="!editable"
        aria-label="npm lockfile"
        class="w-full"
        @update:model-value="setLockfilePath(String($event))"
        @focus="typing = true"
        @blur="typing = false"
      />
    </KSettingRow>
  </KPanel>
</template>
