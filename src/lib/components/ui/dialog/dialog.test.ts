import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte'
import TreeFilePanel from '#lib/components/volume-tree/TreeFilePanel.svelte'

const confirm = (title: string) => render(ConfirmDialog, { open: false, title, description: title, onConfirm: vi.fn() })
const find = (name: string) => [...screen.queryAllByRole('dialog', { name, hidden: true }), ...screen.queryAllByRole('alertdialog', { name, hidden: true })][0]
const box = (name: string) => { expect(find(name)).toBeDefined(); return find(name)! }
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
  await waitFor(() => expect(find('First')).toBeUndefined())
  await first.rerender({ open: true })
  expect(isAbove(box('First'), box('Second'))).toBe(true)
  expect(isAbove(box('First').previousElementSibling!, box('Second'))).toBe(true)
  expect(new Set([box('First'), box('Second'), panel].map(layer)).size).toBe(1)
  await waitFor(() => expect(box('First')).toContainElement(document.activeElement as HTMLElement))

  await fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(find('First')).toBeUndefined())
  await waitFor(() => expect(box('Second')).toContainElement(document.activeElement as HTMLElement))
  expect(panel).toBeInTheDocument()
})

const startButton = () => {
  const main = document.createElement('main')
  main.tabIndex = -1
  const start = document.createElement('button')
  main.append(start)
  document.body.append(main)
  start.focus()
  return { main, start }
}

// A confirmed action that the server refuses opens a second dialog, and the first one closes after it.
const refused = async (change?: (start: HTMLButtonElement) => void) => {
  const nodes = startButton()
  const second = confirm('Second')
  const first = render(ConfirmDialog, { open: false, title: 'First', description: 'First', confirmLabel: 'Go', onConfirm: () => second.rerender({ open: true }) })
  await first.rerender({ open: true })
  await waitFor(() => expect(box('First')).toContainElement(document.activeElement as HTMLElement))
  const go = within(box('First')).getByRole('button', { name: 'Go', hidden: true })
  go.focus()
  await fireEvent.click(go)
  await waitFor(() => expect(find('First')).toBeUndefined())
  await waitFor(() => expect(box('Second')).toContainElement(document.activeElement as HTMLElement))
  change?.(nodes.start)
  await fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(find('Second')).toBeUndefined())
  return nodes
}

it('gives the focus back to the button that started the first of two dialogs', async () => {
  const { main, start } = await refused()
  expect(start).toHaveFocus()
  main.remove()
})

it.each([
  ['disabled', (b: HTMLButtonElement) => { b.disabled = true }],
  ['gone', (b: HTMLButtonElement) => b.remove()],
])('gives the focus to the page when the start button is %s', async (_, change) => {
  const { main } = await refused(change)
  expect(main).toHaveFocus()
  main.remove()
})

it('is an alertdialog with its description when it asks to confirm', async () => {
  await confirm('First').rerender({ open: true })
  expect(screen.getByRole('alertdialog', { name: 'First' })).toHaveAccessibleDescription('First')
})
