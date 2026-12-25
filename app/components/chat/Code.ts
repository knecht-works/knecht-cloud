import type { ComarkElement, ComarkNode } from '@comark/vue'
import type { PropType, VNode } from 'vue'
import { defineComponent, h, onMounted, shallowRef, watch } from 'vue'
import { ProsePre } from '#components'

type HighlightCode = typeof import('~/utils/highlight').highlightCode

const highlightCode = shallowRef<HighlightCode>()
let loading: Promise<void> | undefined

// The highlighter would otherwise start in the frame that first shows the chat and hold it back.
const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))

function load() {
  loading ??= afterPaint()
    .then(() => import('~/utils/highlight'))
    .then((module) => { highlightCode.value = module.highlightCode })
    // Offline, or a deploy replaced the file: the code stays plain and the next block tries again.
    .catch(() => { loading = undefined })
}

const languageOf = (node: ComarkElement) => String(node[1].language ?? '')

function render(node: ComarkNode): VNode | string {
  if (typeof node === 'string') return node
  const [tag, attrs, ...children] = node as ComarkElement
  return h(tag, attrs, children.map(render))
}

export default defineComponent({
  name: 'ChatCode',
  inheritAttrs: false,
  props: {
    // Comark passes the parsed node to a component that declares this prop.
    __node: { type: Array as unknown as PropType<ComarkElement>, required: true },
  },
  setup(props, { attrs, slots }) {
    const colored = shallowRef<ComarkElement>()

    onMounted(() => {
      load()
      watch([() => props.__node, highlightCode] as const, async ([node, highlight]) => {
        const result = await highlight?.(node)
        if (result) colored.value = result
      }, { immediate: true })
    })

    return () => {
      const pre = colored.value && languageOf(colored.value) === languageOf(props.__node) ? colored.value : undefined
      return h(ProsePre, pre ? { ...attrs, class: pre[1].class } : attrs, () => pre ? render(pre[2]!) : slots.default?.())
    }
  },
})
