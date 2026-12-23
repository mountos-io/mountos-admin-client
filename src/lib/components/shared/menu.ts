/** Arrow, Home and End keys move the focus between the items of a `role="menu"` element. */
export function menuKeys(node: HTMLElement) {
  function onKeydown(e: KeyboardEvent) {
    const items = [...node.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    if (items.length === 0) return
    const at = items.indexOf(document.activeElement as HTMLElement)
    let next: number
    if (e.key === 'ArrowDown') next = (at + 1) % items.length
    else if (e.key === 'ArrowUp') next = (Math.max(at, 0) - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else return
    e.preventDefault()
    items[next].focus()
  }
  node.addEventListener('keydown', onKeydown)
  return () => node.removeEventListener('keydown', onKeydown)
}
