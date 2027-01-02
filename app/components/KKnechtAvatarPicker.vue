<script setup lang="ts">
import { ref } from 'vue'
import { KNECHT_AVATARS } from '~/utils/knecht-avatars'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KModal from '~/components/KModal.vue'
import { UIcon } from '#components'

const avatar = defineModel<string | null>({ required: true })

const open = ref(false)

function choose(next: string | null) {
  avatar.value = next
  open.value = false
}
</script>

<template>
  <button
    type="button"
    aria-label="Change avatar"
    class="group relative flex-none cursor-pointer self-start rounded-[25%]"
    @click="open = true"
  >
    <KKnechtAvatar
      :avatar="avatar"
      class="size-24"
    />
    <span class="absolute -right-1.5 -bottom-1.5 grid size-7 place-items-center rounded-full border border-default bg-elevated text-muted transition-colors group-hover:border-accented group-hover:text-highlighted">
      <UIcon
        name="i-lucide-pencil"
        class="size-3.5"
      />
    </span>
  </button>

  <KModal
    v-model:open="open"
    title="Choose an avatar"
    description="How the Knecht looks in lists and sessions."
    size="lg"
  >
    <div class="grid grid-cols-4 gap-2 sm:grid-cols-8 sm:gap-3">
      <button
        v-for="option in KNECHT_AVATARS"
        :key="option ?? 'default'"
        type="button"
        :aria-label="option ?? 'Default'"
        :aria-pressed="avatar === option"
        class="w-full cursor-pointer rounded-[28%] border-2 border-transparent p-0.5 transition-colors hover:border-accented aria-pressed:border-primary"
        @click="choose(option)"
      >
        <KKnechtAvatar
          :avatar="option"
          class="aspect-square w-full"
        />
      </button>
    </div>
  </KModal>
</template>
