import { expect, it, vi } from 'vitest'
import { createRawSnippet } from 'svelte'
import { fireEvent, render, screen } from '@testing-library/svelte'
import Button from './button.svelte'

const children = createRawSnippet(() => ({ render: () => '<span>Save</span>' }))

it('keeps the focus and ignores a click when it is disabled while it has the focus', async () => {
  const onclick = vi.fn()
  const { rerender } = render(Button, { children, onclick })
  const button = screen.getByRole('button')
  button.focus()
  await rerender({ disabled: true })
  expect(button).toHaveFocus()
  expect(button).not.toBeDisabled()
  expect(button).toHaveAttribute('aria-disabled', 'true')
  await fireEvent.click(button)
  expect(onclick).not.toHaveBeenCalled()

  await rerender({ disabled: false })
  expect(button).not.toHaveAttribute('aria-disabled')
  await fireEvent.click(button)
  expect(onclick).toHaveBeenCalledOnce()
})

it('does not submit its form while it is disabled with the focus', async () => {
  const form = document.body.appendChild(document.createElement('form'))
  const submit = vi.fn((e: Event) => e.preventDefault())
  form.addEventListener('submit', submit)
  const { rerender } = render(Button, { target: form, props: { children, type: 'submit' } })
  const button = screen.getByRole('button')
  button.focus()
  await rerender({ disabled: true })
  await fireEvent.click(button)
  expect(submit).not.toHaveBeenCalled()
  form.remove()
})

it('is a disabled button when the focus is on another control, and after the focus leaves', async () => {
  const { rerender } = render(Button, { children, disabled: true })
  const button = screen.getByRole('button')
  expect(button).toBeDisabled()
  await rerender({ disabled: false })
  button.focus()
  await rerender({ disabled: true })
  expect(button).not.toBeDisabled()
  button.blur()
  await vi.waitFor(() => expect(button).toBeDisabled())
})
