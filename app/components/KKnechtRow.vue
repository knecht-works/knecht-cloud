<script setup lang="ts">
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KTableTitle from '~/components/KTableTitle.vue'
import { NuxtLink, UIcon } from '#components'

defineProps<{
  id: number
  name: string
  description: string
  avatar: string | null
}>()
</script>

<template>
  <NuxtLink
    :to="`/knechte/${id}`"
    class="k-card k-lift @container block px-5 py-3.5"
  >
    <div class="flex items-center gap-3">
      <KKnechtAvatar
        :avatar="avatar"
        class="size-9"
      />
      <KTableTitle
        :title="`@${name}`"
        :description="description"
        class="flex-1"
      />
      <UIcon
        name="i-lucide-chevron-right"
        class="size-4 flex-none text-dimmed"
      />
    </div>
  </NuxtLink>
</template>
