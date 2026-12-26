<script setup lang="ts">
import { sessionWorkspacePath } from '#shared/utils/routes'
import { useFetch, useRoute, navigateTo } from '#imports'

// Old-scheme links sit in published PR bodies, so /runs/:id must keep resolving.
// A page, not routeRules: see pages/index.vue.
const id = Number(useRoute().params.id)
const { data: run } = await useFetch(`/api/runs/${id}`)
await navigateTo(
  run.value ? sessionWorkspacePath(run.value.projectId, run.value.sessionId) : '/sessions',
  { replace: true },
)
</script>

<template>
  <div />
</template>
