import { useEffect, useState } from 'react'
import type { AppState, LogChunk } from '../../../shared/types'
import { isOpen } from '../../../shared/mission-queue'
import { missionNames } from '../flight'
import { missionStatusLabel } from '../operations'
import { mergeLogChunks } from '../mission-logs'
import { LogPane } from './LogPane'

/** Remount by mission ID. A busy fleet cannot push this channel out of the shared log buffer. */
export function MissionChannel({
  state,
  id,
  recent,
  onReview,
  onFleet
}: {
  state: AppState
  id: string
  recent: LogChunk[]
  onReview: () => void
  onFleet: () => void
}): React.JSX.Element {
  const [lines, setLines] = useState(() => recent.filter((entry) => entry.deploymentId === id))
  const [history, setHistory] = useState<'loading' | 'loaded' | 'error'>('loading')
  useEffect(() => {
    let live = true
    const receive = (entries: LogChunk[]): void => {
      if (live)
        setLines((old) =>
          mergeLogChunks(
            old,
            entries.filter((entry) => entry.deploymentId === id)
          )
        )
    }
    const off = window.mechbay.logs.subscribe(receive)
    void window.mechbay.logs
      .history(id)
      .then((entries) => {
        if (live) {
          receive(entries)
          setHistory('loaded')
        }
      })
      .catch(() => {
        if (live) setHistory('error')
      })
    return () => {
      live = false
      off()
    }
  }, [id])
  const d = state.deployments.find((item) => item.id === id)
  if (!d)
    return (
      <button className="secondary-action" onClick={onFleet}>
        Mission archived · Return to fleet log
      </button>
    )
  const { mech, project } = missionNames(state, d)
  const open = isOpen(d.status)
  return (
    <>
      <section className="channel-info">
        <div className="section-caption">
          <span>{missionStatusLabel(d, state.deployments)}</span>
          <button className="bare" onClick={onFleet}>
            Fleet log ↗
          </button>
        </div>
        <strong>
          {mech} → {project}
        </strong>
        <p title={d.taskPrompt}>{d.taskPrompt}</p>
        {!open && (
          <button className="primary-action" onClick={onReview}>
            Review mission
          </button>
        )}
        {history === 'error' && (
          <p role="alert">Saved log unavailable. New output will still appear here.</p>
        )}
      </section>
      <LogPane
        logs={lines}
        deployments={[{ id, companionName: mech, startedAt: d.startedAt }]}
        openMissions={open ? [{ deployment: d, companionName: mech }] : []}
        emptyMessage={
          history === 'loading'
            ? 'Loading mission log…'
            : open
              ? d.status === 'queued'
                ? 'Waiting for an open slot.'
                : 'Waiting for agent output.'
              : 'No output saved for this mission.'
        }
      />
    </>
  )
}
