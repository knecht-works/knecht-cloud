import { defineComarkComponent, type ComarkNode, type ComarkPlugin } from '@comark/vue'
import { h } from 'vue'
import ChatComark from '~/components/chat/Comark'
import ChatPromptText from '~/components/chat/PromptText.vue'

const CODE = new Set(['code', 'pre'])

const promptText: ComarkPlugin = {
  name: 'prompt-text',
  post(state) {
    let inner = !state.markdown.startsWith('/')
    const wrap = (node: ComarkNode): ComarkNode => {
      if (typeof node === 'string') {
        const wrapped: ComarkNode = ['prompt-text', { inner }, node]
        inner = true
        return wrapped
      }
      const [tag, attrs, ...children] = node
      return tag === null || CODE.has(tag) ? node : [tag, attrs, ...children.map(wrap)] as ComarkNode
    }
    state.tree.nodes = state.tree.nodes.map(wrap)
  },
}

// The prompt of a workflow step, which is markdown.
export default defineComarkComponent({
  name: 'ChatPromptMarkdown',
  extends: ChatComark,
  plugins: [promptText],
  components: {
    'prompt-text': ({ inner }: { inner: boolean }, { slots }: { slots: { default?: () => { children: unknown }[] } }) =>
      h(ChatPromptText, { text: String(slots.default?.()[0]?.children ?? ''), inner }),
  },
})
