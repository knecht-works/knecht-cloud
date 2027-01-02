<script setup lang="ts">
import { EditorContent, Extension, NodeViewWrapper, VueNodeViewRenderer, nodeViewProps, useEditor } from '@tiptap/vue-3'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Placeholder, UndoRedo } from '@tiptap/extensions'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { defineComponent, h, watch } from 'vue'
import type { PromptTokenKind, PromptTokenNames } from '#shared/utils/prompt-tokens'
import { chipify, docFromText, offsetAt, posAt, PromptToken, replaceDoc, textOfFragment } from '~/utils/prompt-doc'
import ChatToken from '~/components/chat/Token.vue'

const props = defineProps<{
  names: PromptTokenNames
  placeholder: string
  label: string
  disabled?: boolean
  // Enter starts a new line instead of sending.
  multiline?: boolean
  // One line that only wraps: no key and no paste breaks it.
  singleLine?: boolean
  autofocus?: boolean
  contentClass: string
}>()

const emit = defineEmits<{
  submit: []
  cursor: [offset: number]
}>()

const model = defineModel<string>({ required: true })

const TokenView = defineComponent({
  props: nodeViewProps,
  setup(p) {
    return () => h(NodeViewWrapper, { as: 'span', class: 'select-none' }, () => h(ChatToken, {
      kind: p.node.attrs.kind as PromptTokenKind,
      name: p.node.attrs.name as string,
      selected: p.selected,
    }))
  },
})

// A name becomes a chip once something follows it, never while it is still being typed.
// Undo keeps its text: turning it straight back into a chip would make the undo a no-op.
const ChipOnType = Extension.create({
  name: 'chipOnType',
  addProseMirrorPlugins() {
    const editor = this.editor
    return [new Plugin({
      appendTransaction(transactions, _old, state) {
        if (editor.view.composing) return null
        if (!transactions.some(t => t.docChanged) || transactions.some(t => t.getMeta('history$') || t.getMeta('addToHistory') === false)) return null
        const tr = state.tr
        return chipify(tr, props.names, offsetAt(state.doc, state.selection.from)) ? tr : null
      },
    })]
  },
})

// What the editor last wrote to the model, so its own echo does not rebuild the document under the caret.
let echoed = model.value

const editor = useEditor({
  content: docFromText(model.value, props.names),
  editable: !props.disabled,
  autofocus: props.autofocus && 'end',
  extensions: [
    Document.extend({ content: props.singleLine ? 'paragraph' : 'paragraph+' }),
    Paragraph,
    Text,
    UndoRedo,
    Placeholder.configure({ placeholder: () => props.placeholder }),
    PromptToken.extend({ addNodeView: () => VueNodeViewRenderer(TokenView) }),
    ChipOnType,
  ],
  editorProps: {
    attributes: { 'class': `whitespace-pre-wrap break-words text-highlighted outline-none ${props.contentClass}`, 'role': 'textbox', 'aria-multiline': 'true', 'aria-label': props.label },
    handleKeyDown(_view, event) {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return false
      if (!props.singleLine && (event.shiftKey || props.multiline)) return editor.value!.commands.splitBlock()
      emit('submit')
      return true
    },
    // Files are the chat's to stage; text comes in plain and goes through the tokenizer like typed text.
    handlePaste(view, event) {
      if (event.clipboardData?.files.length) return true
      const pasted = event.clipboardData?.getData('text/plain')
      if (!pasted) return false
      const { from, to } = view.state.selection
      const lines = props.singleLine ? [pasted.replace(/\s*\n\s*/g, ' ')] : pasted.split(/\r?\n/)
      let tr = view.state.tr.insertText(lines[0]!, from, to)
      for (const line of lines.slice(1)) {
        tr = tr.split(tr.selection.from).insertText(line)
      }
      view.dispatch(tr.setMeta('uiEvent', 'paste'))
      return true
    },
    clipboardTextSerializer: slice => textOfFragment(slice.content),
  },
  onUpdate({ editor: e }) {
    echoed = textOfFragment(e.state.doc.content)
    model.value = echoed
  },
  onSelectionUpdate({ editor: e }) {
    emit('cursor', offsetAt(e.state.doc, e.state.selection.from))
  },
})

function setText(text: string, caret: number, skipEndingAt?: number) {
  const e = editor.value
  if (!e) return
  const tr = replaceDoc(e.state.tr, text, props.names, skipEndingAt)
  e.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(posAt(tr.doc, caret)))))
}

watch(model, (text) => {
  if (text === echoed) return
  echoed = text
  setText(text, text.length)
})

watch(() => JSON.stringify([[...props.names.commands], [...props.names.skills], [...props.names.agents], [...props.names.variables ?? []]]), () => {
  const e = editor.value
  if (!e) return
  const caret = offsetAt(e.state.doc, e.state.selection.from)
  setText(model.value, caret, caret)
})

watch(() => props.disabled, disabled => editor.value?.setEditable(!disabled))

defineExpose({
  focus: () => editor.value?.commands.focus(),
  replace(start: number, end: number, text: string) {
    const e = editor.value
    if (!e) return
    const from = posAt(e.state.doc, start)
    const tr = e.state.tr.insertText(text, from, posAt(e.state.doc, end))
    tr.setSelection(TextSelection.near(tr.doc.resolve(from + text.length)))
    chipify(tr, props.names)
    e.view.dispatch(tr)
    e.commands.focus()
  },
  caretRect() {
    const e = editor.value
    return e ? e.view.coordsAtPos(e.state.selection.from) : null
  },
})
</script>

<!-- The editor mounts on the client only: the box holds its height and placeholder until then, so nothing shifts. -->
<template>
  <div class="k-prompt-editor">
    <EditorContent :editor="editor" />
    <p
      v-if="!editor"
      class="whitespace-pre-wrap break-words"
      :class="[contentClass, model ? 'text-highlighted' : 'text-dimmed']"
    >
      {{ model || placeholder }}
    </p>
  </div>
</template>

<style scoped>
.k-prompt-editor :deep(p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
  white-space: pre-wrap;
  color: var(--ui-text-dimmed);
}
</style>
