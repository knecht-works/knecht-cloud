import { describe, expect, it } from 'vitest'
import { replyActivity, replyItems, type ActivityTurn } from '~/utils/chat-activity'

type Item = ActivityTurn['items'][number]

const tool = (id: number, status: Item['status'], kind = 'execute'): Item => ({ id, type: 'tool', kind, status, text: `tool ${id}` })
const turn = (status: ActivityTurn['status'], items: Item[] = [], extra: Partial<ActivityTurn> = {}): ActivityTurn =>
  ({ status, origin: 'dashboard', prompt: 'do it', items, ...extra })

describe('replyActivity', () => {
  it('says the agent is starting before the turn produced anything', () => {
    expect(replyActivity([turn('queued')])).toBe('Starting the agent')
  })

  it('stays on while the turn after a preview request waits to start', () => {
    const asked = turn('success', [tool(1, 'completed', 'preview')])
    expect(replyActivity([asked, turn('queued', [], { origin: 'agent' })])).toBe('Booting the preview')
  })

  it('names the compaction while it runs', () => {
    expect(replyActivity([turn('running', [], { prompt: '/compact' })])).toBe('Compacting the conversation')
  })
})

describe('replyItems', () => {
  it('stops a tool spinner when its turn ended without the tool finishing', () => {
    expect(replyItems([turn('success', [tool(1, 'in_progress')])])[0]!.status).toBe('completed')
    expect(replyItems([turn('failed', [tool(1, 'pending')])])[0]!.status).toBe('failed')
    expect(replyItems([turn('running', [tool(1, 'in_progress')])])[0]!.status).toBe('in_progress')
  })

  it('keeps every boot, restart or rebuild of a reply and drops the requests that led to one', () => {
    const preview = (id: number, status: Item['status']) => tool(id, status, 'preview')
    const reply = [
      turn('success', [preview(1, 'completed')]),
      turn('success', [preview(2, 'failed'), tool(3, 'completed'), preview(4, 'completed')], { origin: 'agent' }),
      turn('success', [preview(5, 'completed'), tool(6, 'completed')], { origin: 'agent' }),
    ]
    expect(replyItems(reply).map(i => i.id)).toEqual([2, 3, 5, 6])
    expect(replyItems([turn('success', [preview(1, 'completed')]), turn('queued', [], { origin: 'agent' })]).map(i => i.id)).toEqual([1])
  })
})
