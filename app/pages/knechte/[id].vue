<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from '#imports'
import { useKnechte } from '~/composables/useKnechte'
import KEmptyState from '~/components/KEmptyState.vue'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KKnechtCreateModal from '~/components/KKnechtCreateModal.vue'
import KKnechtToggle from '~/components/KKnechtToggle.vue'
import KPageHeader from '~/components/KPageHeader.vue'
import KSectionTitle from '~/components/KSectionTitle.vue'
import { NuxtPage, UButton } from '#components'

const id = Number(useRoute().params.id)

const { data: knechte, error, refresh } = await useKnechte()
const knecht = computed(() => knechte.value.find(k => k.id === id))

const creating = ref(false)

const SECTIONS = [
  { label: 'Settings', icon: 'i-lucide-settings', to: `/knechte/${id}/settings` },
]
</script>

<template>
  <KEmptyState
    v-if="error"
    icon="i-lucide-bot"
    class="k-card"
    action-label="Try again"
    @action="refresh()"
  >
    Could not load this Knecht.
  </KEmptyState>
  <KEmptyState
    v-else-if="!knecht"
    icon="i-lucide-bot"
    class="k-card"
    action-label="All Knechte"
    action-to="/knechte"
  >
    This Knecht does not exist.
  </KEmptyState>
  <div v-else>
    <KPageHeader icon="i-lucide-bot">
      <template #icon>
        <KKnechtAvatar
          :avatar="knecht.avatar"
          class="size-12"
          :class="{ 'opacity-60': !knecht.enabled }"
        />
      </template>

      <KSectionTitle
        :label="`@${knecht.name}`"
        :to="`/knechte/${id}`"
        :sections="SECTIONS"
      />

      <template #sub>
        <span class="truncate">{{ knecht.description }}</span>
      </template>

      <template #actions>
        <div class="mr-1.5 flex items-center gap-2.5 text-sm text-muted">
          <span
            class="w-6 sm:text-right"
            aria-hidden="true"
          >{{ knecht.enabled ? 'On' : 'Off' }}</span>
          <KKnechtToggle
            :id="knecht.id"
            :name="knecht.name"
            :enabled="knecht.enabled"
          />
        </div>
        <UButton
          size="lg"
          label="New Knecht"
          class="max-sm:flex-1 max-sm:justify-center"
          @click="creating = true"
        />
      </template>
    </KPageHeader>

    <NuxtPage />

    <KKnechtCreateModal v-model:open="creating" />
  </div>
</template>
