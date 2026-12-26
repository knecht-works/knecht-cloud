import type { TranscriptItem, TranscriptSink } from '#server/daemon/agent'
import { createAgentItem, nextAgentItemSeq, updateAgentItem } from '#server/stores/agent-items'
import { getFollowup } from '#server/stores/followups'
import { emitItem } from '#server/utils/transcript'

// Writes each item as it arrives and pushes it to the live chat.
export function transcriptSink(sessionId: number, followupId: number): TranscriptSink {
  const rows = new Map<string, number>()
  let seq = nextAgentItemSeq(followupId)
  return {
    item(item: TranscriptItem) {
      // Queued again: a retry has reset the transcript while this attempt still winds down.
      if (getFollowup(followupId)?.status === 'queued') return
      const { key, subagentTitle: _subagentTitle, ...fields } = item
      const id = rows.get(key)
      const row = id !== undefined
        ? updateAgentItem(id, fields)
        : createAgentItem({ sessionId, followupId, seq: seq++, ...fields })
      if (!row) return
      rows.set(key, row.id)
      emitItem(row)
    },
    end() {
      rows.clear()
    },
  }
}
