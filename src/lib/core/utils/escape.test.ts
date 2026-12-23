import { expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/svelte'
import { escapeLayer } from './escape'

it('closes only the layer that opened last, and the key does not get to the page', async () => {
  const page = vi.fn()
  document.addEventListener('keydown', page)
  const lower = vi.fn()
  const removeLower = escapeLayer(lower)
  const upper = vi.fn(() => removeUpper())
  const removeUpper = escapeLayer(upper)

  await fireEvent.keyDown(document.body, { key: 'a' })
  expect(page).toHaveBeenCalledOnce()
  await fireEvent.keyDown(document.body, { key: 'Escape' })
  expect([upper.mock.calls.length, lower.mock.calls.length]).toEqual([1, 0])
  await fireEvent.keyDown(document.body, { key: 'Escape' })
  expect([upper.mock.calls.length, lower.mock.calls.length]).toEqual([1, 1])
  expect(page).toHaveBeenCalledOnce()

  removeLower()
  await fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(page).toHaveBeenCalledTimes(2)
  document.removeEventListener('keydown', page)
})
