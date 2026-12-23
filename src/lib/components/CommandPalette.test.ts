import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/svelte'
import { askPasskeyProof, useStepUp } from '#lib/core/stores/stepup.svelte.js'
import { useSettingsModal } from '#lib/stores/settings-modal.svelte.js'

// jsdom has none of these three, and the preferences and the command list use them.
const { goto } = vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {} })) as never
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as never
  Element.prototype.scrollIntoView = () => {}
  return { goto: vi.fn() }
})
vi.mock('$app/navigation', () => ({ goto }))

import CommandPalette from './CommandPalette.svelte'

it('closes Settings and cancels step-up when it opens a page', async () => {
  const settings = useSettingsModal()
  settings.show('security')
  const proof = askPasskeyProof('register', true, 'Verify').catch((e: Error) => e.name)
  render(CommandPalette, { open: true })
  await fireEvent.click(screen.getByText('Dashboard'))
  expect(goto).toHaveBeenCalledWith('/')
  expect(settings.open).toBe(false)
  expect(useStepUp().request).toBeNull()
  expect(await proof).toBe('StepUpCancelledError')
})
