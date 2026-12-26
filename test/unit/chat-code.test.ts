import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VNode } from 'vue'
import { createRenderer, h, ref, Suspense } from 'vue'

const chunk = vi.hoisted(() => ({ requests: 0, offline: false }))
vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame))
vi.mock('~/components/chat/Image.vue', () => ({ default: { render: () => null } }))
vi.mock('#components', () => ({
  ProsePre: { setup: (_: unknown, { slots }: { slots: { default: () => VNode[] } }) => () => h('pre', slots.default()) },
}))
vi.mock('~/utils/highlight', async (importOriginal) => {
  const { highlightCode } = await importOriginal<typeof import('~/utils/highlight')>()
  return {
    get highlightCode() {
      chunk.requests++
      if (chunk.offline) throw new TypeError('Failed to fetch dynamically imported module')
      return highlightCode
    },
  }
})

interface El { tag: string, text: string, color?: string, class?: string, children: El[], parent: El | null }
const el = (tag: string, text = ''): El => ({ tag, text, children: [], parent: null })
const remove = (node: El) => {
  node.parent?.children.splice(node.parent.children.indexOf(node), 1)
  node.parent = null
}
const { render } = createRenderer<El, El>({
  createElement: tag => el(tag),
  createText: text => el('#text', text),
  createComment: () => el('#comment'),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.children = [{ ...el('#text', text), parent: node }] },
  insert(node, parent, anchor) {
    remove(node)
    node.parent = parent
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
  },
  remove,
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp(node, key, _, value) {
    if (key === 'style') node.color = value
    if (key === 'class') node.class = value
  },
})

const textOf = (node: El): string => node.text + node.children.map(textOf).join('')
const all = (node: El): El[] => [node, ...node.children.flatMap(all)]

const roots: El[] = []
async function mount(markdown: string) {
  const { default: ChatComark } = await import('~/components/chat/Comark')
  const source = ref(markdown)
  const root = el('root')
  roots.push(root)
  render(h({ render: () => h(Suspense, null, { default: () => h(ChatComark, { markdown: source.value }) }) }), root)
  const blocks = () => all(root).filter(node => node.tag === 'pre')
  await vi.waitFor(() => expect(blocks().length).toBeGreaterThan(0), { interval: 1 })
  return {
    source,
    colorOf: (text: string) => blocks().flatMap(all).find(node => node.tag === 'span' && node.color !== 'display: inline' && textOf(node).includes(text))?.color,
    lines: () => blocks().flatMap(all).filter(node => node.class?.startsWith('line')).map(node => node.class),
    text: () => blocks().map(textOf).join('|').trimEnd(),
    colored: () => blocks().map(block => new Set(all(block).map(node => node.color).filter(Boolean)).size > 1),
  }
}
const fence = (language: string, code: string) => `\`\`\`${language}\n${code}\n\`\`\``
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

afterEach(() => {
  for (const root of roots.splice(0)) render(null, root)
  chunk.requests = 0
  chunk.offline = false
  vi.resetModules()
})

describe('a code block in the chat', () => {
  it('is readable before the highlighter arrives and keeps its text when it is coloured', async () => {
    const code = '<?php\n\n  // note\nfunction a(int $b): int { return $b + 1; }'
    const chat = await mount(fence('php', code))
    expect(chat.colored()).toEqual([false])
    expect(chat.text()).toBe(code)
    await vi.waitFor(() => expect(chat.colored()).toEqual([true]))
    expect(chat.text()).toBe(code)
  })

  it.each([
    'bash', 'cjs', 'css', 'cts', 'diff', 'html', 'java', 'javascript', 'js', 'json', 'markdown', 'md', 'mjs', 'mts', 'php',
    'scss', 'sh', 'shell', 'shellscript', 'sql', 'ts', 'tsx', 'twig', 'typescript', 'vue', 'xml', 'yaml', 'yml', 'zsh',
  ])('colours %s', async (language) => {
    const chat = await mount(fence(language, '+<a b="c">{{ d }}</a>\n# **e**\nf: "g" // [h]\nselect 1;'))
    await vi.waitFor(() => expect(chat.colored()).toEqual([true]))
  })

  it('colours a language inside a markdown block', async () => {
    const chat = await mount('````md\n```php\n<?php echo "a";\n```\n````')
    await vi.waitFor(() => expect(chat.colored()).toEqual([true]))
    expect(chat.colorOf('echo')).not.toBe(chat.colorOf('"a"'))
  })

  it('colours the languages inside a twig block', async () => {
    const chat = await mount(fence('twig', '{% if a %}{{ b|upper }}{% endif %}\n<p class="c">words</p>\n<style>e { color: red; }</style>\n<script>const f = "g"</script>'))
    await vi.waitFor(() => expect(chat.colored()).toEqual([true]))
    const plain = chat.colorOf('words')
    for (const token of ['if', 'upper', '"c"', 'red', 'const', '"g"']) expect(chat.colorOf(token), token).not.toBe(plain)
  })

  it('marks the lines the fence names', async () => {
    const chat = await mount('```ts {1,3}\nconst a = 1\nconst b = 2\nconst c = 3\n```')
    await vi.waitFor(() => expect(chat.lines()).toEqual(['line highlight', 'line', 'line highlight']))
  })

  it.each(['nonsense', 'constructor', 'python', 'PHP', ''])('stays plain for the unknown language "%s"', async (language) => {
    const chat = await mount(fence(language, 'const a = 1'))
    await settle()
    expect(chat.colored()).toEqual([false])
    expect(chat.text()).toBe('const a = 1')
  })

  it('stays plain when the highlighter cannot be loaded, asks once, and recovers with a later block', async () => {
    chunk.offline = true
    const block = fence('css', 'a { color: red; }')
    const chat = await mount(`${block}\n\n${block}\n\n${block}`)
    await settle()
    chat.source.value += '\n\nmore text'
    await settle()
    expect(chat.colored()).toEqual([false, false, false])
    expect(chunk.requests).toBe(1)

    chunk.offline = false
    await mount(block)
    await vi.waitFor(() => expect(chat.colored()).toEqual([true, true, true]))
    expect(chunk.requests).toBe(2)
  })

  it('never falls back to plain while a reply streams into an open fence', async () => {
    const chat = await mount('```sql\nselect 1')
    await vi.waitFor(() => expect(chat.colored()).toEqual([true]))
    for (const delta of [' as a', '\nfrom t', ' where', ' b = \'c', '\'\n```']) {
      chat.source.value += delta
      const before = chat.text()
      for (let i = 0; i < 100 && chat.text() === before; i++) {
        await new Promise(resolve => setTimeout(resolve))
        expect(chat.colored()).toEqual([true])
      }
      expect(chat.text()).not.toBe(before)
    }
    expect(chat.text()).toBe('select 1 as a\nfrom t where b = \'c\'')
    expect(chunk.requests).toBe(1)
  })
})
