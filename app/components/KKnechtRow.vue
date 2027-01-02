<script setup lang="ts">
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KKnechtToggle from '~/components/KKnechtToggle.vue'
import KNameChips from '~/components/KNameChips.vue'
import KTableTitle from '~/components/KTableTitle.vue'
import { NuxtLink, UIcon } from '#components'

defineProps<{
  id: number
  name: string
  description: string
  avatar: string | null
  enabled: boolean
  uses: string[]
}>()
</script>

<template>
  <NuxtLink
    :to="`/knechte/${id}`"
    class="k-card k-lift @container block px-5 py-3.5"
    :style="{ opacity: enabled ? 1 : 0.6 }"
  >
    <div class="flex items-center gap-3">
      <KKnechtAvatar
        :avatar="avatar"
        class="size-9"
      />
      <KTableTitle
        :title="`@${name}`"
        :description="description"
        class="flex-[2]"
      />
      <KNameChips
        :names="uses"
        empty="No saved prompt"
        class="ml-5 hidden flex-1 @2xl:block"
      />
      <KKnechtToggle
        :id="id"
        :name="name"
        :enabled="enabled"
      />
      <UIcon
        name="i-lucide-chevron-right"
        class="size-4 flex-none text-dimmed"
      />
    </div>
  </NuxtLink>
</template>
