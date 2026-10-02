// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CompanionPanel } from '../../src/renderer/src/components/CompanionPanel'
import type { Companion } from '../../src/shared/types'

const configureCompanion = vi.fn(async () => ({ ok: true as const, cliAvailable: true }))

beforeEach(() => {
  configureCompanion.mockClear()
  Object.assign(window, { mechbay: { configureCompanion } })
})
afterEach(cleanup)

const atlas = {
  id: 'atlas',
  name: 'Atlas',
  family: 'claude',
  mechClass: 'scout',
  autonomy: 'read',
  cliAvailable: true,
  homeTile: { x: 2, y: 3 }
} as unknown as Companion

function pickRuntime(value: string): void {
  render(<CompanionPanel companion={atlas} deployments={[]} facilities={[]} />)
  fireEvent.change(screen.getByLabelText('Agent runtime'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))
}

describe('mech panel runtime switch', () => {
  it('asks before a switch raises a Read only mech to Full, and sends the confirmed level', async () => {
    pickRuntime('gemini')

    const alert = screen.getByRole('alert', { name: 'Confirm runtime switch' })
    expect(alert.textContent).toContain('On GEMINI CLI, this mech runs at Full')
    expect(configureCompanion).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'SWITCH ANYWAY' }))
    await waitFor(() =>
      expect(configureCompanion).toHaveBeenCalledWith({
        companionId: 'atlas',
        runtime: 'gemini',
        model: undefined,
        acceptAutonomy: 'full'
      })
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('CANCEL leaves the mech alone', () => {
    pickRuntime('hermes')
    expect(screen.getByRole('alert').textContent).toContain(
      'MechBay cannot limit what this mech does'
    )

    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(configureCompanion).not.toHaveBeenCalled()
  })

  it('drops a pending confirmation when the runtime choice changes', () => {
    pickRuntime('gemini')
    fireEvent.change(screen.getByLabelText('Agent runtime'), { target: { value: 'codex' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(configureCompanion).not.toHaveBeenCalled()
  })

  it('switches without asking when the level does not go up', async () => {
    pickRuntime('codex')
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() =>
      expect(configureCompanion).toHaveBeenCalledWith({
        companionId: 'atlas',
        runtime: 'codex',
        model: undefined
      })
    )
  })
})
