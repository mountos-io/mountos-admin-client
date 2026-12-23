import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { applyAccent, MAX_ACCENT_CHROMA, MIN_ACCENT_CHROMA } from './accent-palette.js'
import { contrastRatio, oklchToLinearSrgb, relativeLuminance } from './oklch.js'
import { parseOklch, readableTokens } from './readable-tokens.js'
import { applySkin, themePresets, type SkinMode } from './themes.js'

const css = readFileSync('src/app.css', 'utf8')

function staticTokens(selector: string): Record<string, string> {
  const block = new RegExp(`^${selector} \\{([\\s\\S]*?)^\\}`, 'm').exec(css)?.[1] ?? ''
  return Object.fromEntries([...block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2]]))
}

const LIGHT = staticTokens(':root')
const TOKENS: Record<SkinMode, Record<string, string>> = { light: LIGHT, dark: { ...LIGHT, ...staticTokens('\\.dark') } }

const { style } = document.documentElement
const read = (mode: SkinMode) => (token: string) => style.getPropertyValue(token) || TOKENS[mode][token] || ''

function contrast(a: string, b: string) {
  const [x, y] = [a, b].map((value) => {
    const color = parseOklch(value)!
    return relativeLuminance(oklchToLinearSrgb(color.l, color.c, color.h))
  })
  return contrastRatio(x, y)
}

afterEach(() => document.documentElement.removeAttribute('style'))

describe('readableTokens', () => {
  it.each(['light', 'dark'] as const)('has nothing to change in the default %s tokens', (mode) => {
    expect(readableTokens(read(mode))).toEqual({})
  })

  it.each(themePresets.map((preset) => [preset.name, preset] as const))('makes the text of %s readable', (_, preset) => {
    applySkin(preset)
    const before = read(preset.mode)
    const changed = readableTokens(before)
    const after = (token: string) => changed[token] ?? before(token)
    for (const text of ['--foreground', '--muted-foreground', '--primary', '--destructive', '--warning', '--success']) {
      for (const surface of ['--background', '--card', '--popover', '--muted', ...(text.endsWith('foreground') ? ['--accent'] : [])]) {
        expect(contrast(after(text), after(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    for (const fill of ['--primary', '--destructive']) {
      expect(contrast(after(`${fill}-foreground`), after(fill)), fill).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(['light', 'dark'] as const)('makes every %s accent readable', (mode) => {
    for (let hue = 0; hue < 360; hue += 15) {
      for (const chroma of [MIN_ACCENT_CHROMA, MAX_ACCENT_CHROMA]) {
        applyAccent(hue, chroma, mode)
        const before = read(mode)
        const changed = readableTokens(before)
        const primary = changed['--primary'] ?? before('--primary')
        expect(contrast(primary, before('--card')), `hue ${hue}`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(changed['--primary-foreground'] ?? before('--primary-foreground'), primary), `hue ${hue}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
