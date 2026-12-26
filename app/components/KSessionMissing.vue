<script setup lang="ts">
import KEmptyState from '~/components/KEmptyState.vue'

defineProps<{ projectId: number }>()
</script>

<template>
  <KEmptyState
    icon="i-lucide-search-x"
    class="k-card"
    action-label="Open the newest session"
    :action-to="`/projects/${projectId}/sessions`"
  >
    This session is not here. It was deleted, or it belongs to another project.
  </KEmptyState>
</template>
