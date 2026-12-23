import { expect, it } from 'vitest'
import { formatDate, formatRelative, formatTzFull, formatTzShort, formatUTCFull, formatUTCShort, optionalNumber } from './format.js'

it('optionalNumber keeps 0 and drops an empty field', () => {
  expect(([0, '0', 7, '7', '', null, undefined] as const).map(optionalNumber))
    .toEqual([0, 0, 7, 7, undefined, undefined, undefined])
})

it('each date formatter gives an empty text for an empty or invalid date', () => {
  const formatters = [formatDate, formatRelative, formatUTCShort, formatUTCFull,
    (d: string) => formatTzShort(d, 'Asia/Tokyo'), (d: string) => formatTzFull(d, 'Asia/Tokyo')]
  for (const value of ['', 'x', null, undefined, NaN, new Date(NaN)] as string[]) {
    expect(formatters.map(f => f(value))).toEqual(formatters.map(() => ''))
  }
  expect(formatDate('2026-05-12T01:14:00Z')).toMatch(/2026/)
})
