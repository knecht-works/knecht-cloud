<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import KCodeInput from '~/components/KCodeInput.vue'
import { UFormField } from '#components'
import { scheduleFormState, type TriggerDraft } from '#shared/utils/trigger-form'

const config = defineModel<TriggerDraft>('config', { required: true })
const valid = defineModel<boolean>('valid', { default: false })

const CRON_PRESETS = [
  { label: 'Every 15 min', cron: '*/15 * * * *' },
  { label: 'Hourly', cron: '0 * * * *' },
  { label: 'Daily · 09:00', cron: '0 9 * * *' },
  { label: 'Weekdays · 09:00', cron: '0 9 * * 1-5' },
  { label: 'Weekly · Mon 09:00', cron: '0 9 * * 1' },
]

function browserTimeZone(): string {
  return import.meta.client ? Intl.DateTimeFormat().resolvedOptions().timeZone || '' : ''
}

const initial = scheduleFormState(config.value, browserTimeZone())
const cron = ref(initial.cron)
const timezone = ref(initial.timezone)
const cronLooksValid = computed(() => cron.value.trim().split(/\s+/).length === 5)

watch([cron, timezone], () => {
  config.value = { cron: cron.value.trim(), ...(timezone.value ? { timezone: timezone.value } : {}) }
  valid.value = cronLooksValid.value
}, { immediate: true })
</script>

<template>
  <div>
    <UFormField label="Schedule">
      <KCodeInput
        v-model="cron"
        placeholder="0 9 * * *"
        class="w-full"
      />
    </UFormField>
    <div class="mt-2 flex flex-wrap gap-1.5">
      <button
        v-for="p in CRON_PRESETS"
        :key="p.cron"
        type="button"
        class="cursor-pointer rounded-md border px-2.5 py-1 text-xs tabular-nums transition-colors"
        :class="cron.trim() === p.cron
          ? 'border-transparent bg-(--primary-bg) text-primary'
          : 'border-default text-muted hover:bg-hover hover:text-default'"
        @click="cron = p.cron"
      >
        {{ p.label }}
      </button>
    </div>
    <p
      v-if="!cronLooksValid"
      class="mt-2 text-sm text-error"
    >
      A cron expression has 5 fields: minute hour day month weekday.
    </p>
    <p
      v-else
      class="mt-2 text-sm text-muted"
    >
      Runs in {{ timezone || 'server' }} time.
    </p>
  </div>
</template>
