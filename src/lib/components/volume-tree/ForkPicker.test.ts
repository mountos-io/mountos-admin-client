import { expect, it, vi } from 'vitest'
import { mount, unmount } from 'svelte'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte'
import TimezonePicker from '#lib/components/shared/TimezonePicker.svelte'
import ForkPicker from './ForkPicker.svelte'

it.each([
  ['fork list', (target: Element) => mount(ForkPicker, { target, props: { options: [{ value: '1', label: 'main' }, { value: '2', label: 'dev' }], value: '1', onchange: vi.fn() } })],
  ['time zone list', (target: Element) => mount(TimezonePicker, { target })],
])('Escape in the %s of a dialog closes the list and keeps the dialog', async (_, picker) => {
  Element.prototype.scrollIntoView = vi.fn()
  render(ConfirmDialog, { open: true, title: 'Create', onConfirm: vi.fn() })
  const dialog = screen.getByRole('alertdialog')
  const name = document.createElement('input')
  name.value = 'my-fork'
  const field = document.createElement('div')
  dialog.append(name, field)
  const list = picker(field)
  const trigger = field.querySelector('button')!
  const isOpen = () => trigger.getAttribute('aria-expanded') === 'true'

  await fireEvent.click(trigger)
  await waitFor(() => expect(isOpen()).toBe(true))
  await waitFor(() => expect(document.activeElement).not.toBe(trigger))
  await fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(isOpen()).toBe(false))
  expect(trigger).toHaveFocus()
  expect(dialog).toHaveAttribute('data-state', 'open')
  expect(name.value).toBe('my-fork')

  await fireEvent.click(trigger)
  await waitFor(() => expect(isOpen()).toBe(true))
  name.focus()
  await waitFor(() => expect(isOpen()).toBe(false))
  expect(name).toHaveFocus()

  await fireEvent.keyDown(name, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  await unmount(list)
})
