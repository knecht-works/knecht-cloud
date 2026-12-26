<script setup lang="ts">
import { computed, ref } from 'vue'
import { parseEnvText } from '#shared/utils/env'
import { fillEnvText } from '~/utils/setup-form'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import { UButton } from '#components'

const model = defineModel<string>({ required: true })

const ROWS = 3
const all = ref(false)
const vars = computed(() => parseEnvText(model.value))
const empty = computed(() => vars.value.filter(v => !v.value).length)

// A whole .env fills the variables that are here instead of listing them twice.
function paste(event: ClipboardEvent) {
  const pasted = parseEnvText(event.clipboardData?.getData('text/plain') ?? '')
  if (pasted.length < 2) return
  event.preventDefault()
  event.stopPropagation()
  model.value = fillEnvText(model.value, pasted.filter(v => v.value))
}
</script>

<template>
  <div
    class="k-code-box"
    @paste.capture="paste"
  >
    <WorkflowCodeEditor
      v-model="model"
      lang="bash"
      :rows="ROWS"
      :max-height="all ? 280 : 76"
      placeholder="DATABASE_URL=mysql://db/app"
    />
    <div
      v-if="vars.length"
      class="flex h-9 items-center gap-2 border-t border-muted ps-2.5 pe-1 text-xs tabular-nums text-muted"
    >
      <span class="flex-1">{{ empty ? `${empty} of ${vars.length} empty` : `${vars.length} set` }}</span>
      <UButton
        v-if="vars.length > ROWS"
        size="xs"
        color="neutral"
        variant="subtle"
        :label="all ? 'Show less' : `Show all ${vars.length}`"
        @click="() => { all = !all }"
      />
    </div>
  </div>
</template>
