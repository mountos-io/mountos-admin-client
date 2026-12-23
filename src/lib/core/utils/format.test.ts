import { expect, it } from 'vitest'
import { optionalNumber } from './format.js'

it('optionalNumber keeps 0 and drops an empty field', () => {
  expect(([0, '0', 7, '7', '', null, undefined] as const).map(optionalNumber))
    .toEqual([0, 0, 7, 7, undefined, undefined, undefined])
})
