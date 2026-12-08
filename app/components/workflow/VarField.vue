<script setup lang="ts">
import type { PrismEditor } from 'prism-code-editor'
import { insertText } from 'prism-code-editor/utils'
import type { StepField, VarGroup } from '~/utils/workflow-steps'
import { computed, ref, watch, onUnmounted, nextTick } from 'vue'
import { varPathParts } from '~/utils/workflow-steps'
import WorkflowModelSelect from '~/components/workflow/ModelSelect.vue'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KCodeInput from '~/components/KCodeInput.vue'
import { USwitch, UFormField } from '#components'

const props = defineProps<{
  field: StepField
  groups: VarGroup[]
  disabled?: boolean
  invalid?: boolean
}>()

const model = defineModel<string | boolean>()
const emit = defineEmits<{ focus: [] }>()

const compact = computed(() => !props.field.label)

const wrap = ref<HTMLElement>()

function el(): HTMLInputElement | HTMLTextAreaElement | null {
  return wrap.value?.querySelector('input, textarea') ?? null
}

const flatVars = computed(() => props.groups.flatMap(g => g.vars.map(v => ({ ...v, color: g.color }))))
const open = ref(false)
const active = ref(0)
const token = ref<{ start: number, partial: string } | null>(null)

const matches = computed(() => {
  if (!token.value) return []
  const q = token.value.partial.toLowerCase()
  return flatVars.value.filter(v => v.path.toLowerCase().includes(q))
})

const list = ref<HTMLElement>()
const pos = ref({ top: 0, left: 0, width: 0 })

function place() {
  const rect = el()?.getBoundingClientRect()
  if (rect) pos.value = { top: rect.bottom + 4, left: rect.left, width: rect.width }
}

watch(open, (on) => {
  const opts = { capture: true, passive: true } as const
  if (on) {
    window.addEventListener('scroll', place, opts)
    window.addEventListener('resize', place)
  }
  else {
    window.removeEventListener('scroll', place, opts)
    window.removeEventListener('resize', place)
  }
})
onUnmounted(() => {
  window.removeEventListener('scroll', place, { capture: true })
  window.removeEventListener('resize', place)
})

function refreshToken() {
  const input = el()
  if (!input || typeof model.value !== 'string') return close()
  const cursor = input.selectionStart ?? model.value.length
  const m = /\{\{\s*([\w.]*)$/.exec(model.value.slice(0, cursor))
  if (!m) return close()
  token.value = { start: m.index, partial: m[1] ?? '' }
  active.value = 0
  open.value = true
  nextTick(place)
}

function close() {
  open.value = false
  token.value = null
}

function pick(path: string) {
  const input = el()
  if (!input || typeof model.value !== 'string' || !token.value) return
  const cursor = input.selectionStart ?? model.value.length
  const trailing = /^\s*\}\}/.exec(model.value.slice(cursor))?.[0].length ?? 0
  insertAt(`{{ ${path} }}`, token.value.start, cursor + trailing)
  close()
}

function scrollActiveIntoView() {
  nextTick(() => list.value?.children[active.value]?.scrollIntoView({ block: 'nearest' }))
}

function onKeydown(e: KeyboardEvent) {
  if (!open.value || !matches.value.length) return
  if (e.key === 'ArrowDown') {
    active.value = (active.value + 1) % matches.value.length
    scrollActiveIntoView()
  }
  else if (e.key === 'ArrowUp') {
    active.value = (active.value - 1 + matches.value.length) % matches.value.length
    scrollActiveIntoView()
  }
  else if (e.key === 'Enter' || e.key === 'Tab') {
    pick(matches.value[active.value]!.path)
  }
  else if (e.key === 'Escape') {
    close()
    return
  }
  else {
    return
  }
  // Capture phase: stopping here keeps the code editor's keymap from also acting on Enter/Tab.
  e.preventDefault()
  e.stopPropagation()
}

// Inserts go through the editor's insertText so its undo/redo history stays intact.
const codeEditor = ref<{ editor: PrismEditor | null } | null>(null)

function insertAt(text: string, start: number, end: number) {
  const editor = codeEditor.value?.editor
  if (editor) {
    insertText(editor, text, start, end)
    return
  }
  const input = el()
  const value = String(model.value ?? '')
  model.value = value.slice(0, start) + text + value.slice(end)
  nextTick(() => {
    input?.focus()
    const at = start + text.length
    input?.setSelectionRange(at, at)
  })
}

function insertVar(path: string) {
  if (typeof model.value === 'boolean') return
  const value = model.value ?? ''
  const cursor = el()?.selectionStart ?? value.length
  insertAt(`{{ ${path} }}`, cursor, cursor)
}

defineExpose({ insertVar, acceptsVars: () => !!props.field.vars })
</script>

<template>
  <USwitch
    v-if="field.input === 'switch'"
    v-model="model as boolean"
    :disabled="disabled"
    :label="field.label"
  />
  <WorkflowModelSelect
    v-else-if="field.input === 'model'"
    v-model="model as string"
    :field="field"
    :disabled="disabled"
  />
  <UFormField
    v-else
    :label="field.label || undefined"
    :required="field.required"
    :help="field.hint"
  >
    <div
      ref="wrap"
      class="relative"
      @focusin="emit('focus')"
    >
      <div
        v-if="field.input === 'code'"
        class="w-full overflow-hidden rounded-md ring ring-inset transition-colors focus-within:ring-2 focus-within:ring-primary"
        :class="[
          invalid ? 'ring-(--status-orange)' : disabled ? 'ring-muted' : 'ring-accented',
          disabled ? 'bg-default' : 'bg-elevated',
        ]"
      >
        <WorkflowCodeEditor
          ref="codeEditor"
          v-model="model as string"
          :lang="field.lang ?? 'bash'"
          :placeholder="field.placeholder"
          :disabled="disabled"
          :rows="field.rows"
          @keydown.capture="onKeydown"
          @input="field.vars && refreshToken()"
          @click="field.vars && refreshToken()"
          @focusout="close"
        />
      </div>
      <KCodeInput
        v-else-if="field.input === 'textarea'"
        v-model="model as string"
        :rows="field.rows ?? 3"
        :disabled="disabled"
        :placeholder="field.placeholder"
        :color="invalid ? 'warning' : undefined"
        :highlight="invalid"
        class="w-full"
        @input="field.vars && refreshToken()"
        @click="field.vars && refreshToken()"
        @keydown="onKeydown"
        @blur="close"
      />
      <KCodeInput
        v-else
        v-model="model as string"
        :disabled="disabled"
        :placeholder="field.placeholder"
        :size="compact ? 'sm' : undefined"
        :color="invalid ? 'warning' : undefined"
        :highlight="invalid"
        class="w-full"
        @input="field.vars && refreshToken()"
        @click="field.vars && refreshToken()"
        @keydown="onKeydown"
        @blur="close"
      />

      <Teleport to="body">
        <div
          v-if="open && matches.length"
          ref="list"
          class="fixed z-50 max-h-60 overflow-y-auto rounded-md border border-default bg-elevated"
          :style="{ boxShadow: 'var(--shadow-panel)', top: `${pos.top}px`, left: `${pos.left}px`, width: `${pos.width}px` }"
        >
          <button
            v-for="(v, i) in matches"
            :key="v.path"
            type="button"
            class="flex w-full items-baseline gap-2.5 px-3 py-2 text-left"
            :style="i === active ? { background: 'var(--ui-bg-accented)' } : undefined"
            @mousedown.prevent="pick(v.path)"
            @mousemove="active = i"
          >
            <span class="k-mono text-xs"><span class="text-dimmed">{{ varPathParts(v.path)[0] }}</span><span :style="{ color: v.color }">{{ varPathParts(v.path)[1] }}</span></span>
            <span class="truncate text-xs text-dimmed">{{ v.hint }}</span>
          </button>
        </div>
      </Teleport>
    </div>
  </UFormField>
</template>
