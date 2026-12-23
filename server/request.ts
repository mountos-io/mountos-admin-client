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
    const folded = foldName(name)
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

// Folds a name as appserv does when it matches a field without case. Upper case
// comes first: it folds the long s (U+017F) to S.
export function foldName(name: string): string {
  return name.toUpperCase().toLowerCase()
}

// Reports whether one object, at any depth, has two spellings of one name.
function hasRepeatedName(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (!Array.isArray(value)) {
    const names = Object.keys(value)
    if (new Set(names.map(foldName)).size !== names.length) return true
  }
  return Object.values(value).some(hasRepeatedName)
}

// A number that changes when it is written again would send another value than
// the client wrote, for example an integer above 2^53.
function exactNumber(_name: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))
    && JSON.stringify(value) !== context?.source) {
    throw new RangeError('number out of range')
  }
  return value
}

// Returns the JSON object of a request body, or null for a body that must be
// refused. An empty body is an empty object. Appserv reads the first value of a
// body only, matches the names without case, and uses the last match. So text
// after the object and two spellings of one name are refused.
export function bodyObject(body: string | undefined): Record<string, unknown> | null {
  if (!body?.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(body, exactNumber)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || hasRepeatedName(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

// Returns the account that a request asks for: undefined for none, and NaN for
// a value that is not a plain decimal number.
export function requestedAccount(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return NaN
}
