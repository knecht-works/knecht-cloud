<script setup lang="ts">
import { useSettings, patchSettings, isPreset } from '~/composables/useSettings'
import { computed, onMounted, ref, watch } from 'vue'
import { useAutosave } from '~/composables/useAutosave'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KPanel from '~/components/KPanel.vue'
import { NuxtLink, UInput, USwitch } from '#components'

defineProps<{ editable: boolean }>()

const { data: settings } = useSettings()
const autoUpdateCron = ref('')
const prereleaseUpdates = ref(false)
const browserTz = ref('')
onMounted(() => {
  browserTz.value = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
})
const displayTimezone = computed(() => settings.value?.autoUpdateTimezone || (settings.value?.autoUpdateCron ? 'server' : browserTz.value) || 'server')
watch(settings, (s) => {
  if (!s) return
  autoUpdateCron.value = s.autoUpdateCron
  prereleaseUpdates.value = s.prereleaseUpdates
}, { immediate: true })
const cronChanged = () => autoUpdateCron.value.trim() !== (settings.value?.autoUpdateCron ?? '')
const switchChanged = () => prereleaseUpdates.value !== settings.value?.prereleaseUpdates
// Separate requests: the server rejects a whole PATCH over an invalid cron, which must not take the switch with it.
const { state: saveState, error: saveError, schedule } = useAutosave(async () => {
  if (switchChanged()) await patchSettings(settings, { prereleaseUpdates: prereleaseUpdates.value })
  if (cronChanged()) {
    const trimmed = autoUpdateCron.value.trim()
    await patchSettings(settings, {
      autoUpdateCron: trimmed,
      ...(trimmed ? (browserTz.value ? { autoUpdateTimezone: browserTz.value } : {}) : { autoUpdateTimezone: '' }),
    })
  }
})
watch([autoUpdateCron, prereleaseUpdates], () => {
  if (cronChanged() || switchChanged()) schedule()
})
</script>

<template>
  <KPanel
    title="Automatic updates"
    icon="i-lucide-arrow-up-circle"
    accent="var(--primary)"
  >
    <template #action>
      <KSaveStatus
        :state="saveState"
        :error-text="saveError"
      />
    </template>
    <KSettingRow
      label="Schedule"
      :preset="isPreset(settings, 'autoUpdateCron')"
    >
      <template #hint>
        Cron in {{ displayTimezone }} time, installs only while no run is active.
        <span class="k-code">0 3 * * *</span> updates nightly at 03:00. Empty updates only via the
        <NuxtLink
          to="/system"
          class="text-default underline underline-offset-2"
        >System</NuxtLink> page.
      </template>
      <UInput
        v-model="autoUpdateCron"
        placeholder="0 3 * * *"
        :disabled="!editable || isPreset(settings, 'autoUpdateCron')"
        aria-label="Automatic update schedule"
        class="w-full"
      />
    </KSettingRow>
    <KSettingRow
      label="Release candidates"
      :preset="isPreset(settings, 'prereleaseUpdates')"
    >
      <template #hint>
        Offers release candidates on the
        <NuxtLink
          to="/system"
          class="text-default underline underline-offset-2"
        >System</NuxtLink> page. They can be unstable. The schedule always installs stable releases only.
      </template>
      <div class="flex lg:justify-end">
        <USwitch
          v-model="prereleaseUpdates"
          :disabled="!editable || isPreset(settings, 'prereleaseUpdates')"
          aria-label="Offer release candidates"
        />
      </div>
    </KSettingRow>
  </KPanel>
</template>
