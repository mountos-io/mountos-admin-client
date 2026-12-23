import { contrastRatio, oklchToLinearSrgb, relativeLuminance } from '#lib/core/oklch.js'

// Published palettes pick colors for a code editor, where a dim tone is a
// comment. Here the same tones carry labels and status text, so each token
// that is read as text is moved in lightness, with its hue and chroma kept,
// until it meets WCAG 2.2 AA on every surface that shows it.

type Rgb = [number, number, number]
interface Oklch { l: number; c: number; h: number }

const TEXT = 4.6
const NON_TEXT = 3.05

const PANELS = ['--background', '--card', '--popover']
const SURFACES = [...PANELS, '--muted']
const PASTELS = [
  'user', 'volume', 'account', 'storage', 'role', 'region', 'mount', 'volume-key',
  'session', 'node', 'license', 'volume-stats', 'volume-fork', 'quota',
].map((name) => `--pastel-${name}-text`)

interface Rule {
  token: string
  on: string[]
  min: number
  // Opacity of the token's own fill below its text (a status badge). A badge
  // also sits on a selected or hovered table row.
  tint?: number
}

// The order matters: a fill is final before the text on that fill is solved.
const RULES: Rule[] = [
  { token: '--foreground', on: SURFACES, min: TEXT },
  // Page text also sits on the hover and selection fill. The fill keeps room
  // for secondary text, which has less contrast than body text.
  { token: '--accent', on: ['--foreground'], min: 6 },
  { token: '--card-foreground', on: ['--card'], min: TEXT },
  { token: '--popover-foreground', on: ['--popover'], min: TEXT },
  { token: '--muted-foreground', on: [...SURFACES, '--accent'], min: TEXT },
  { token: '--label-foreground', on: [...SURFACES, '--accent'], min: TEXT },
  { token: '--accent-foreground', on: ['--accent'], min: TEXT },
  { token: '--sidebar-foreground', on: ['--sidebar'], min: TEXT },
  { token: '--sidebar-accent', on: ['--sidebar-foreground'], min: TEXT },
  { token: '--sidebar-accent-foreground', on: ['--sidebar-accent'], min: TEXT },
  { token: '--primary', on: SURFACES, min: TEXT, tint: 0.1 },
  { token: '--destructive', on: SURFACES, min: TEXT, tint: 0.1 },
  { token: '--warning', on: SURFACES, min: TEXT, tint: 0.15 },
  { token: '--success', on: SURFACES, min: TEXT, tint: 0.15 },
  { token: '--primary-foreground', on: ['--primary'], min: TEXT },
  { token: '--destructive-foreground', on: ['--destructive'], min: TEXT },
  { token: '--warning-foreground', on: ['--warning'], min: TEXT },
  { token: '--success-foreground', on: ['--success'], min: TEXT },
  ...PASTELS.map((token) => ({ token, on: SURFACES, min: TEXT, tint: 0.15 })),
  { token: '--ring', on: SURFACES, min: NON_TEXT },
  { token: '--sidebar-ring', on: ['--sidebar'], min: NON_TEXT },
  { token: '--input', on: PANELS, min: NON_TEXT },
]

export const READABLE_TOKENS = RULES.map((rule) => rule.token)

export function parseOklch(value: string): Oklch | null {
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*\)$/.exec(value.trim())
  if (!m) return null
  return { l: m[2] ? Number(m[1]) / 100 : Number(m[1]), c: Number(m[3]), h: Number(m[4]) }
}

const toGamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

function linear(color: Oklch): Rgb {
  return oklchToLinearSrgb(color.l, color.c, color.h).map(clamp01) as Rgb
}

// Browsers compose translucent fills in gamma-encoded sRGB.
function compose(top: Rgb, bottom: Rgb, alpha: number): Rgb {
  return top.map((v, i) => toLinear(toGamma(v) * alpha + toGamma(bottom[i]) * (1 - alpha))) as Rgb
}

function worstContrast(color: Oklch, surfaces: Rgb[], tint = 0): number {
  const text = linear(color)
  const ratio = (fill: Rgb) => contrastRatio(relativeLuminance(text), relativeLuminance(fill))
  let worst = Infinity
  for (const surface of surfaces) {
    worst = Math.min(worst, ratio(surface))
    if (tint) worst = Math.min(worst, ratio(compose(text, surface, tint)))
  }
  return worst
}

function solve(color: Oklch, surfaces: Rgb[], rule: Rule): Oklch {
  if (worstContrast(color, surfaces, rule.tint) >= rule.min) return color
  // Search both directions and take the nearest lightness that passes. When
  // no lightness passes, use the one with the highest contrast.
  let best = color
  let bestContrast = worstContrast(color, surfaces, rule.tint)
  for (let step = 1; step <= 200; step++) {
    for (const l of [color.l - step * 0.005, color.l + step * 0.005]) {
      if (l < 0 || l > 1) continue
      const candidate = { ...color, l }
      const contrast = worstContrast(candidate, surfaces, rule.tint)
      if (contrast >= rule.min) return candidate
      if (contrast > bestContrast) { best = candidate; bestContrast = contrast }
    }
  }
  return best
}

// Returns the tokens that need a new value. `read` gives the current value of a token.
export function readableTokens(read: (token: string) => string): Record<string, string> {
  const changed: Record<string, string> = {}
  const value = (token: string) => parseOklch(changed[token] ?? read(token))
  for (const rule of RULES) {
    const color = value(rule.token)
    const surfaces = rule.on.flatMap((token): Rgb[] => {
      const surface = value(token)
      return surface ? [linear(surface)] : []
    })
    if (!color || surfaces.length === 0) continue
    const solved = solve(color, surfaces, rule)
    if (solved !== color) changed[rule.token] = `oklch(${solved.l.toFixed(3)} ${solved.c} ${solved.h})`
  }
  return changed
}

export function applyReadableTokens() {
  const { style } = document.documentElement
  const computed = getComputedStyle(document.documentElement)
  // Read all tokens first: a write between two reads forces a style recalculation.
  const current = Object.fromEntries([...new Set([...READABLE_TOKENS, ...RULES.flatMap((r) => r.on)])]
    .map((token) => [token, computed.getPropertyValue(token)]))
  for (const [token, color] of Object.entries(readableTokens((t) => current[t] ?? ''))) {
    style.setProperty(token, color)
  }
}

export function clearReadableTokens() {
  for (const token of READABLE_TOKENS) document.documentElement.style.removeProperty(token)
}
