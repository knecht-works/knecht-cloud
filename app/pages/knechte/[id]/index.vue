<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from '#imports'
import { useKnechte } from '~/composables/useKnechte'
import { useKnechtField } from '~/composables/useKnechtField'
import { useKnechtUses } from '~/composables/useKnechtUses'
import KEmptyState from '~/components/KEmptyState.vue'
import KKnechtUses from '~/components/KKnechtUses.vue'
import KMemory from '~/components/KMemory.vue'
import KPanel from '~/components/KPanel.vue'
import KPromptField from '~/components/KPromptField.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KSideColumn from '~/components/KSideColumn.vue'

const id = Number(useRoute().params.id)

const { data: knechte } = await useKnechte()
const knecht = computed(() => knechte.value.find(k => k.id === id))
const instructions = useKnechtField(knecht, 'instructions')
const { data: uses } = await useKnechtUses()
const usedIn = computed(() => uses.value[id] ?? [])
</script>

<template>
  <KSideColumn>
    <KPanel
      title="Instructions"
      icon="i-lucide-scroll-text"
      :pad="0"
    >
      <template #action>
        <KSaveStatus
          :state="instructions.state"
          :error-text="instructions.error"
        />
      </template>
      <KPromptField
        v-model="instructions.value"
        label="Instructions"
        no-commands
        placeholder="You review code changes. Read the full diff first, then …"
        content-class="min-h-80 px-4.5 py-3.5 lg:min-h-[calc(100dvh-13rem)]"
      />
    </KPanel>

    <template #side>
      <KMemory
        v-if="knecht"
        :owner="`/api/knechte/${id}`"
        :empty="`Add what @${knecht.name} should always know.`"
        :delete-description="`@${knecht.name} forgets the following note in every project.`"
      />
      <KPanel
        title="Used in"
        icon="i-lucide-zap"
        accent="var(--status-amber)"
        :pad="0"
      >
        <KEmptyState
          v-if="!usedIn.length"
          class="px-5 py-4.25"
        >
          No saved prompt calls it.
        </KEmptyState>
        <KKnechtUses
          v-else
          :uses="usedIn"
        />
      </KPanel>
    </template>
  </KSideColumn>
</template>
