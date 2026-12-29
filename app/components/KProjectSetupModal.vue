<script setup lang="ts">
import { ref, watch } from 'vue'
import KSetupDialog from '~/components/KSetupDialog.vue'

const open = defineModel<boolean>('open', { required: true })

// Each opening starts over: a late answer to the one before must not land in it.
const opening = ref(0)
watch(open, isOpen => isOpen && opening.value++, { flush: 'sync' })
</script>

<template>
  <KSetupDialog
    :key="opening"
    v-model:open="open"
  />
</template>
