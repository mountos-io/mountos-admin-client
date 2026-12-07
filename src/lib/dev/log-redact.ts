import type { Logger } from 'vite'

// The query of a URL with a parameter whose name ends in "token" (token, access_token),
// up to the next space or ANSI escape.
const TOKEN_QUERY = /\?[^\s\x1b]*token=[^\s\x1b]*/g

// Removes the query of every URL in msg that carries a token, so the log keeps the path only.
export function redactTokenQuery(msg: string): string {
  return msg.replace(TOKEN_QUERY, '')
}

// Wraps logger so that its info, warn and error lines never show a token query. The dev
// server logs each response as "<status> <method> <url>", and the sign-in URL has the
// provider token in its query.
export function withTokenRedaction(logger: Logger): Logger {
  const { info, warn, warnOnce, error } = logger
  logger.info = (msg, opts) => info(redactTokenQuery(msg), opts)
  logger.warn = (msg, opts) => warn(redactTokenQuery(msg), opts)
  logger.warnOnce = (msg, opts) => warnOnce(redactTokenQuery(msg), opts)
  logger.error = (msg, opts) => error(redactTokenQuery(msg), opts)
  return logger
}
