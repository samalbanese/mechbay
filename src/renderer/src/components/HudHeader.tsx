import type { AppState } from '../../../shared/types'
import { lanceHeat } from '../cockpit'
import { concurrencyCap } from '../../../shared/mission-queue'

/**
 * Cockpit-style heat gauge for the lance: one segment per concurrency slot,
 * lit per active mission, running hot when every slot is taken.
 */
function LanceGauge({ state }: { state: AppState | null }): React.JSX.Element {
  const heat = state ? lanceHeat(state) : null
  const cap = heat?.cap ?? concurrencyCap(state?.settings.concurrencyCap)
  const active = heat?.active ?? 0
  return (
    <span
      className={`lance-gauge band-${heat?.band ?? 'cool'}`}
      role="meter"
      aria-label={`Lance heat: ${active} of ${cap} slots active${heat?.queued ? `, ${heat.queued} queued` : ''}`}
      aria-valuemin={0}
      aria-valuemax={cap}
      aria-valuenow={active}
    >
      <span className="lance-gauge-label">HEAT</span>
      <span className="lance-gauge-cells" aria-hidden="true">
        {Array.from({ length: cap }, (_, i) => (
          <i key={i} className={i < active ? 'is-lit' : ''} />
        ))}
      </span>
      <span aria-hidden="true">
        {active} OF {cap} ACTIVE
        {heat?.queued ? ` +${heat.queued}Q` : ''}
      </span>
    </span>
  )
}

export function HudHeader({
  state,
  demo,
  notSaving,
  onCommand,
  onInbox,
  reviewCount,
  onBulkImportClick,
  onSettingsClick
}: {
  state: AppState | null
  demo: boolean
  /** The saved bay is read-only or its last write failed. */
  notSaving?: boolean
  onCommand: () => void
  reviewCount: number
  onInbox: () => void
  onBulkImportClick: () => void
  onSettingsClick: () => void
}): React.JSX.Element {
  return (
    <header className="command-header">
      <div className="brand-lockup">
        <svg className="brand-mark" viewBox="0 0 40 44" fill="none" aria-hidden="true">
          <path d="M20 2 37 12v20L20 42 3 32V12Z" stroke="currentColor" strokeWidth="2" />
          <path d="M11 29V16l9 8 9-8v13M20 24v11" stroke="currentColor" strokeWidth="3" />
          <path d="m14 10 6-3 6 3" stroke="currentColor" />
        </svg>
        <div>
          <h1>
            MECH<span>BAY</span>
          </h1>
        </div>
      </div>
      <div className="command-state">
        {/* Status words appear only for an exception; the normal local bay shows none. */}
        {demo && (
          <>
            <span className="status-dot" />
            <span className="simulation-label">SIMULATION</span>
            <span className="header-separator">/</span>
          </>
        )}
        {notSaving && (
          <>
            <span
              className="not-saving"
              title="MechBay is not saving your bay right now. Changes may be lost when it closes."
            >
              NOT SAVING
            </span>
            <span className="header-separator">/</span>
          </>
        )}
        <LanceGauge state={state} />
      </div>
      <button className="command-launch" onClick={onCommand} aria-label="Search commands">
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" />
          <path d="m12 12 6 6" />
        </svg>
        <span>Find or dispatch</span>
        <kbd>Ctrl K</kbd>
      </button>
      <nav aria-label="Bay configuration">
        <button
          className="inbox-indicator"
          onClick={onInbox}
          data-unread={reviewCount > 0}
          aria-live="polite"
        >
          Review <b>{reviewCount}</b>
        </button>
        <button className="secondary-action" onClick={onBulkImportClick}>
          + Import projects
        </button>
        <button className="secondary-action settings-action" onClick={onSettingsClick}>
          Settings
        </button>
      </nav>
    </header>
  )
}
