<script setup lang="ts">
import { knechtAvatarUrl } from '~/utils/knecht-avatars'

defineProps<{ avatar: string | null }>()
</script>

<template>
  <img
    :src="knechtAvatarUrl(avatar)"
    alt=""
    class="flex-none rounded-[25%] bg-white object-cover"
  >
</template>
