import { setTimeout as sleep } from 'node:timers/promises'
import { bodyLimit } from 'hono/body-limit'

// The largest body of the dashboard is a license upload. Appserv accepts 64 licenses in one upload
// and a license is smaller than 10 KiB, so this gives each one 32 KiB. Appserv refuses more than 8 MB.
export const MAX_BODY = 2 * 1024 * 1024

// Reads a refused body and drops it, up to 16 MiB or 2 seconds. A client that still sends when the
// connection closes can lose the answer.
async function discard(body: ReadableStream<Uint8Array>): Promise<void> {
  const reader = body.getReader()
  const read = async () => {
    for (let size = 0; size < 8 * MAX_BODY;) {
      const { done, value } = await reader.read()
      if (done) return
      size += value.length
    }
  }
  await Promise.race([read().catch(() => {}), sleep(2000, undefined, { ref: false })])
}

// Refuses a request with a larger body. It counts a body that has no Content-Length, and keeps it
// for the route.
export const limitBody = bodyLimit({
  maxSize: MAX_BODY,
  onError: async (c) => {
    const body = c.req.raw.body
    // bodyLimit holds the reader of a body that it counted.
    if (body && !body.locked) await discard(body)
    // A part of the body can be left, so the connection must not carry another request.
    c.header('Connection', 'close')
    return c.json({ status: 'failure', message: `The request is too large. The limit is ${MAX_BODY / 1024 / 1024} MiB.` }, 413)
  },
})
