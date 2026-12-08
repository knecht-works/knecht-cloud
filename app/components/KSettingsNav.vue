<script setup lang="ts">
import type { Section } from '~/utils/sections'
import { isSectionActive } from '~/utils/sections'
import { useRoute } from '#imports'
import KNavHighlight from '~/components/KNavHighlight.vue'
import { NuxtLink } from '#components'

const props = defineProps<{
  sections: Section[]
}>()

const route = useRoute()

function isActive(to: string) {
  return isSectionActive(props.sections, to, route.path)
}
</script>

<template>
  <div class="-mx-4 -mb-6 flex flex-col sm:-mx-6 lg:-mx-8 lg:-mb-7 lg:flex-row">
    <KNavHighlight
      as="nav"
      class="k-scrollbar-none mx-4 mb-4 flex flex-none gap-px overflow-x-auto rounded-lg border border-default bg-default p-1 sm:mx-6 lg:sticky lg:top-2 lg:mx-0 lg:mb-0 lg:w-64 lg:flex-col lg:self-start lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent lg:px-5 lg:pt-0 lg:pb-2"
    >
      <NuxtLink
        v-for="s in sections"
        :key="s.to"
        :to="s.to"
        data-nav-item
        :data-nav-active="isActive(s.to)"
        class="relative flex flex-auto items-center justify-center rounded-md border border-transparent px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-2 sm:text-sm lg:flex-none lg:justify-start lg:px-3 lg:py-2"
        :class="isActive(s.to) ? 'text-highlighted' : 'text-muted hover:text-default'"
      >
        <span
          v-if="isActive(s.to)"
          class="absolute inset-y-2 -left-px hidden w-0.5 rounded-sm bg-primary lg:block"
        />
        {{ s.label }}
      </NuxtLink>
    </KNavHighlight>

    <div class="min-w-0 flex-1 px-4 pb-6 sm:px-6 lg:px-8 lg:pb-7 lg:pl-1">
      <slot />
    </div>
  </div>
</template>
