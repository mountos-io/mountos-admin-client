import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte'
import TreeFilePanel from '#lib/components/volume-tree/TreeFilePanel.svelte'

const confirm = (title: string) => render(ConfirmDialog, { open: false, title, description: title, onConfirm: vi.fn() })
const box = (name: string) => screen.getByRole('dialog', { name, hidden: true })
const isAbove = (top: Element, below: Element) => !!(below.compareDocumentPosition(top) & Node.DOCUMENT_POSITION_FOLLOWING)
const layer = (el: Element) => /(?:^|\s)z-\S+/.exec(el.className)?.[0].trim()

// Equal layers paint in page order, so the last dialog in the page is on top.
it('puts the dialog that opened last on top, with the focus, and Escape closes only that one', async () => {
  const first = confirm('First')
  const second = confirm('Second')
  render(TreeFilePanel, { open: true, detail: null, loading: false, error: null, forkName: 'main', asOf: null, onclose: vi.fn(), onretry: vi.fn(), onversions: vi.fn() })
  await first.rerender({ open: true })
  const panel = box('Entry')
  expect(isAbove(box('First'), panel)).toBe(true)
  await second.rerender({ open: true })
  expect(isAbove(box('Second'), box('First'))).toBe(true)

  await first.rerender({ open: false })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'First', hidden: true })).toBeNull())
  await first.rerender({ open: true })
  expect(isAbove(box('First'), box('Second'))).toBe(true)
  expect(isAbove(box('First').previousElementSibling!, box('Second'))).toBe(true)
  expect(new Set([box('First'), box('Second'), panel].map(layer)).size).toBe(1)
  await waitFor(() => expect(box('First')).toContainElement(document.activeElement as HTMLElement))

  await fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'First', hidden: true })).toBeNull())
  await waitFor(() => expect(box('Second')).toContainElement(document.activeElement as HTMLElement))
  expect(panel).toBeInTheDocument()
})
