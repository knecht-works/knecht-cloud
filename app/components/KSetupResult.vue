<script setup lang="ts">
import { computed } from 'vue'
import type { EnvOverrides } from '#shared/utils/env-spec'
import KInset from '~/components/KInset.vue'
import { setupChanges } from '~/utils/setup-changes'

const props = defineProps<{ tested: EnvOverrides, found: Partial<EnvOverrides> }>()

const changes = computed(() => setupChanges(props.tested, props.found))
</script>

<template>
  <section
    v-for="{ label, lines } in changes"
    :key="label"
  >
    <h3 class="mb-2 text-sm font-medium text-highlighted">
      {{ label }}
    </h3>
    <KInset
      as="ul"
      flush
      class="k-mono px-3 py-2 text-xs leading-relaxed wrap-anywhere"
    >
      <li
        v-for="(line, i) in lines"
        :key="i"
        class="flex gap-2"
        :class="line.type === 'added' ? 'text-primary' : 'text-(--status-error)'"
      >
        <span aria-hidden="true">{{ line.type === 'added' ? '+' : '-' }}</span>
        <component
          :is="line.type === 'added' ? 'ins' : 'del'"
          class="min-w-0 no-underline"
        >
          {{ line.text }}
        </component>
      </li>
    </KInset>
  </section>
</template>
