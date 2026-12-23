let layers: (() => void)[] = []

// Capture on window: the key does not get to a dialog that contains the layer.
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  layers.at(-1)?.()
}

/** Escape calls `close` of the layer that opened last, and no dialog closes. Returns a function that removes the layer. */
export function escapeLayer(close: () => void): () => void {
  if (layers.length === 0) window.addEventListener('keydown', onKey, true)
  layers.push(close)
  return () => {
    layers = layers.filter((l) => l !== close)
    if (layers.length === 0) window.removeEventListener('keydown', onKey, true)
  }
}
