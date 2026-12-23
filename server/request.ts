import type { Context, MiddlewareHandler } from 'hono'

// The access checks and appserv must read one path and one query. A client can
// write a path that the router, the URL parser and appserv read in different
// ways, so a request with such a path is refused before any check sees it.

// One segment of an API path: a word, a number, a UUID, a node id or a fork
// name. No API path needs another character, so an escape is never valid here.
// The first character is a letter or a digit: appserv reads "+5" as the number
// 5, and "." and ".." move to another path.
const API_PATH = /^\/api\/v1(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/

// Returns the path and query to send to appserv, or null for a request that
// must be refused. The path is the one that the access checks read. The query is
// written from its parsed form, and a parameter can occur one time only, so no
// check reads another value than appserv.
export function upstreamTarget(c: Context): { path: string; query: URLSearchParams } | null {
  const path = c.req.path
  if (!API_PATH.test(path)) return null
  const url = new URL(c.req.url)
  if (url.pathname !== path) return null
  const names = new Set<string>()
  for (const name of url.searchParams.keys()) {
    const folded = name.toLowerCase()
    if (names.has(folded)) return null
    names.add(folded)
  }
  return { path, query: url.searchParams }
}

// Refuses a request that appserv could read in another way than the access
// checks. Mount it before each middleware that reads the path. The answer and
// the log do not repeat the path.
export const requireCanonicalRequest: MiddlewareHandler = async (c, next) => {
  if (upstreamTarget(c)) return next()
  console.warn('API request refused: the path or the query is not in canonical form')
  return c.json({ status: 'failure', message: 'invalid request path or query' }, 400)
}

// Returns the JSON object of a body, or null for a body that is not one JSON
// object. Appserv reads only the first value of a body, so text after it must
// not hide the object from the checks here.
export function bodyObject(body: string | undefined): Record<string, unknown> | null {
  if (!body?.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}
