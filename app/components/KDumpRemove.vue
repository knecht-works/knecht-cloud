<script setup lang="ts" generic="T extends DumpProject">
import { ref } from 'vue'
import { useProjectDump, type DumpProject } from '~/composables/useProjectDump'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KIconButton from '~/components/KIconButton.vue'

const project = defineModel<T | null | undefined>('project', { required: true })
const { dumpName, remove } = useProjectDump(project)

const confirming = ref(false)
const removing = ref(false)
async function confirm() {
  removing.value = true
  await remove()
  removing.value = false
  confirming.value = false
}
</script>

<template>
  <KIconButton
    size="xs"
    icon="i-lucide-trash-2"
    label="Remove dump"
    @click="confirming = true"
  />
  <KConfirmModal
    v-model:open="confirming"
    title="Remove database dump"
    description="New environments start without its data."
    :detail="`Removes ${dumpName}. New environments no longer import a dump until you upload another one.`"
    confirm-label="Remove"
    :loading="removing"
    @confirm="confirm"
  />
</template>
