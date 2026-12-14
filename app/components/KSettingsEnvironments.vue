<script setup lang="ts">
import { SETTINGS_LIMITS } from '#shared/utils/settings-limits'
import type { DashboardSettings } from '~/composables/useSettings'
import { useSettings, patchSettings, isPreset } from '~/composables/useSettings'
import { reactive, ref, watch } from 'vue'
import { useAutosave } from '~/composables/useAutosave'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KUnitInput from '~/components/KUnitInput.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KPanel from '~/components/KPanel.vue'

defineProps<{ editable: boolean }>()

const { data: settings } = useSettings()

type EnvKey = 'idleStopMinutes' | 'previewRetentionDays' | 'archiveRetentionDays' | 'maxConcurrentRuns' | 'maxRunningPreviews'
type AutoKey = keyof DashboardSettings['capacityAuto']
const form = reactive<Record<EnvKey, number | undefined>>({ idleStopMinutes: 30, previewRetentionDays: 7, archiveRetentionDays: 30, maxConcurrentRuns: undefined, maxRunningPreviews: undefined })
const original = ref('')
function load() {
  if (!settings.value) return
  const { idleStopMinutes, previewRetentionDays, archiveRetentionDays, maxConcurrentRuns, maxRunningPreviews } = settings.value
  Object.assign(form, { idleStopMinutes, previewRetentionDays, archiveRetentionDays, maxConcurrentRuns: maxConcurrentRuns ?? undefined, maxRunningPreviews: maxRunningPreviews ?? undefined })
  original.value = JSON.stringify({ ...form })
}
watch(settings, load, { immediate: true })

const ENV_FIELDS: { key: EnvKey, label: string, unit: string, hint: string, auto?: AutoKey }[] = [
  { key: 'idleStopMinutes', label: 'Live → stopped', unit: 'min', hint: 'An unused live session still holds a container and server memory. After this long it\'s stopped. Opening it again takes seconds, nothing is lost.' },
  { key: 'previewRetentionDays', label: 'Stopped → archived', unit: 'days', hint: 'Checkout and containers are deleted, a small snapshot of the code changes (and a preview\'s database) is kept. Restoring a preview takes a few minutes. 0 never archives.' },
  { key: 'archiveRetentionDays', label: 'Archived → deleted', unit: 'days', hint: 'The archive is deleted for good. Only running the workflow again brings the run back. 0 never deletes.' },
  { key: 'maxConcurrentRuns', label: 'Parallel runs', unit: 'runs', auto: 'maxConcurrentRuns', hint: 'How many workflow runs execute at once. Further runs wait in the queue. Each run reserves memory, so fewer runs leave room for more previews. Leave empty to let Knecht derive it from the server\'s memory.' },
  { key: 'maxRunningPreviews', label: 'Running previews', unit: 'previews', auto: 'maxRunningPreviews', hint: 'How many previews stay live at once. At the limit, starting another stops the one unused the longest. It wakes on its next visit, nothing is lost. Leave empty to use the memory the runs leave free.' },
]

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === ''
}

// An emptied number input is '' until retyped, so "whole number" catches it.
const errors = reactive<Record<EnvKey, string>>({ idleStopMinutes: '', previewRetentionDays: '', archiveRetentionDays: '', maxConcurrentRuns: '', maxRunningPreviews: '' })
function validate(): boolean {
  let ok = true
  for (const f of ENV_FIELDS) {
    const v = form[f.key]
    const { min, max } = SETTINGS_LIMITS[f.key]
    let msg = ''
    if (f.auto && isEmpty(v)) msg = ''
    else if (typeof v !== 'number' || !Number.isInteger(v)) msg = 'Enter a whole number.'
    else if (v < min) msg = `Must be at least ${min}.`
    else if (v > max) msg = `Must be at most ${max}.`
    errors[f.key] = msg
    if (msg) ok = false
  }
  return ok
}

const { state: saveState, error: saveError, schedule, invalid } = useAutosave(async () => {
  const body = Object.fromEntries(ENV_FIELDS.map(f => [f.key, f.auto && isEmpty(form[f.key]) ? null : form[f.key]]))
  await patchSettings(settings, body)
  original.value = JSON.stringify({ ...form })
})
watch(form, () => {
  if (JSON.stringify({ ...form }) === original.value) return
  if (!validate()) return invalid('Not saved, check the values')
  schedule()
})
</script>

<template>
  <KPanel
    title="Environments"
    icon="i-lucide-box"
    accent="var(--primary)"
  >
    <template #action>
      <KSaveStatus
        :state="saveState"
        :error-text="saveError"
      />
    </template>
    <p class="mb-2.5 max-w-3xl text-xs leading-relaxed text-muted">
      To free up the server, every session steps down a ladder when nobody uses it:
      <span class="k-code">live → stopped → archived → deleted</span>.
    </p>
    <KSettingRow
      v-for="f in ENV_FIELDS"
      :key="f.key"
      :label="f.label"
      :hint="f.hint"
      :preset="isPreset(settings, f.key)"
    >
      <KUnitInput
        v-model="form[f.key]"
        :unit="f.unit"
        :min="SETTINGS_LIMITS[f.key].min"
        :max="SETTINGS_LIMITS[f.key].max"
        :placeholder="f.auto && settings ? `Auto (${settings.capacityAuto[f.auto]})` : undefined"
        :disabled="!editable || isPreset(settings, f.key)"
        :color="errors[f.key] ? 'error' : undefined"
        :highlight="!!errors[f.key]"
        class="w-full"
      />
      <p
        v-if="errors[f.key]"
        class="mt-2 text-xs leading-normal text-error"
      >
        {{ errors[f.key] }}
      </p>
    </KSettingRow>
  </KPanel>
</template>
