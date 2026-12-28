<script setup lang="ts" generic="T extends DumpProject">
import { watch } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { useProjectDump, type DumpProject } from '~/composables/useProjectDump'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KDumpRemove from '~/components/KDumpRemove.vue'
import KIconButton from '~/components/KIconButton.vue'
import KValueField from '~/components/KValueField.vue'
import { UButton } from '#components'

const project = defineModel<T | null | undefined>('project', { required: true })
const emit = defineEmits<{ edit: [] }>()

const { dumpName, upload, uploadError, progress, uploaded, cancel } = useProjectDump(project)
// The bar replaces the upload buttons, so nothing else takes the new project from the finished upload.
watch(upload, (started) => {
  started?.promise.then(uploaded, () => {})
})
</script>

<template>
  <div>
    <KDumpProgress
      v-if="progress"
      :progress="progress"
      :uploading="!!upload"
      @cancel="cancel"
    />
    <KValueField
      v-else-if="dumpName"
      icon="i-lucide-database"
      :value="dumpName"
      :detail="project?.dbDumpSize ? formatBytes(project.dbDumpSize) : undefined"
    >
      <KIconButton
        size="xs"
        icon="i-lucide-pencil"
        label="Edit dump"
        @click="emit('edit')"
      />
      <KDumpRemove v-model:project="project" />
    </KValueField>
    <UButton
      v-else
      label="Choose dump"
      color="neutral"
      variant="subtle"
      @click="emit('edit')"
    />
    <p
      v-if="uploadError"
      class="mt-1 text-sm wrap-break-word text-(--status-error)"
    >
      {{ uploadError }}
    </p>
  </div>
</template>
