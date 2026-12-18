import { describe, expect, it } from 'vitest'
import { addressedTo, adfMentionIds, adfToMarkdown, markdownToAdf } from '#server/integrations/jira/adf'

describe('markdownToAdf', () => {
  it('round-trips the subset Knecht replies use', () => {
    const markdown = [
      '# Result',
      '',
      'Fixed the **login** in `auth.php`, see [the PR](https://x/pull/9) and https://x/preview.',
      '',
      '- first',
      '- second',
      '',
      '1. one',
      '2. two',
      '',
      '```php',
      'echo 1;',
      '```',
      '',
      '---',
      '',
      '**Preview:** https://x/preview · **PR:** https://x/pull/9',
    ].join('\n')

    const doc = markdownToAdf(markdown)
    expect(doc).toMatchObject({ type: 'doc', version: 1 })
    expect(doc.content?.map(n => n.type)).toEqual(['heading', 'paragraph', 'bulletList', 'orderedList', 'codeBlock', 'rule', 'paragraph'])
    expect(adfToMarkdown(doc)).toBe(markdown)
  })

  it('never fails on odd input and always yields at least one block', () => {
    const doc = markdownToAdf('line one\nline two\n\n*not closed **bold')
    expect(doc.content).toHaveLength(2)
    expect(adfToMarkdown(doc)).toBe('line one line two\n\n*not closed **bold')
    expect(markdownToAdf('').content).toEqual([{ type: 'paragraph', content: [] }])
  })
})

describe('adfMentionIds', () => {
  it('collects mention account ids anywhere in the document', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'a1', text: '@A' } }, { type: 'text', text: ' hi' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'b2' } }] }] }] },
      ],
    }
    expect(adfMentionIds(doc)).toEqual(['a1', 'b2'])
    expect(adfMentionIds(null)).toEqual([])
  })
})

describe('addressedTo', () => {
  const ann = { id: 'a1', name: 'Ann Example' }

  it('leaves a reply that already mentions the person alone', () => {
    const doc = markdownToAdf('Done, @Ann Example.', [ann])
    expect(addressedTo(doc, ann)).toBe(doc)
  })
})
