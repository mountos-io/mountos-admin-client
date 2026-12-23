// Placement and dismissal for the tooltips that open on hover, focus or tap.
// WCAG 2.2, 1.4.13: the pointer can move onto the tip, Escape closes it, and it
// closes on scroll or resize because its position is fixed to the viewport.

const PAD = 12
const GAP = 8
// Time for the pointer to cross the gap between the trigger and the tip.
const LEAVE_MS = 150

export function createTip(width: () => number, minSpaceAbove: number) {
  let show = $state(false)
  let pos = $state({ left: '0px', top: '0px', transform: 'translate(-50%, -100%)' })
  let timer: ReturnType<typeof setTimeout> | undefined

  function keep() { clearTimeout(timer) }

  function open(e: PointerEvent | FocusEvent) {
    keep()
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const half = Math.min(width(), window.innerWidth - PAD * 2) / 2
    const left = Math.min(Math.max(r.left + r.width / 2, PAD + half), window.innerWidth - PAD - half)
    const below = r.top - GAP - minSpaceAbove < PAD
    pos = {
      left: `${left}px`,
      top: `${below ? r.bottom + GAP : r.top - GAP}px`,
      transform: below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
    }
    show = true
  }

  function close() { keep(); show = false }
  function leave() { keep(); timer = setTimeout(close, LEAVE_MS) }

  $effect(() => {
    if (!show) return
    // Capture: Escape closes the tip only, not the dialog that contains the trigger.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  })
  $effect(() => keep)

  return {
    get show() { return show },
    get pos() { return pos },
    open, close, leave, keep,
  }
}

// `position: fixed` resolves to the viewport only outside an ancestor with a transform.
export function portal(node: HTMLElement) {
  document.body.appendChild(node)
  return { destroy() { node.remove() } }
}
