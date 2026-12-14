/** End-to-end keyboard and review check. Use a fresh sandbox, no installed agents. */
import assert from 'node:assert/strict'
import { rmSync, mkdirSync } from 'node:fs'
import type { ElectronApplication, Locator } from 'playwright-core'
import { prepareProfile, launchMechbay, closeMechbay } from './lib/launch-mechbay.ts'

const profile = prepareProfile()
const folder = 'artifacts/flight'
mkdirSync(folder, { recursive: true })
let app: ElectronApplication | undefined
try {
  const launched = await launchMechbay({ demo: true, scale: 1, size: '1600x1000', profile })
  app = launched.app
  const { page, errors } = launched
  const button = (name: string): Locator => page.getByRole('button', { name, exact: true })
  const shoot = async (name: string): Promise<void> => {
    await page.waitForTimeout(500)
    await page.screenshot({ path: folder + '/' + name + '.png' })
  }
  await page.locator('[data-boot="revealed"]').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(1200)
  await page.mouse.move(1, 1)
  await shoot('bay')
  await page.keyboard.press('2')
  await page.keyboard.press('Control+n')
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  await prompt.waitFor({ timeout: 6000 })
  await prompt.fill('Keep 12345 in this draft.')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  const search = page.getByRole('combobox', { name: 'Search commands' })
  await search.fill('atlas research')
  await shoot('palette')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  const objective = 'Check the reactor telemetry and document the calibration.'
  await prompt.fill(objective)
  await shoot('brief')
  const count = (): Promise<number> =>
    page.evaluate(async () => (await window.mechbay.getState()).deployments.length)
  assert.equal(await count(), 0, 'navigation or cancelling never dispatches')
  await page.keyboard.press('Control+Enter')
  await page.getByRole('log').waitFor()
  await shoot('channel')
  await button('Review mission').waitFor({ timeout: 90000 })
  assert.equal(await count(), 1)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await button('Review mission').click()
  await page.getByRole('region', { name: /Diff for/ }).waitFor()
  await page.locator('.diff-line-add').first().waitFor()
  await shoot('debrief')
  await button('Edit and retry').click()
  assert.equal(await prompt.inputValue(), objective)
  await page.keyboard.press('Escape')
  assert.equal(await count(), 1, 'retry is only a draft')
  await page.locator('.inbox-indicator').click()
  await button('Review mission: Atlas-Prime').click()
  await page.keyboard.press('Escape')
  await shoot('inbox')
  await button('Review mission: Atlas-Prime').click()
  await button('Mark reviewed').click()
  await page.getByText('All caught up.').waitFor()
  await page.reload()
  await page.locator('[data-boot="revealed"]').waitFor()
  await page.waitForTimeout(1100)
  assert.equal(await page.locator('.inbox-indicator b').innerText(), '0')
  await button('Review mission: Atlas-Prime').click()
  await button('Return to inbox').click()
  await button('Review mission: Atlas-Prime').click()
  await button('View log').click()
  await page.getByRole('log').waitFor()
  await button('Fleet log ↗').click()
  await button('OPERATIONS').click()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1100, 700)
  )
  await shoot('compact')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  // First use with no linked folders. Only the native picker is simulated.
  const sample = await page.evaluate(async () => {
    const state = await window.mechbay.getState()
    const project = state.facilities.find((f) => f.path)!
    const removed = await window.mechbay.facilityRemove(project.id)
    if (!removed.ok) throw Error(removed.error)
    return project.path
  })
  const link = button('Link a project')
  await link.waitFor()
  await app.evaluate(({ dialog }, samplePath) => {
    let cancelled = true
    dialog.showOpenDialog = async () => {
      const canceled = cancelled
      cancelled = false
      return { canceled, filePaths: canceled ? [] : [samplePath] }
    }
  }, sample)
  await link.click()
  await page.waitForTimeout(300)
  assert.equal(await link.isVisible(), true)
  await page.keyboard.press('Control+n')
  await button('Prepare deployment').waitFor({ timeout: 6000 })
  await page.locator('#dispatch-target').focus()
  await page.keyboard.press('Control+n')
  await prompt.waitFor({ timeout: 6000 })
  assert.equal(await page.locator('#dispatch-target').getAttribute('title'), sample)
  assert.equal(await count(), 1, 'linking a project never dispatches')
  await page.keyboard.press('Escape')
  assert.deepEqual(errors, [])
  console.log('Keyboard dispatch, manual review, retry, persistence and history passed.')
} finally {
  await closeMechbay(app)
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
