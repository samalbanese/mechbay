import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Rules that used to live as prose in CLAUDE.md. Each failure message says
// what broke and why, so the rule no longer needs to sit in an agent's context.

const root = join(__dirname, '..', '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

describe('renderer CSP', () => {
  it('lets Phaser load images from blob: URLs', () => {
    const html = read('src/renderer/index.html')
    const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1]
    expect(csp, 'renderer index.html has no Content-Security-Policy meta tag').toBeDefined()
    const imgSrc = csp!
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('img-src'))
    expect(
      imgSrc?.split(/\s+/),
      "Phaser loads images as blob: URLs. Without blob: in img-src every sprite falls back to Phaser's green __DEFAULT texture."
    ).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:']))
  })
})

describe('BayScene', () => {
  const scene = read('src/renderer/src/game/BayScene.ts')

  it('logs asset load failures loudly in preload()', () => {
    const preload = scene.slice(scene.indexOf('preload(): void {'))
    expect(
      preload.slice(0, preload.indexOf('this.load.image')),
      'keep the loaderror listener first in preload(): it is the only signal for a CSP or path failure, which otherwise shows as a green hex pattern'
    ).toContain("this.load.on('loaderror'")
  })

  it('re-derives zoom and re-centers on every Phaser RESIZE', () => {
    expect(
      scene,
      'without a RESIZE listener the camera origin goes stale and the world drifts on every panel reflow'
    ).toMatch(/this\.scale\.on\(Phaser\.Scale\.Events\.RESIZE,\s*this\.applyResolution/)
  })
})

describe('App game creation', () => {
  const app = read('src/renderer/src/App.tsx')

  it('renders at the device-pixel size from gameSizeFor, not a fixed 1100x640', () => {
    expect(app).toMatch(
      /gameSizeFor\(\s*parent\.clientWidth,\s*parent\.clientHeight,\s*window\.devicePixelRatio\s*\)/
    )
    expect(
      app,
      'a fixed render size is CSS-upscaled into blur on large or HiDPI windows'
    ).not.toMatch(/width:\s*1100\b|height:\s*640\b/)
  })

  it('resizes the game when its panel changes size', () => {
    expect(app).toContain('new ResizeObserver(')
    expect(app).toContain('game.scale.setGameSize(')
  })
})
