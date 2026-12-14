import type { EffectiveAutonomy } from '../../../shared/autonomy'
import { colors, type, fontSize } from '../theme'

/**
 * Asks before a runtime switch that would let a mech's missions do more than
 * today (Read only on Claude runs at Full on Gemini). Mech Settings and the
 * mech side panel both show it; the main process refuses such a switch
 * unless it carries the confirmed level.
 */
export function RuntimeRaiseConfirm({
  raised,
  runtimeLabel,
  pending,
  onConfirm,
  onCancel
}: {
  raised: EffectiveAutonomy
  runtimeLabel: string
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element {
  return (
    <div role="alert" aria-label="Confirm runtime switch" style={confirmStyle}>
      {/* ui-smells-allow US2: queued missions also inherit this setting */}
      <p style={confirmTextStyle}>
        {raised === 'unenforced'
          ? `${runtimeLabel} controls its own permissions, so MechBay cannot limit what this mech does.`
          : `On ${runtimeLabel}, this mech runs at Full: it can change files and run any command without asking.`}{' '}
        Missions already waiting in the queue will run this way too.
      </p>
      <span style={buttonRowStyle}>
        <button type="button" style={switchButtonStyle} disabled={pending} onClick={onConfirm}>
          Switch anyway
        </button>
        <button type="button" style={cancelButtonStyle} disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </span>
    </div>
  )
}

const confirmStyle: React.CSSProperties = {
  display: 'grid',
  gap: 8,
  padding: '8px 10px',
  border: `1px solid ${colors.statusFailedLight}`,
  background: 'rgba(255, 107, 107, 0.08)'
}
const confirmTextStyle: React.CSSProperties = {
  margin: 0,
  color: colors.textPrimary,
  fontSize: fontSize.small,
  lineHeight: 1.5
}
const buttonRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6
}
const baseButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid',
  fontFamily: type.mono,
  fontSize: fontSize.label,
  fontWeight: 800,
  padding: '5px 10px',
  cursor: 'pointer'
}
const switchButtonStyle: React.CSSProperties = {
  ...baseButtonStyle,
  borderColor: colors.statusFailedLight,
  color: colors.statusFailedLight
}
const cancelButtonStyle: React.CSSProperties = {
  ...baseButtonStyle,
  borderColor: colors.textMuted,
  color: colors.textSecondary
}
