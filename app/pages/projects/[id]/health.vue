<script setup lang="ts">
import { useFetch, useRoute } from '#imports'
import KHealthCard from '~/components/KHealthCard.vue'

const id = Number(useRoute().params.id)
const { data: health } = await useFetch(`/api/projects/${id}/health`)
</script>

<template>
  <div
    v-if="health?.dependencies.length"
    class="k-card max-w-2xl divide-y divide-muted"
  >
    <KHealthCard
      v-for="d in health.dependencies"
      :key="d.key"
      :dependency="d"
    />
  </div>
</template>
