<script setup lang="ts">
import { computed } from 'vue'
import type { ResourceUsage } from '#shared/utils/host-pressure'
import { useHostPressure } from '~/composables/useHostPressure'
import KSidebarNotice from '~/components/KSidebarNotice.vue'

defineProps<{ collapsed: boolean }>()

const { data: pressure } = useHostPressure()

function gb(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1)
}

function percent(r: ResourceUsage): string {
  return `${Math.round((r.usedBytes / r.totalBytes) * 100)}%`
}

const notices = computed(() => {
  const { memory, disk } = pressure.value ?? { memory: null, disk: null }
  const list: { key: string, icon: string, tone: 'warning' | 'error', label: string, hint: string, to: string }[] = []
  if (memory && memory.level !== 'ok') {
    const advice = memory.level === 'full'
      ? 'The server slows down, and the system may end a preview\'s containers. Lower the running previews in Settings.'
      : 'Stop previews you don\'t need, or lower the running previews in Settings.'
    list.push({ key: 'memory', icon: 'i-lucide-memory-stick', tone: memory.level === 'full' ? 'error' : 'warning', label: `Memory at ${percent(memory)}`, hint: `${gb(memory.usedBytes)} of ${gb(memory.totalBytes)} GB in use. ${advice}`, to: '/settings/advanced' })
  }
  if (disk && disk.level !== 'ok') {
    const advice = disk.level === 'full'
      ? 'Runs and previews fail once it is full. Free up space on the System page.'
      : 'Free up space on the System page.'
    list.push({ key: 'disk', icon: 'i-lucide-hard-drive', tone: disk.level === 'full' ? 'error' : 'warning', label: `Disk at ${percent(disk)}`, hint: `${gb(disk.usedBytes)} of ${gb(disk.totalBytes)} GB in use. ${advice}`, to: '/system' })
  }
  return list
})
</script>

<template>
  <KSidebarNotice
    v-for="n in notices"
    :key="n.key"
    :icon="n.icon"
    :tone="n.tone"
    :label="n.label"
    :hint="n.hint"
    :to="n.to"
    :collapsed="collapsed"
  />
</template>
