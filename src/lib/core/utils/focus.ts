import { tick } from 'svelte'
import type { Attachment } from 'svelte/attachments'

const FIELDS = 'input:not([type=hidden], :disabled), textarea:not(:disabled), select:not(:disabled)'

/** True when no control has the focus, for example after the control with the focus went away. */
export const focusLost = () => !document.activeElement || document.activeElement === document.body

/** Focuses the control with this id after the next render, when it is there. */
export async function focusById(id: string) {
  await tick()
  document.getElementById(id)?.focus()
}

/**
 * For a form that takes the place of a control. Focuses the first field, or the first button when
 * there is no field. When the form goes away with the focus, the control with the id returnTo gets it.
 */
export function editFocus(returnTo?: string): Attachment<HTMLElement> {
  return (node) => {
    const target = node.querySelector<HTMLElement>(FIELDS) ?? node.querySelector<HTMLElement>('button:not(:disabled)')
    target?.focus()
    if (!returnTo) return
    // The focus is already on the body when the form is gone, so the last place counts.
    let inside = node.contains(document.activeElement)
    const track = (e: FocusEvent) => { inside = node.contains(e.target as Node) }
    document.addEventListener('focusin', track)
    return () => {
      document.removeEventListener('focusin', track)
      if (inside) void focusById(returnTo)
    }
  }
}

/** For text that takes the place of the control with the focus. Focuses the text, so a screen reader reads it. */
export const takeFocus: Attachment<HTMLElement> = (node) => {
  node.tabIndex = -1
  node.focus()
}

const REGIONS = 'main[tabindex], [role=tabpanel][tabindex], [role=dialog][tabindex], [role=alertdialog][tabindex]'

/** The regions around an element that can take the focus, the nearest first. */
export function regionsOf(el: Element): HTMLElement[] {
  const regions: HTMLElement[] = []
  for (let r = el.parentElement?.closest<HTMLElement>(REGIONS); r; r = r.parentElement?.closest<HTMLElement>(REGIONS)) regions.push(r)
  return regions
}

/**
 * Watches the document. When the control with the focus goes away and nothing else takes the focus,
 * the nearest region that is still there gets it. A route change is not affected.
 * Returns a function that stops the watch.
 */
export function guardFocus(): () => void {
  let last: { el: HTMLElement; regions: HTMLElement[]; path: string } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  function remember(e: FocusEvent) {
    const el = e.target as HTMLElement
    last = { el, regions: regionsOf(el), path: location.pathname }
  }

  function restore() {
    timer = undefined
    if (!last || last.el.isConnected || !focusLost()) return
    const { regions, path } = last
    last = null
    if (path !== location.pathname) return
    const main = document.querySelector<HTMLElement>('main[tabindex]')
    ;(regions.find((r) => r.isConnected) ?? main)?.focus({ preventScroll: true })
  }

  // The delay lets a form or a dialog give the focus to its own target first.
  const observer = new MutationObserver(() => {
    if (last && !last.el.isConnected && timer === undefined) timer = setTimeout(restore, 50)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  document.addEventListener('focusin', remember)
  return () => {
    clearTimeout(timer)
    observer.disconnect()
    document.removeEventListener('focusin', remember)
  }
}
