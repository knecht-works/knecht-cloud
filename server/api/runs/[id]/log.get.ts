import { onRunLog, type RunLogChunk } from '#server/utils/live'
import { sendEventStream } from '#server/utils/sse'
import { readRunLog, requireRun } from '#server/stores/runs'
import { defineEventHandler, getHeader, getQuery } from 'h3'
import { requireIntParam } from '#server/utils/http'

// Event ids are byte offsets: on a reconnect EventSource sends the last one back as a header, a reopened one
// (app/utils/event-source.ts) in the query, and the stream resumes there.
export default defineEventHandler((event) => {
  const run = requireRun(requireIntParam(event))
  const from = Number(getHeader(event, 'last-event-id') ?? getQuery(event).lastEventId) || 0
  return sendEventStream(event, (push) => {
    const send = ({ text, end }: RunLogChunk) => push({ id: String(end), event: 'log', data: JSON.stringify(text) })
    const off = onRunLog(run.id, send)
    send(readRunLog(run.id, from))
    return off
  })
})
