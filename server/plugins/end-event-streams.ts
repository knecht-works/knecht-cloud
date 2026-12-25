import { endEventStreams } from '#server/utils/sse'
import { defineNitroPlugin } from 'nitropack/runtime'

// Nitro's close hook is too late: it runs only once every connection has ended, and an open tab never ends its streams.
export default defineNitroPlugin(() => {
  process.once('SIGTERM', endEventStreams)
  process.once('SIGINT', endEventStreams)
})
