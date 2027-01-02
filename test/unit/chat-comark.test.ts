import { describe, expect, it, vi } from 'vitest'
import { createSSRApp, h, Suspense, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'

vi.mock('~/components/chat/Image.vue', () => ({ default: { render: () => null } }))
vi.mock('~/components/chat/Code', () => ({ default: { render: () => null } }))

vi.mock('~/components/chat/PromptText.vue', () => ({
  default: { props: ['text', 'inner'], setup: (props: { text: string, inner: boolean }) => () => h(props.inner ? 'mark' : 'mark-start', props.text) },
}))

const ChatComark = (await import('~/components/chat/Comark')).default
const ChatPromptMarkdown = (await import('~/components/chat/PromptMarkdown')).default

function render(markdown: string, component: Component = ChatComark) {
  return renderToString(createSSRApp({ render: () => h(Suspense, null, { default: () => h(component, { markdown }) }) }))
}

describe('ChatComark', () => {
  it.each([
    '<img src=x onerror="alert(1)">',
    '<a href="javascript:alert(1)">x</a>',
    '<script>alert(1)</script>',
    '[click](javascript:alert(1))',
  ])('renders %s from an agent as inert text', async (markdown) => {
    for (const component of [ChatComark, ChatPromptMarkdown]) {
      expect(await render(`@docs ${markdown}`, component)).not.toMatch(/<(img|script)\b|<[^>]*onerror=|href="javascript:/)
    }
  })

  it('still renders markdown', async () => {
    expect(await render('[ok](https://example.com) **bold**')).toContain('<a href="https://example.com">ok</a> <strong>bold</strong>')
  })
})

describe('ChatPromptMarkdown', () => {
  it('hands the text of a workflow prompt over for its names, but not the code', async () => {
    const out = await render('**Ask** @docs\n\n- then *@explore*\n- not `@docs`', ChatPromptMarkdown)
    expect(out).toContain('<strong><mark>Ask</mark></strong><mark> @docs</mark>')
    expect(out).toContain('<em><mark>@explore</mark></em>')
    expect(out).toContain('<code>@docs</code>')
  })

  it('lets a command only stand at the very start of the prompt', async () => {
    expect(await render('/review the *footer*\n\n/review', ChatPromptMarkdown))
      .toContain('<p><mark-start>/review the </mark-start><em><mark>footer</mark></em></p><p><mark>/review</mark></p>')
    expect(await render('# /review', ChatPromptMarkdown)).not.toContain('mark-start')
  })
})
