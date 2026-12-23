import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/svelte'
import ClusterPicker from './ClusterPicker.svelte'
import type { MetadataCluster } from '#lib/core/api/types.js'

const cluster = (id: number, isReady = true) =>
  ({ id, name: `c${id}`, isActive: true, isReady, defaultCluster: id === 1 }) as unknown as MetadataCluster

it('lets the keyboard get to a cluster that is not ready, and does not select it', async () => {
  const onchange = vi.fn()
  render(ClusterPicker, { clusters: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => cluster(id, id !== 2)), value: null, onchange })
  const reach = async (el: HTMLElement) => {
    expect(el).toHaveAttribute('aria-disabled', 'true')
    el.focus()
    expect(el).toHaveFocus()
    await fireEvent.click(el)
  }
  await reach(screen.getByRole('button', { name: /c2, preparing/ }))
  await fireEvent.click(screen.getByRole('button', { name: /more clusters/ }))
  await reach(within(screen.getByRole('dialog')).getByText('c2').closest('button')!)
  expect(onchange).not.toHaveBeenCalled()
  await fireEvent.click(within(screen.getByRole('dialog')).getByText('c3').closest('button')!)
  expect(onchange).toHaveBeenCalledWith(3)
})
