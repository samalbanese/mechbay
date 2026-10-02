import { readFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

// Line numbers sit on tinted added and deleted rows, so their contrast is
// measured against each row's tint blended over the viewer background.
const CSS = readFileSync(
  path.resolve(__dirname, '../../src/renderer/src/components/diff-viewer.css'),
  'utf8'
)

type Rgb = [number, number, number]

function rule(selector: string, property: string): string {
  const block = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(CSS)?.[1]
  const value = block && new RegExp(`${property}:\\s*([^;]+);`).exec(block)?.[1]
  expect(value, `${selector} { ${property} } not found in diff-viewer.css`).toBeTruthy()
  return (value as string).trim()
}

function hex(value: string): Rgb {
  const n = parseInt(value.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function over(rgba: string, base: Rgb): Rgb {
  const [r, g, b, a] = (/rgba\(([^)]+)\)/.exec(rgba)?.[1] ?? '').split(',').map(Number)
  return [r, g, b].map((c, i) => c * a + base[i] * (1 - a)) as Rgb
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('diff viewer line numbers', () => {
  const background = hex(rule('.diff-viewer', 'background'))
  const lineNumber = hex(rule('.diff-line-no', 'color'))

  it.each(['.diff-line-add', '.diff-line-del'])('stay readable (4.5:1) on %s rows', (row) => {
    const tinted = over(rule(row, 'background'), background)
    expect(contrast(lineNumber, tinted)).toBeGreaterThanOrEqual(4.5)
  })

  it('stay readable on plain rows', () => {
    expect(contrast(lineNumber, background)).toBeGreaterThanOrEqual(4.5)
  })
})
