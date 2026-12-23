// OKLCH to sRGB to WCAG relative luminance, with the OKLab reference matrices.

export function oklchToLinearSrgb(L: number, C: number, hueDeg: number): [number, number, number] {
  const h = (hueDeg * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

export function relativeLuminance([r, g, b]: [number, number, number]): number {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
  return 0.2126 * clamp01(r) + 0.7152 * clamp01(g) + 0.0722 * clamp01(b)
}

export function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2) + 0.05
  const lo = Math.min(l1, l2) + 0.05
  return hi / lo
}
