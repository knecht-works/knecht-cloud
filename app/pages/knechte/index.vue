<script setup lang="ts">
import { ref } from 'vue'
import { useKnechte } from '~/composables/useKnechte'
import { useKnechtUses } from '~/composables/useKnechtUses'
import KTopBar from '~/components/KTopBar.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KKnechtRow from '~/components/KKnechtRow.vue'
import KKnechtCreateModal from '~/components/KKnechtCreateModal.vue'
import { UButton } from '#components'

const { data: knechte, error, refresh } = await useKnechte()
const { data: uses } = await useKnechtUses()
const creating = ref(false)
</script>

<template>
  <div>
    <KTopBar title="Knechte">
      <template #actions>
        <UButton
          size="lg"
          label="New Knecht"
          @click="creating = true"
        />
      </template>
    </KTopBar>

    <KEmptyState
      v-if="error"
      icon="i-lucide-bot"
      class="k-card"
      action-label="Try again"
      @action="refresh()"
    >
      Could not load the Knechte.
    </KEmptyState>
    <KEmptyState
      v-else-if="!knechte.length"
      icon="i-lucide-bot"
      class="k-card"
      action-label="New Knecht"
      @action="creating = true"
    >
      No Knechte yet.
    </KEmptyState>

    <div
      v-else
      class="flex flex-col gap-3"
    >
      <KKnechtRow
        v-for="k in knechte"
        :id="k.id"
        :key="k.id"
        :name="k.name"
        :description="k.description"
        :avatar="k.avatar"
        :enabled="k.enabled"
        :uses="[...new Set((uses[k.id] ?? []).map(use => use.name))]"
      />
    </div>

    <KKnechtCreateModal v-model:open="creating" />
  </div>
</template>
