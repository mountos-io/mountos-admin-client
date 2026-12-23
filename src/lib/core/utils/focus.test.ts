import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { guardFocus } from './focus.js'

let stop: () => void
beforeEach(() => {
  history.replaceState(null, '', '/users/1')
  document.body.innerHTML = '<button id="out">o</button><main tabindex="-1"><div role="tabpanel" tabindex="-1"><button id="in">i</button></div></main>'
  stop = guardFocus()
})
afterEach(() => { stop(); document.body.innerHTML = '' })

const el = (q: string) => document.querySelector<HTMLElement>(q)!
const settle = () => new Promise((r) => setTimeout(r, 80))

it('gives the focus of a removed control to the nearest region that is left', async () => {
  el('#in').focus()
  el('#in').remove()
  await vi.waitFor(() => expect(el('[role=tabpanel]')).toHaveFocus())
})

it('goes to main when the region went away too', async () => {
  el('#in').focus()
  el('[role=tabpanel]').remove()
  await vi.waitFor(() => expect(el('main')).toHaveFocus())
})

it('leaves a control alone that took the focus', async () => {
  el('#in').focus()
  el('#in').remove()
  el('#out').focus()
  await settle()
  expect(el('#out')).toHaveFocus()
})

it('does nothing after a route change', async () => {
  el('#in').focus()
  history.replaceState(null, '', '/users')
  el('#in').remove()
  await settle()
  expect(document.body).toHaveFocus()
})
