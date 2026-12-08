<script setup lang="ts">
import { ref } from 'vue'
import KIconButton from '~/components/KIconButton.vue'
import { UInput } from '#components'

defineOptions({ inheritAttrs: false })

const model = defineModel<string>()
const visible = ref(false)
</script>

<template>
  <UInput
    v-model="model"
    :type="visible ? 'text' : 'password'"
    v-bind="$attrs"
    :ui="{ trailing: 'pe-1' }"
  >
    <template #trailing>
      <KIconButton
        :icon="visible ? 'i-lucide-eye-off' : 'i-lucide-eye'"
        :label="visible ? 'Hide password' : 'Show password'"
        :aria-pressed="visible"
        @click="visible = !visible"
      />
    </template>
  </UInput>
</template>
