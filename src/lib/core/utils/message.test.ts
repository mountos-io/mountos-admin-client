import { expect, it } from 'vitest'
import { errorText, fullSentence, NO_ANSWER, sentence } from './message'

it.each([
  ['draining this copyset would leave a volume with no write-eligible copyset; retry with force=true to proceed anyway', 'Draining this copyset would leave a volume with no write-eligible copyset'],
  ["a copyset member's service node is deactivated; retry with force=true to cancel anyway", "A copyset member's service node is deactivated"],
  ["member's service node is not confirmed deactivated; retry with force=true to override", "Member's service node is not confirmed deactivated"],
  ['mos-block-a is not active', 'mos-block-a is not active'],
  ['Access denied.', 'Access denied.'],
])('writes the server text %j for the user', (raw, text) => {
  expect(sentence(raw)).toBe(text)
  expect(fullSentence(raw)).toBe(text.endsWith('.') ? text : `${text}.`)
})

it('gives a text for each failure', () => {
  expect(errorText(new TypeError('fetch failed'), 'Failed')).toBe(NO_ANSWER)
  expect(errorText(new Error('volume is busy'), 'Failed')).toBe('Volume is busy')
  expect(errorText('x', 'failed to load')).toBe('Failed to load')
})
