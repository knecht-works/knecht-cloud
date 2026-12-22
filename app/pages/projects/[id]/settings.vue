<script setup lang="ts">
import { useRoute } from '#imports'
import { confirmKept } from '~/composables/useKeptFetch'
import KSettingsNav from '~/components/KSettingsNav.vue'
import { NuxtPage } from '#components'

const id = Number(useRoute().params.id)
const base = `/projects/${id}/settings`
const SECTIONS = [
  { label: 'Environment', to: base },
  { label: 'Agent', to: `${base}/agent` },
  { label: 'Integrations', to: `${base}/integrations` },
  { label: 'Advanced', to: `${base}/advanced` },
]

// The forms below copy the project once and save whole fields from that copy.
await confirmKept(`project:${id}`)
</script>

<template>
  <KSettingsNav :sections="SECTIONS">
    <NuxtPage />
  </KSettingsNav>
</template>
