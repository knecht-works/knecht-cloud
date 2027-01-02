<script setup lang="ts">
import { UInput } from '#components'

const model = defineModel<string>({ required: true })
</script>

<template>
  <UInput
    v-model="model"
    placeholder="reviewer"
    autocapitalize="off"
    spellcheck="false"
    class="w-full"
    :ui="{ base: 'ps-6.5' }"
  >
    <template #leading>
      <span class="text-sm text-muted">@</span>
    </template>
  </UInput>
</template>
