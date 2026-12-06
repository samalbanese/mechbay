/**
 * Launch the built app (run `npm run build` first) in an isolated profile and
 * check that it boots cleanly: no renderer errors, the preload bridge works
 * under the sandbox, and the scene hook is exposed only in demo mode.
 *
 *   node --experimental-strip-types scripts/smoke-electron.ts [--demo] [--scale=2] [--size=1920x1080] [--shot=out.png] [--profile=<dir>]
 *
 * --scale=2 with --size=1920x1080 reproduces a maximized 4K window.
 * [--profile=<dir>]  use and keep an existing profile folder (default: a throwaway one)
 */
import type { ElectronApplication } from 'playwright-core'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { closeMechbay, launchMechbay, prepareProfile } from './lib/launch-mechbay.ts'

const args = process.argv.slice(2)
const option = (name: string): string | undefined =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)

const demo = args.includes('--demo')
const scale = Number(option('scale') ?? '1')
const size = option('size') ?? '1600x1000'
const shot = option('shot')
const keepProfile = option('profile')
const profile = prepareProfile(keepProfile)

let app: ElectronApplication | undefined
try {
  const launched = await launchMechbay({ demo, profile, scale, size })
  app = launched.app
  const { page, userData, errors } = launched

  const mode = await page.evaluate(() => window.mechbay.getAppMode())
  assert.equal(mode.demo, demo, 'app mode must match the launch flag')
  const health = await page.evaluate(() => window.mechbay.getStateHealth())

  await page.waitForTimeout(3500)
  await page.evaluate(() => document.fonts.ready)

  // Each crew card's status and stat line share one row; they must never touch.
  const crewOverlaps = await page.evaluate(() =>
    [...document.querySelectorAll('.crew-card')].flatMap((card) => {
      const status = card.querySelector('.crew-status')?.getBoundingClientRect()
      const stat = card.querySelector('.crew-stat-line')?.getBoundingClientRect()
      if (!status || !stat || stat.width === 0 || status.right <= stat.left) return []
      return [card.querySelector('.crew-name')?.textContent ?? '?']
    })
  )
  assert.deepEqual(crewOverlaps, [], 'crew card status runs into its stat line')

  // The widest status a crew card shows (a queued mission's short place in
  // line) must fit its row: the card cuts off anything wider. Run with
  // --size=1100x700 to probe the narrowest cards.
  const clippedStatus = await page.evaluate(() =>
    [...document.querySelectorAll('.crew-card')].flatMap((card) => {
      const status = card.querySelector<HTMLElement>('.crew-status')
      const foot = card.querySelector('.crew-foot')
      if (!status || !foot) return []
      // Put React's own nodes back afterwards, not copies of them.
      const saved = [...status.childNodes]
      const savedClass = status.className
      status.className = 'crew-status engaged'
      status.replaceChildren(document.createElement('i'), 'Queued · #9')
      const fits = status.getBoundingClientRect().right <= foot.getBoundingClientRect().right + 0.5
      status.replaceChildren(...saved)
      status.className = savedClass
      return fits ? [] : [card.querySelector('.crew-name')?.textContent ?? '?']
    })
  )
  assert.deepEqual(clippedStatus, [], 'a queued crew card status is cut off')

  // A deployed mech's card adds a DEPLOYED tag to its header row; where the
  // portrait would cover it, the tag must be hidden. Probe every card at its
  // own width, plus the first card forced to just above and just below the
  // 224px content width where command.css starts hiding the tag.
  const tagProbe = await page.evaluate(() => {
    const probe = (
      card: HTMLElement,
      contentWidth?: number
    ): { shown: boolean; clear: boolean } => {
      const saved = card.getAttribute('style')
      if (contentWidth !== undefined) {
        card.style.boxSizing = 'content-box'
        card.style.width = `${contentWidth}px`
        card.style.minWidth = '0'
        card.style.maxWidth = 'none'
      }
      const tag = document.createElement('b')
      tag.className = 'crew-deployed-tag'
      tag.textContent = 'DEPLOYED'
      card.querySelector('.crew-number')?.appendChild(tag)
      const box = tag.getBoundingClientRect()
      const portrait = card.querySelector('.crew-portrait')?.getBoundingClientRect()
      tag.remove()
      if (saved === null) card.removeAttribute('style')
      else card.setAttribute('style', saved)
      return { shown: box.width > 0, clear: !portrait || box.right <= portrait.left }
    }
    const cards = [...document.querySelectorAll<HTMLElement>('.crew-card')]
    return {
      underPortrait: cards
        .filter((card) => {
          const r = probe(card)
          return r.shown && !r.clear
        })
        .map((card) => card.querySelector('.crew-name')?.textContent ?? '?'),
      above: probe(cards[0], 225),
      below: probe(cards[0], 223)
    }
  })
  assert.deepEqual(tagProbe.underPortrait, [], 'a crew card DEPLOYED tag runs under the portrait')
  assert.deepEqual(
    tagProbe.above,
    { shown: true, clear: true },
    'at 225px a card shows the DEPLOYED tag clear of the portrait'
  )
  assert.equal(tagProbe.below.shown, false, 'below 224px a card hides the DEPLOYED tag')

  // Wheel zoom keeps the world point under the cursor in place (demo mode
  // exposes the scene). v1.4.2 read a stale camera matrix here and drifted.
  if (demo) {
    const box = await page.locator('.bay-canvas canvas').first().boundingBox()
    assert.ok(box, 'the bay canvas must be on screen')
    const cursor = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.45 }
    const worldUnderCursor = (): Promise<{ x: number; y: number }> =>
      page.evaluate(
        ({ cursor, box }) => {
          type Scene = {
            scale: { gameSize: { width: number; height: number } }
            cameras: {
              main: { getWorldPoint: (x: number, y: number) => { x: number; y: number } }
            }
          }
          const scene = (window as unknown as { __mechbayScene: Scene }).__mechbayScene
          const gx = ((cursor.x - box.x) / box.width) * scene.scale.gameSize.width
          const gy = ((cursor.y - box.y) / box.height) * scene.scale.gameSize.height
          const point = scene.cameras.main.getWorldPoint(gx, gy)
          return { x: point.x, y: point.y }
        },
        { cursor, box }
      )
    const before = await worldUnderCursor()
    await page.mouse.move(cursor.x, cursor.y)
    await page.mouse.wheel(0, -240)
    await page.waitForTimeout(300)
    const after = await worldUnderCursor()
    const drift = Math.hypot(after.x - before.x, after.y - before.y)
    assert.ok(
      drift < 2,
      `wheel zoom moved the point under the cursor by ${drift.toFixed(1)} world px`
    )
    await page.mouse.wheel(0, 240)
    await page.waitForTimeout(300)

    // Toggling motion while a mech holds a data link must return. v1.4.0 to
    // v1.4.3 rebuilt each link inside a live Map loop, which re-visited the
    // re-added entry forever and froze the window.
    const toggled = page.evaluate(() => {
      type Scene = {
        state: { companions: Array<{ id: string }>; facilities: Array<{ id: string }> }
        startDataLink: (companionId: string, facilityId: string) => void
        setReducedMotion: (next: boolean) => void
        dataLinks: Map<string, unknown>
      }
      const scene = (window as unknown as { __mechbayScene: Scene }).__mechbayScene
      const companionId = scene.state.companions[0].id
      scene.startDataLink(companionId, scene.state.facilities[0].id)
      scene.setReducedMotion(true)
      scene.setReducedMotion(false)
      return scene.dataLinks.has(companionId)
    })
    const frozen = new Promise<'frozen'>((done) => setTimeout(() => done('frozen'), 5000))
    assert.equal(
      await Promise.race([toggled, frozen]),
      true,
      'toggling motion with a data link up must return and keep the link'
    )

    // A downed mech carries one set of damage effects, however often it
    // fails, and sending it out again stands it back up.
    const downed = await page.evaluate(() => {
      type Sprite = { isTinted: boolean; listenerCount: (event: string) => number }
      type Scene = {
        state: {
          companions: Array<{ id: string }>
          facilities: Array<{ id: string }>
          deployments: unknown[]
        }
        mechSprites: Map<string, Sprite>
        smokeEmitters: Map<string, unknown>
        damageLights: Map<string, unknown>
        children: { list: Array<{ type: string; blendMode: number; scaleX: number }> }
        applyDeadInField: (companionId: string) => void
        reactToDeploymentTransitions: (prev: unknown, next: unknown) => void
      }
      const scene = (window as unknown as { __mechbayScene: Scene }).__mechbayScene
      const id = scene.state.companions[1].id
      const sprite = scene.mechSprites.get(id)!
      const glows = (): number =>
        scene.children.list.filter(
          (o) => o.type === 'Image' && o.blendMode === 1 && o.scaleX === 0.55
        ).length
      const baseline = { glows: glows(), listeners: sprite.listenerCount('pointerdown') }
      scene.applyDeadInField(id)
      scene.applyDeadInField(id)
      const twice = {
        glows: glows() - baseline.glows,
        listeners: sprite.listenerCount('pointerdown') - baseline.listeners
      }
      // Redispatch: a brand-new mission for this mech, as the scene sees it.
      const mission = {
        id: 'smoke-redeploy',
        companionId: id,
        facilityId: scene.state.facilities[0].id,
        taskPrompt: 'Smoke check',
        status: 'walking-to',
        startedAt: Date.now()
      }
      scene.reactToDeploymentTransitions(
        { ...scene.state, deployments: [] },
        { ...scene.state, deployments: [mission] }
      )
      return {
        twice,
        revived: {
          glows: glows() - baseline.glows,
          listeners: sprite.listenerCount('pointerdown') - baseline.listeners,
          tinted: sprite.isTinted,
          smoke: scene.smokeEmitters.has(id)
        }
      }
    })
    assert.deepEqual(
      downed.twice,
      { glows: 1, listeners: 1 },
      'a mech that fails twice shows one set of damage effects'
    )
    assert.deepEqual(
      downed.revived,
      { glows: 0, listeners: 0, tinted: false, smoke: false },
      'a downed mech sent out again stands up with no damage effects or recovery click left behind'
    )
  }

  const sceneExposed = await page.evaluate(() => '__mechbayScene' in window)
  assert.equal(sceneExposed, demo, 'the scene hook must exist only in demo mode')
  assert.equal(
    await page.evaluate(() => 'electron' in window),
    false,
    'window.electron must be gone'
  )

  // Ask the OS-level process metrics, not the webPreferences we asked for: a
  // renderer that silently fell back to no sandbox reports false here.
  // (`sandboxed` is reported on Windows and macOS; elsewhere this is null.)
  const sandboxed = await app.evaluate(({ app, BrowserWindow }) => {
    const pid = BrowserWindow.getAllWindows()[0].webContents.getOSProcessId()
    return app.getAppMetrics().find((metric) => metric.pid === pid)?.sandboxed ?? null
  })
  if (shot) await page.screenshot({ path: resolve(shot) })
  console.log(
    JSON.stringify({
      demo,
      scale,
      size: size.split('x').map(Number),
      sandboxed,
      userData,
      health: health.ok ? 'ok' : health.reason
    })
  )
  // Linux does not report `sandboxed`, so null there means unknown, not off.
  assert.equal(sandboxed, process.platform === 'linux' ? null : true, 'renderer sandbox')
  assert.deepEqual(errors, [], 'renderer errors')
} finally {
  // Clean up even if launch fails or close hangs. Windows may hold files briefly.
  try {
    await closeMechbay(app)
  } finally {
    if (!keepProfile)
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
