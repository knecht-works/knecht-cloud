import { Node, type JSONContent } from '@tiptap/core'
import { Node as PMNode, type Fragment } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { promptTokenText, splitPromptTokens, type PromptTokenKind, type PromptTokenNames } from '#shared/utils/prompt-tokens'

// The prompt string stays the source of truth: the editor document is rebuilt from it and serializes back to it.
// One paragraph per line, a token as an atom that writes its source text back.
export const PromptToken = Node.create({
  name: 'promptToken',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { kind: { default: 'skill' }, name: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'span[data-prompt-token]' }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-prompt-token': node.attrs.kind }, tokenSource(node)]
  },
  renderText({ node }) {
    return tokenSource(node)
  },
})

function tokenSource(node: PMNode): string {
  return promptTokenText(node.attrs.kind as PromptTokenKind, node.attrs.name as string)
}

function sourceLength(node: PMNode): number {
  if (node.isText) return node.text!.length
  if (node.type.name === PromptToken.name) return tokenSource(node).length
  return textOfFragment(node.content).length
}

export function docFromText(text: string, names: PromptTokenNames, skipEndingAt?: number): JSONContent {
  const paragraphs: JSONContent[][] = [[]]
  for (const segment of splitPromptTokens(text, names, { skipEndingAt })) {
    if (segment.kind !== 'text') {
      paragraphs.at(-1)!.push({ type: PromptToken.name, attrs: { kind: segment.kind, name: segment.name } })
      continue
    }
    segment.text.split('\n').forEach((line, i) => {
      if (i > 0) paragraphs.push([])
      if (line) paragraphs.at(-1)!.push({ type: 'text', text: line })
    })
  }
  return { type: 'doc', content: paragraphs.map(content => content.length ? { type: 'paragraph', content } : { type: 'paragraph' }) }
}

// Also serializes a copied slice, whose content may start inside a paragraph.
export function textOfFragment(fragment: Fragment): string {
  const lines: string[] = []
  let inline = ''
  fragment.forEach((node) => {
    if (node.isBlock) {
      if (inline) lines.push(inline)
      inline = ''
      lines.push(textOfFragment(node.content))
    }
    else {
      inline += node.isText ? node.text! : tokenSource(node)
    }
  })
  if (inline || !lines.length) lines.push(inline)
  return lines.join('\n')
}

// Caret position in the document to offset in the prompt string, where a chip counts as its source text.
export function offsetAt(doc: PMNode, pos: number): number {
  let offset = 0
  let parPos = 0
  for (let i = 0; i < doc.childCount; i++) {
    const par = doc.child(i)
    if (i > 0) offset += 1
    const start = parPos + 1
    if (pos <= start + par.content.size) {
      let childPos = start
      for (let j = 0; j < par.childCount; j++) {
        const child = par.child(j)
        if (pos >= childPos + child.nodeSize) offset += sourceLength(child)
        else if (child.isText && pos > childPos) offset += pos - childPos
        childPos += child.nodeSize
      }
      return offset
    }
    offset += sourceLength(par)
    parPos += par.nodeSize
  }
  return offset
}

export function posAt(doc: PMNode, offset: number): number {
  let remaining = offset
  let parPos = 0
  for (let i = 0; i < doc.childCount; i++) {
    const par = doc.child(i)
    if (i > 0) remaining -= 1
    const start = parPos + 1
    if (remaining <= sourceLength(par) || i === doc.childCount - 1) {
      let childPos = start
      for (let j = 0; j < par.childCount; j++) {
        const child = par.child(j)
        const len = sourceLength(child)
        if (remaining <= len) {
          if (child.isText) return childPos + Math.max(0, remaining)
          return remaining <= 0 ? childPos : childPos + child.nodeSize
        }
        remaining -= len
        childPos += child.nodeSize
      }
      return start + par.content.size
    }
    remaining -= sourceLength(par)
    parPos += par.nodeSize
  }
  return Math.max(1, doc.content.size - 1)
}

// Turns token text into chips inside one transaction, so typing, undo and the caret behave as for any other edit.
export function chipify(tr: Transaction, names: PromptTokenNames, skipEndingAt?: number): boolean {
  const doc = tr.doc
  const type = doc.type.schema.nodes[PromptToken.name]!
  const edits: { from: number, to: number, node: PMNode }[] = []
  let offset = 0
  for (const segment of splitPromptTokens(textOfFragment(doc.content), names, { skipEndingAt })) {
    const start = offset
    offset += segment.text.length
    if (segment.kind === 'text') continue
    const from = posAt(doc, start)
    if (!doc.nodeAt(from)?.isText) continue
    edits.push({ from, to: posAt(doc, offset), node: type.create({ kind: segment.kind, name: segment.name }) })
  }
  for (const edit of edits.reverse()) tr.replaceWith(edit.from, edit.to, edit.node)
  return edits.length > 0
}

// Replaces the whole document outside the undo history: the text changed from outside (a recall, a send, the catalog).
export function replaceDoc(tr: Transaction, text: string, names: PromptTokenNames, skipEndingAt?: number): Transaction {
  const doc = PMNode.fromJSON(tr.doc.type.schema, docFromText(text, names, skipEndingAt))
  return tr.replaceWith(0, tr.doc.content.size, doc.content).setMeta('addToHistory', false)
}
