import { defineComarkComponent, type ComarkNode, type ComarkPlugin } from '@comark/vue'
import { h } from 'vue'
import ChatComark from '~/components/chat/Comark'
import ChatPromptText from '~/components/chat/PromptText.vue'

const CODE = new Set(['code', 'pre'])

function wrapText(node: ComarkNode): ComarkNode {
  if (typeof node === 'string') return /[@/]/.test(node) ? ['prompt-text', {}, node] : node
  const [tag, attrs, ...children] = node
  return tag === null || CODE.has(tag) ? node : [tag, attrs, ...children.map(wrapText)] as ComarkNode
}

const promptText: ComarkPlugin = {
  name: 'prompt-text',
  post(state) {
    state.tree.nodes = state.tree.nodes.map(wrapText)
  },
}

// The prompt of a workflow step: markdown, in which a command does not run.
export default defineComarkComponent({
  name: 'ChatPromptMarkdown',
  extends: ChatComark,
  plugins: [promptText],
  components: {
    'prompt-text': (_: unknown, { slots }: { slots: { default?: () => { children: unknown }[] } }) =>
      h(ChatPromptText, { text: String(slots.default?.()[0]?.children ?? ''), noCommands: true }),
  },
})
