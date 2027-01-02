import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Node as PMNode } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'
import { splitPromptTokens } from '#shared/utils/prompt-tokens'
import { EditorState } from '@tiptap/pm/state'
import { chipify, docFromText, PromptToken, textOfFragment, offsetAt, posAt } from '~/utils/prompt-doc'

const names = { commands: ['review', 'clear'], skills: ['changelog', 'codename'], agents: ['docs'] }
const kinds = (text: string, skipEndingAt?: number) => splitPromptTokens(text, names, { skipEndingAt })
  .map(s => s.kind === 'text' ? s.text : `[${s.kind}:${s.name}]`)

describe('splitPromptTokens', () => {
  it('reads a command only at the very start, skills and agents anywhere', () => {
    expect(kinds('/review the footer with /changelog and @docs')).toEqual(['[command:review]', ' the footer with ', '[skill:changelog]', ' and ', '[agent:docs]'])
    expect(kinds('please /review')).toEqual(['please /review'])
    expect(kinds('/changelog first')).toEqual(['[skill:changelog]', ' first'])
  })

  it('leaves unknown names, paths, glued slashes and code as text', () => {
    expect(kinds('/var/www and/changelog @docs/api /unknown')).toEqual(['/var/www and/changelog @docs/api /unknown'])
    expect(kinds('run `/changelog` or\n```\n@docs\n```')).toEqual(['run `/changelog` or\n```\n@docs\n```'])
  })

  it('ends a token at punctuation and round-trips the text', () => {
    const text = 'use /codename. Ask @docs, then /changelog!'
    expect(kinds(text)).toEqual(['use ', '[skill:codename]', '. Ask ', '[agent:docs]', ', then ', '[skill:changelog]', '!'])
    expect(splitPromptTokens(text, names).map(s => s.text).join('')).toBe(text)
  })

  it('reads the variables that exist, in code too, and keeps how they were written', () => {
    const text = '/review {{run.id}} and {{ run.idd }}, run `{{ run.id }}` @docs'
    const segments = splitPromptTokens(text, { ...names, variables: ['run.id'] })
    expect(segments.flatMap(s => s.kind === 'text' ? [] : [`${s.kind}:${s.text}`])).toEqual(['command:/review', 'variable:{{run.id}}', 'variable:{{ run.id }}', 'agent:@docs'])
    expect(segments.map(s => s.text).join('')).toBe(text)
  })

  it('leaves the token that ends at the caret alone while it is being typed', () => {
    expect(kinds('try /changelog', 14)).toEqual(['try /changelog'])
    expect(kinds('/review', 7)).toEqual(['/review'])
    expect(kinds('try /changelog ', 15)).toEqual(['try ', '[skill:changelog]', ' '])
  })
})

describe('prompt document', () => {
  const schema = getSchema([Document.extend({ content: 'paragraph+' }), Paragraph, Text, PromptToken])
  const doc = (text: string) => PMNode.fromJSON(schema, docFromText(text, { ...names, variables: ['run.id'] }))

  it('turns tokens into atoms and serializes back to the same text', () => {
    for (const text of ['', 'plain', '/review it\n\nwith /changelog @docs', 'a\n/codename', '{{run.id}}\n\n  - {{  run.id }}\n| a | b |\n<rules>\n']) {
      expect(textOfFragment(doc(text).content)).toBe(text)
    }
  })

  it('chips typed tokens in place, except the one at the caret', () => {
    const plain = PMNode.fromJSON(schema, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '/review with /changelog and @docs' }] }] })
    const tr = EditorState.create({ doc: plain }).tr
    expect(chipify(tr, names, 33)).toBe(true)
    const chips: string[] = []
    tr.doc.descendants((n) => {
      if (n.type.name === PromptToken.name) chips.push(n.attrs.name)
    })
    expect(chips).toEqual(['review', 'changelog'])
    expect(textOfFragment(tr.doc.content)).toBe('/review with /changelog and @docs')
    expect(chipify(tr, names, 33)).toBe(false)
  })

  it('maps every string offset to a caret and back, counting a chip as its source text', () => {
    const text = 'hi /changelog x\n@docs y'
    const d = doc(text)
    const boundaries = [0, 2, 3, 13, 14, 15, 16, 21, 23]
    for (const offset of boundaries) {
      expect(offsetAt(d, posAt(d, offset))).toBe(offset)
    }
    // An offset inside a chip lands after it.
    expect(offsetAt(d, posAt(d, 6))).toBe(13)
  })
})
