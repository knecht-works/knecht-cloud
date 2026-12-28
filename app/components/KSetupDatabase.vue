<script setup lang="ts">
import type { SetupDatabase } from '#shared/utils/setup'
import KDumpFile from '~/components/KDumpFile.vue'
import KIconButton from '~/components/KIconButton.vue'

defineProps<{
  database: SetupDatabase
  saving: boolean
  replaceable?: boolean
}>()
defineEmits<{ save: [], replace: [] }>()
</script>

<template>
  <div class="flex items-center gap-2">
    <KDumpFile
      :name="database.from === 'repo' ? database.path.split('/').pop()! : 'Database of this preview'"
      :size="database.from === 'repo' ? database.size : null"
      :title="database.from === 'repo' ? database.path : undefined"
      class="min-w-0 flex-1"
    >
      <KIconButton
        v-if="replaceable"
        size="xs"
        icon="i-lucide-refresh-cw"
        label="Use another dump"
        :disabled="saving"
        @click="$emit('replace')"
      />
    </KDumpFile>
    <KIconButton
      icon="i-lucide-save"
      label="Save database"
      color="primary"
      size="md"
      variant="solid"
      :loading="saving"
      @click="$emit('save')"
    />
  </div>
</template>
