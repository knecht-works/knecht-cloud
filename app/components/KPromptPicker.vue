<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { PickerItem } from '~/utils/prompt-picker'
import ChatAgentIcon from '~/components/chat/AgentIcon.vue'

defineProps<{ items: PickerItem[] }>()
const emit = defineEmits<{ pick: [item: PickerItem] }>()
const index = defineModel<number>('index', { required: true })

const list = ref<HTMLElement>()
watch(index, i => nextTick(() => list.value?.children[i]?.scrollIntoView({ block: 'nearest' })))
</script>

<template>
  <ul
    ref="list"
    class="k-card flex max-h-60 flex-col overflow-y-auto p-1"
  >
    <li
      v-for="(item, i) in items"
      :key="`${item.badge}${item.label}`"
    >
      <button
        type="button"
        class="flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left"
        :class="i === index ? 'bg-hover' : ''"
        @mousemove="index = i"
        @mousedown.prevent="emit('pick', item)"
      >
        <ChatAgentIcon
          v-if="item.agent"
          :name="item.agent"
          class="size-6 flex-none text-dimmed"
        />
        <span class="k-mono shrink-0 text-sm text-highlighted">{{ item.label }}</span>
        <span
          v-if="item.description"
          class="min-w-0 flex-1 truncate text-sm text-muted"
        >{{ item.description }}</span>
        <span
          v-if="item.badge"
          class="shrink-0 text-xs text-muted"
        >{{ item.badge }}</span>
      </button>
    </li>
  </ul>
</template>
