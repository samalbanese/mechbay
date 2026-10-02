// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StateRecoveryModal } from '../../src/renderer/src/components/StateRecoveryModal'

afterEach(cleanup)

describe('StateRecoveryModal', () => {
  it('explains a save failure with retry and recovery steps', () => {
    render(
      <StateRecoveryModal
        health={{ ok: true, writeError: 'EPERM', notice: 'Old file kept.', freshBay: true }}
        onDismiss={() => {}}
      />
    )
    expect(screen.getByRole('alertdialog', { name: "MechBay can't save right now" })).toBeTruthy()
    expect(screen.getByText(/could not save your bay \(EPERM\)/)).toBeTruthy()
    expect(screen.getByText(/It will keep trying/)).toBeTruthy()
    expect(screen.getByText(/check the disk has free space/)).toBeTruthy()
    // The loading notice it arrived with is not lost behind the save problem.
    expect(screen.getByText(/Old file kept\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'OK' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('\u2014')
  })
  it('explains a refused newer save and continues without saving', () => {
    const onDismiss = vi.fn()
    render(
      <StateRecoveryModal
        health={{
          ok: false,
          reason: 'newer-version',
          message: 'This saved bay was written by a newer version of MechBay.',
          statePath: 'C:\\Users\\pilot\\AppData\\Roaming\\mechbay\\mechbay-state.json'
        }}
        onDismiss={onDismiss}
      />
    )
    expect(screen.getByRole('alertdialog', { name: 'Saved by a newer MechBay' })).toBeTruthy()
    expect(screen.getByText(/mechbay-state\.json/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue without saving' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('shows a one-time notice with a plain OK', () => {
    render(
      <StateRecoveryModal
        health={{ ok: true, notice: 'MechBay started a fresh one.', freshBay: true }}
        onDismiss={() => {}}
      />
    )
    expect(screen.getByRole('alertdialog', { name: 'Started a fresh bay' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'OK' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('\u2014')
  })

  it('does not call an upgraded bay a fresh one', () => {
    render(
      <StateRecoveryModal
        health={{
          ok: true,
          notice: 'MechBay could not move some mission logs out of your old save.'
        }}
        onDismiss={() => {}}
      />
    )
    expect(screen.getByRole('alertdialog', { name: 'Upgraded your saved bay' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('fresh')
  })
})
