// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import type { MechbayBridge } from '../../src/shared/bridge'
import type { AppState, StateHealth } from '../../src/shared/types'
import App from '../../src/renderer/src/App'

vi.mock('phaser', () => ({
  default: {
    AUTO: 0,
    Scale: { FIT: 0, CENTER_BOTH: 0 },
    Game: class {
      destroy = vi.fn<() => void>()
    }
  }
}))
vi.mock('../../src/renderer/src/game/BayScene', () => ({
  BayScene: class {
    setState = vi.fn<() => void>()
  }
}))
vi.mock('../../src/renderer/src/audio/sfx', () => ({
  sfx: { setEnabled: vi.fn(), setVolume: vi.fn(), startLoop: vi.fn() }
}))
vi.mock('../../src/renderer/src/components/BootSplash', () => ({ BootSplash: () => null }))
vi.mock('../../src/renderer/src/components/CockpitHud', () => ({ CockpitHud: () => null }))
vi.mock('../../src/renderer/src/components/CommsFeed', () => ({ CommsFeed: () => null }))
vi.mock('../../src/renderer/src/components/TabInk', () => ({ TabInk: () => null }))

const state: AppState = {
  version: 3,
  companions: [],
  facilities: [],
  deployments: [],
  settings: { projectsDir: '', concurrencyCap: 3, ignoredMarkers: [], crtOverlay: false }
}

describe('saved bay health in App', () => {
  let emitHealth: (health: StateHealth) => void
  let initialHealth: Extract<StateHealth, { ok: true }>
  let offHealth: ReturnType<typeof vi.fn<() => void>>

  beforeEach(() => {
    initialHealth = { ok: true }
    offHealth = vi.fn()
    const bridge = {
      getState: async () => state,
      getStateHealth: async () => initialHealth,
      getAppMode: async () => ({ demo: false }),
      onStateChange: () => () => {},
      onStateHealthChange: (cb: (health: StateHealth) => void) => {
        emitHealth = cb
        return offHealth
      },
      onRecoveryZombies: () => () => {},
      logs: { subscribe: () => () => {}, history: async () => [] }
    } satisfies Partial<MechbayBridge>
    window.mechbay = bridge as unknown as MechbayBridge
  })
  afterEach(cleanup)

  it('shows a failed startup save in the badge and modal', async () => {
    initialHealth = { ok: true, writeError: 'EPERM' }
    render(<App />)
    expect(
      await screen.findByRole('alertdialog', { name: "MechBay can't save right now" })
    ).toBeTruthy()
    expect(screen.getByText('NOT SAVING')).toBeTruthy()
  })

  it('shows the first write failure after a dismissed notice, clears on success, and does not reopen', async () => {
    initialHealth = { ok: true, notice: 'Old file kept.', freshBay: true }
    const view = render(<App />)
    await screen.findByRole('alertdialog', { name: 'Started a fresh bay' })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    act(() => emitHealth({ ...initialHealth, writeError: 'ENOSPC' }))
    expect(screen.getByText('NOT SAVING')).toBeTruthy()
    expect(screen.getByRole('alertdialog', { name: "MechBay can't save right now" })).toBeTruthy()
    act(() => emitHealth(initialHealth))
    expect(screen.queryByText('NOT SAVING')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    act(() => emitHealth({ ...initialHealth, writeError: 'EPERM' }))
    expect(screen.getByText('NOT SAVING')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    view.unmount()
    expect(offHealth).toHaveBeenCalledOnce()
  })

  it('keeps an unread loading notice on screen when the save recovers', async () => {
    initialHealth = { ok: true, notice: 'Old file kept.', freshBay: true }
    render(<App />)
    act(() => emitHealth({ ...initialHealth, writeError: 'ENOSPC' }))
    await screen.findByRole('alertdialog', { name: "MechBay can't save right now" })
    // The save works again before the player clicked OK.
    act(() => emitHealth(initialHealth))
    expect(screen.queryByText('NOT SAVING')).toBeNull()
    expect(screen.getByRole('alertdialog', { name: 'Started a fresh bay' })).toBeTruthy()
    expect(screen.getByText(/Old file kept\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('counts an acknowledged save failure as reading the notice it showed', async () => {
    initialHealth = { ok: true, notice: 'Old file kept.', writeError: 'EPERM' }
    render(<App />)
    await screen.findByRole('alertdialog', { name: "MechBay can't save right now" })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    act(() => emitHealth({ ok: true, notice: 'Old file kept.' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('keeps a newer health event when the initial health request finishes late', async () => {
    let resolveHealth!: (health: StateHealth) => void
    window.mechbay.getStateHealth = () =>
      new Promise((resolve) => {
        resolveHealth = resolve
      })
    render(<App />)
    act(() => emitHealth({ ok: true, writeError: 'EPERM' }))
    await act(async () => resolveHealth({ ok: true }))
    await waitFor(() => expect(screen.getByText('NOT SAVING')).toBeTruthy())
  })

  it('ignores health responses from a cleaned-up StrictMode subscription', async () => {
    const resolveHealth: ((health: StateHealth) => void)[] = []
    window.mechbay.getStateHealth = () => new Promise((resolve) => resolveHealth.push(resolve))
    render(
      <StrictMode>
        <App />
      </StrictMode>
    )
    expect(resolveHealth).toHaveLength(2)
    act(() => emitHealth({ ok: true, writeError: 'EPERM' }))
    await act(async () => resolveHealth.forEach((resolve) => resolve({ ok: true })))
    expect(screen.getByText('NOT SAVING')).toBeTruthy()
  })
})
