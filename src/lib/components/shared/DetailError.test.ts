import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/svelte'
import { ApiError, badAddress } from '#lib/core/api/errors.js'
import DetailError from './DetailError.svelte'

it.each([
  ['a 503', new ApiError('the service does not answer, try again', 503), 'The service does not answer, try again'],
  ['no connection', new TypeError('Failed to fetch'), 'Cannot reach the server. Try again.'],
  ['an unknown error', null, 'The user did not load.'],
])('%s shows the error and Retry', async (_, error, text) => {
  const onRetry = vi.fn()
  render(DetailError, { error, noun: 'User', onRetry })
  expect(screen.getByRole('alert')).toHaveTextContent(text)
  expect(screen.queryByText(/not found/)).not.toBeInTheDocument()
  await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onRetry).toHaveBeenCalledOnce()
})

it.each([
  ['a 404', new ApiError('user not found or not accessible', 404)],
  ['an address without an id', badAddress()],
])('%s says that the object is not found', (_, error) => {
  render(DetailError, { error, noun: 'User', onRetry: vi.fn() })
  expect(screen.getByText('[ user not found ]')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
})
