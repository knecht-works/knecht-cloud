<script setup lang="ts">
import type { Section } from '~/utils/sections'
import { computed } from 'vue'
import { isSectionActive } from '~/utils/sections'
import { useRoute } from '#imports'
import { NuxtLink, UDropdownMenu, UIcon } from '#components'

const props = defineProps<{
  label: string
  to: string
  sections: Section[]
}>()

const route = useRoute()
const items = computed(() => props.sections.map(s => ({ ...s, active: isSectionActive(props.sections, s.to, route.path) })))
const section = computed(() => items.value.find(s => s.active))
</script>

<template>
  <h1 class="min-w-0 text-lg font-semibold leading-tight tracking-tight text-highlighted sm:text-xl">
    <NuxtLink
      :to="to"
      class="-mx-1.5 block truncate rounded-md px-1.5 ring-inset"
      :class="section && 'text-muted transition-colors hover:text-default'"
    >
      {{ label }}
    </NuxtLink>
  </h1>
  <template v-if="section">
    <span
      aria-hidden="true"
      class="flex-none text-lg font-light leading-tight text-muted select-none sm:text-xl"
    >/</span>
    <UDropdownMenu
      :items="items"
      :content="{ align: 'start' }"
    >
      <button
        type="button"
        class="-mx-1.5 flex flex-none items-center gap-1.5 rounded-md px-1.5 text-lg font-semibold leading-tight tracking-tight text-highlighted transition-colors hover:bg-hover ring-inset sm:text-xl"
      >
        {{ section.label }}
        <UIcon
          name="i-lucide-chevron-down"
          class="size-4 text-muted"
        />
      </button>
    </UDropdownMenu>
  </template>
</template>
