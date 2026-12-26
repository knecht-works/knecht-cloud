import { finished } from 'node:stream'
import type { H3Event } from 'h3'
import { createError, getHeader, getRouterParam, readFormData } from 'h3'

export function requireIntParam(event: H3Event, name = 'id'): number {
  const value = Number(getRouterParam(event, name))
  if (!Number.isInteger(value)) {
    throw createError({ statusCode: 400, statusMessage: `Invalid ${name}` })
  }
  return value
}

export function zodBadRequest(error: { issues: { path: PropertyKey[], message: string }[] }, fallback: string): never {
  const issue = error.issues[0]
  const at = issue?.path.length ? `${issue.path.join('.')}: ` : ''
  throw createError({ statusCode: 400, statusMessage: issue ? `${at}${issue.message}` : fallback })
}

export async function readBoundedFormData(event: H3Event, maxBytes: number, statusMessage: string): Promise<FormData> {
  // Refused before reading: the form parser holds the whole request in memory.
  if (!(Number(getHeader(event, 'content-length')) <= maxBytes)) {
    throw createError({ statusCode: 413, statusMessage })
  }
  return await readFormData(event)
}

// Aborts once the client leaves before its response is complete, or if it already has.
// Reads only: a site may still be saving what an abandoned write sent.
export function clientGone({ node: { req, res } }: H3Event): AbortSignal {
  const gone = new AbortController()
  if (req.method === 'GET' || req.method === 'HEAD') {
    finished(res, (error) => {
      if (error) gone.abort()
    })
  }
  return gone.signal
}
