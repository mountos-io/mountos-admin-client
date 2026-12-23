import { render, screen, waitFor } from '@testing-library/svelte'
import { expect, it, vi } from 'vitest'
import { askPasskeyProof } from '#lib/core/stores/stepup.svelte.js'
import ConfirmDialog from './ConfirmDialog.svelte'
import StepUpModal from './StepUpModal.svelte'

const layer = (el: Element) => Number(/(?:^|\s)z-\[?(\d+)/.exec(el.className)?.[1])

// The dialog that asks for the proof mounts after this one, so equal layers hide the proof behind it.
it('opens above a dialog that mounted after it', async () => {
  render(StepUpModal)
  render(ConfirmDialog, { open: true, title: 'Below', description: 'Below', onConfirm: vi.fn() })
  askPasskeyProof('register', true, 'Verify first.').catch(() => {})
  const top = await waitFor(() => screen.getByRole('dialog', { name: 'Security Verification' }))
  const below = document.querySelectorAll('[data-slot=dialog-content], [data-slot=dialog-overlay]')
  const others = [...below].filter((el) => el !== top && el !== top.previousElementSibling)
  expect(others.length).toBeGreaterThan(0)
  for (const el of others) {
    expect(layer(top)).toBeGreaterThan(layer(el))
    expect(layer(top.previousElementSibling!)).toBeGreaterThan(layer(el))
  }
})
