const RETRY_MS = 2_000

export type EventSourceListeners = Record<string, (e: MessageEvent) => void>
export type ReopeningEventSource = Pick<EventSource, 'close'>

// EventSource reconnects by itself after a dropped connection, but gives up on any answer other than 200,
// like the proxy's 502 while Knecht restarts. This one reopens until the server refuses with a 4xx.
export function openEventSource(url: string, listeners: EventSourceListeners): ReopeningEventSource {
  let source: EventSource
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastEventId = ''
  let closed = false

  // A new EventSource cannot send the Last-Event-ID header.
  const resumeUrl = () => lastEventId ? `${url}${url.includes('?') ? '&' : '?'}lastEventId=${encodeURIComponent(lastEventId)}` : url

  function open() {
    source = new EventSource(resumeUrl())
    for (const [name, listener] of Object.entries(listeners)) {
      source.addEventListener(name, (e) => {
        lastEventId = (e as MessageEvent).lastEventId || lastEventId
        listener(e as MessageEvent)
      })
    }
    source.addEventListener('error', () => {
      if (source.readyState === EventSource.CLOSED) retryLater()
    })
  }

  function retryLater() {
    if (!closed) timer = setTimeout(retry, RETRY_MS * (1 + Math.random()))
  }

  // EventSource does not tell the status it failed with.
  async function retry() {
    const status = await probe(resumeUrl())
    if (closed || (status >= 400 && status < 500)) return
    if (status === 200) open()
    else retryLater()
  }

  open()
  return {
    close() {
      closed = true
      clearTimeout(timer)
      source.close()
    },
  }
}

async function probe(url: string): Promise<number> {
  const request = new AbortController()
  try {
    return (await fetch(url, { signal: request.signal })).status
  }
  catch {
    return 0
  }
  finally {
    request.abort()
  }
}
