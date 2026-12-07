import { describe, expect, it } from 'vitest'
import { redactTokenQuery } from './log-redact'

describe('redactTokenQuery', () => {
  it('keeps the path of a URL with a token query', () => {
    expect(redactTokenQuery('200 GET /?token=eyJ.a.b')).toBe('200 GET /')
    expect(redactTokenQuery('200 GET /login?x=1&token=abc&y=2 done')).toBe('200 GET /login done')
    expect(redactTokenQuery('302 GET /cb?access_token=abc')).toBe('302 GET /cb')
  })

  it('keeps the ANSI reset after the query', () => {
    expect(redactTokenQuery('200 GET /a\x1b[2m?token=abc\x1b[22m')).toBe('200 GET /a\x1b[2m\x1b[22m')
  })

  it('keeps a query without a token', () => {
    expect(redactTokenQuery('200 GET /sessions?page=2')).toBe('200 GET /sessions?page=2')
    expect(redactTokenQuery('200 GET /?refresh_tokens=1')).toBe('200 GET /?refresh_tokens=1')
  })
})
