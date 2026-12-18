import { describe, expect, it } from 'vitest'
import { addressedTo, bodyDataMentionIds } from '#server/integrations/linear/mentions'

describe('bodyDataMentionIds', () => {
  it('finds nothing in a body without mentions, an empty or a broken one', () => {
    expect(bodyDataMentionIds(JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'p1' } }] }))).toEqual([])
    expect(bodyDataMentionIds(null)).toEqual([])
    expect(bodyDataMentionIds('{not json')).toEqual([])
  })
})

describe('addressedTo', () => {
  it('opens the reply with the handle, on its own line before a block', () => {
    expect(addressedTo('Fixed it.', 'sam')).toBe('@sam Fixed it.')
    expect(addressedTo('## Plan\n\n- one', 'sam')).toBe('@sam\n\n## Plan\n\n- one')
  })
})
