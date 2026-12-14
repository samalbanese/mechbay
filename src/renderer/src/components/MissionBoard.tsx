import { reviewInbox } from '../review'
import { useEffect, useState } from 'react'
import type { AppState } from '../../../shared/types'
import { boardOrder, isOpen } from '../../../shared/mission-queue'
import {
  canDispatch,
  currentMission,
  isActiveMission,
  missionDuration,
  missionStatusLabel,
  noun
} from '../operations'
import { inFilter, missionNames, missionMatches, type MissionFilter } from '../flight'
import { RecallButton } from './RecallButton'
import { CREW, RUNTIME_NAMES } from '../crew'

export function MissionBoard({
  state,
  selectedId,
  targetId,
  demo,
  reviewed,
  filter,
  onFilter,
  onTarget,
  onSelect,
  onDeploy,
  onReview,
  onFacility,
  onJournal,
  onLog,
  onSetup,
  onLinkProject
}: {
  state: AppState
  selectedId: string | null
  targetId: string
  demo: boolean
  reviewed: ReadonlySet<string>
  filter: MissionFilter
  onFilter: (value: MissionFilter) => void
  onTarget: (id: string) => void
  onSelect: (id: string) => void
  onDeploy: (companionId: string, facilityId: string) => void
  onReview: (id: string) => void
  onFacility: (id: string) => void
  onJournal: () => void
  onLog: (id: string) => void
  onSetup: () => void
  onLinkProject: () => void
}): React.JSX.Element {
  const linked = state.facilities.filter((f) => f.path)
  const [now, setNow] = useState(() => Date.now())
  const [query, setQuery] = useState('')
  const hasActiveMission = state.deployments.some(isActiveMission)
  const companion = state.companions.find((c) => c.id === selectedId) ?? state.companions[0]
  const target = linked.find((f) => f.id === targetId) ?? linked[0]
  const current = companion && currentMission(companion.id, state.deployments)
  const rows =
    filter === 'Review' ? reviewInbox(state.deployments, reviewed) : boardOrder(state.deployments)
  const missions = rows.filter(
    (d) => inFilter(d, filter, reviewed) && missionMatches(state, d, query)
  )
  const filters: MissionFilter[] = ['All', 'Live', 'Review', 'Failed']

  useEffect(() => {
    if (!hasActiveMission) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [hasActiveMission])

  return (
    <div className="operations-scroll">
      <section className="dispatch-panel">
        <div className="section-caption">
          <span>Dispatch</span>
          <button className="bare" onClick={onJournal}>
            Mech profile ↗
          </button>
        </div>
        {companion && (
          <div className="dispatch-profile">
            <div className="dispatch-art">
              <img src={CREW[companion.mechClass].image} alt="" />
            </div>
            <div className="profile-info">
              <label htmlFor="dispatch-mech" className="sr-only">
                Assigned mech
              </label>
              <select
                id="dispatch-mech"
                value={companion.id}
                onChange={(e) => onSelect(e.target.value)}
              >
                {state.companions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <div>
                {RUNTIME_NAMES[companion.runtime ?? companion.family]} <span> / </span>
                <b className={current ? 'engaged' : companion.cliAvailable ? 'ready' : 'offline'}>
                  {current
                    ? missionStatusLabel(current, state.deployments, { short: true })
                    : companion.cliAvailable
                      ? 'Ready'
                      : 'Setup needed'}
                </b>
              </div>
            </div>
          </div>
        )}
        <label className="field-label" htmlFor="dispatch-target">
          Project
        </label>
        <select
          id="dispatch-target"
          value={target?.id ?? ''}
          title={target?.path}
          onChange={(e) => onTarget(e.target.value)}
          disabled={!linked.length}
        >
          {!linked.length && <option value="">Choose a project folder to begin</option>}
          {linked.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name} · {f.path.split(/[\\/]/).filter(Boolean).at(-1)}
            </option>
          ))}
        </select>
        {current ? (
          <button className="primary-action dispatch-button" onClick={() => onLog(current.id)}>
            Follow mission <span>↗</span>
          </button>
        ) : !target ? (
          <button className="primary-action dispatch-button" onClick={onLinkProject}>
            Link a project <kbd aria-hidden="true">Ctrl N</kbd>
          </button>
        ) : companion && !canDispatch(companion, state.deployments) ? (
          <button className="primary-action dispatch-button" onClick={onSetup}>
            Configure runtime <span>↗</span>
          </button>
        ) : (
          <button
            className="primary-action dispatch-button"
            disabled={!companion}
            onClick={() => onDeploy(companion.id, target.id)}
          >
            Prepare deployment <kbd aria-hidden="true">Ctrl N</kbd>
          </button>
        )}
        {demo && <p className="sim-note">Simulated agents · Real edits in the selected folder</p>}
      </section>
      <section className="mission-section" aria-label="Mission history">
        <div className="section-caption">
          <span>Mission board</span>
          <span>
            {state.deployments.length} {noun(state.deployments.length, 'run')}
          </span>
        </div>
        {state.deployments.length === 0 ? (
          <div className="standby">
            <svg
              viewBox="0 0 48 48"
              width="44"
              height="44"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
            >
              <circle cx="24" cy="24" r="18" />
              <circle cx="24" cy="24" r="10" />
              <path
                d="M24 0v48M0 24h48M24 24L38 10A20 20 0 0 0 24 4Z"
                fill="currentColor"
                fillOpacity=".15"
              />
              <circle cx="15" cy="18" r="2" fill="currentColor" />
            </svg>
            <div>
              <strong>No missions yet</strong>
              <p>
                {linked.length
                  ? 'Prepare a deployment or drag a mech onto a linked building.'
                  : 'Link a folder, then pick a ready mech.'}
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="mission-filters">
              {filters.map((f) => (
                <button key={f} aria-pressed={filter === f} onClick={() => onFilter(f)}>
                  {f}{' '}
                  <span>{state.deployments.filter((d) => inFilter(d, f, reviewed)).length}</span>
                </button>
              ))}
            </div>
            <input
              className="mission-search"
              type="search"
              aria-label="Find a mission"
              placeholder="Search tasks, projects or files…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {missions.length === 0 && (
              <p className="board-empty">
                {query
                  ? 'No matching missions.'
                  : filter === 'Review'
                    ? 'All caught up.'
                    : 'No missions in this view.'}
              </p>
            )}
            {missions.map((d) => {
              const { mech, project } = missionNames(state, d)
              const live = isOpen(d.status)
              const reviewedRun = reviewed.has(d.id)
              return (
                <div className="mission-row-wrap" key={d.id}>
                  <button
                    className={'mission-row status-' + d.status}
                    onClick={() => (live ? onLog(d.id) : onReview(d.id))}
                    aria-label={(live ? 'View mission log: ' : 'Review mission: ') + mech}
                  >
                    <div className="mission-row-top">
                      <strong>{mech}</strong>
                      <span className="mission-state">
                        <i /> {missionStatusLabel(d, state.deployments)}
                      </span>
                    </div>
                    <span className="mission-objective">{d.taskPrompt}</span>
                    <div className="mission-meta">
                      <span title={project}>{project}</span>
                      <time dateTime={new Date(d.startedAt).toISOString()}>
                        {new Date(d.startedAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit'
                        })}
                      </time>
                      <span>{missionDuration(d, now)}</span>
                    </div>
                    {Boolean(d.permissionDenials?.length) && (
                      <div className="failure-note">Agent reported blocked actions</div>
                    )}
                    {d.status === 'failed' && d.summary && (
                      <div className="failure-note">{d.summary}</div>
                    )}
                    <div className="mission-delta">
                      {d.diffStats && (
                        <>
                          {d.diffStats.filesChanged} {noun(d.diffStats.filesChanged, 'file')}{' '}
                          <span>+{d.diffStats.insertions}</span> <em>−{d.diffStats.deletions}</em>
                        </>
                      )}
                      <b>
                        {live
                          ? 'Follow log'
                          : reviewedRun
                            ? 'Reopen report'
                            : d.status === 'failed'
                              ? 'Inspect failure'
                              : 'Review mission'}{' '}
                        →
                      </b>
                    </div>
                  </button>
                  {live && <RecallButton deployment={d} />}
                </div>
              )
            })}
          </>
        )}
      </section>
      <section className="facility-section" aria-label="Project facilities">
        <div className="section-caption">
          <span>Project facilities</span>
          <span>{linked.length} linked</span>
        </div>
        {[...state.facilities]
          .sort((a, b) => Number(Boolean(b.path)) - Number(Boolean(a.path)))
          .map((f) => (
            <button
              className="facility-row"
              key={f.id}
              title={f.path || undefined}
              onClick={() => onFacility(f.id)}
            >
              <span className="facility-index">
                {String(state.facilities.indexOf(f) + 1).padStart(2, '0')}
              </span>
              <span>{f.name}</span>
              <span className={f.path ? 'linked-label' : 'unlinked-label'}>
                {f.path ? 'Browse ↗' : 'Link +'}
              </span>
            </button>
          ))}
      </section>
    </div>
  )
}
