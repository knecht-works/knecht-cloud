<script setup lang="ts">
import KPageHeader from '~/components/KPageHeader.vue'
import KSectionTitle from '~/components/KSectionTitle.vue'
import KSettingsNav from '~/components/KSettingsNav.vue'
import { NuxtPage } from '#components'

const SECTIONS = [
  { label: 'Account', icon: 'i-lucide-user-round', to: '/settings' },
  { label: 'Agent', icon: 'i-lucide-sparkles', to: '/settings/agent' },
  { label: 'Integrations', icon: 'i-lucide-plug', to: '/settings/integrations' },
  { label: 'Advanced', icon: 'i-lucide-sliders-horizontal', to: '/settings/advanced' },
]
</script>

<template>
  <div>
    <KPageHeader icon="i-lucide-settings-2">
      <KSectionTitle
        label="Settings"
        to="/settings"
        :sections="SECTIONS"
      />
    </KPageHeader>

    <KSettingsNav :sections="SECTIONS">
      <NuxtPage />
    </KSettingsNav>
  </div>
</template>
