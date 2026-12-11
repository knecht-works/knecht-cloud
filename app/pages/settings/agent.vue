<script setup lang="ts">
import KSettingsAi from '~/components/KSettingsAi.vue'
import KSettingsMcp from '~/components/KSettingsMcp.vue'
import KSettingsAgentConfig from '~/components/KSettingsAgentConfig.vue'
</script>

<template>
  <div class="flex flex-col gap-4.5">
    <KSettingsAi />

    <KSettingsMcp />

    <KSettingsAgentConfig />
  </div>
</template>
