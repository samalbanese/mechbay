import { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import Phaser from 'phaser'
import type { AppState, Deployment, StateHealth } from '../../shared/types'
import { ipcErrorMessage } from '../../shared/bridge-errors'
import { reviewInbox, sharedFiles, projectIds } from './review'
import { isOpen } from '../../shared/mission-queue'
import { BayScene } from './game/BayScene'
import { gameSizeFor } from './game/render-resolution'
import { bus } from './bus'
import { DeployModal } from './components/DeployModal'
import { CrashRecoveryModal } from './components/CrashRecoveryModal'
import { StateRecoveryModal } from './components/StateRecoveryModal'
import { DebriefModal } from './components/DebriefModal'
import { FileBrowser } from './components/FileBrowser'
import { JournalTab } from './components/JournalTab'
import { BulkImportModal } from './components/BulkImportModal'
import { LogPane } from './components/LogPane'
import { CompanionPanel } from './components/CompanionPanel'
import { HudHeader } from './components/HudHeader'
import { HudFooter } from './components/HudFooter'
import { SettingsModal } from './components/SettingsModal'
import { BootSplash } from './components/BootSplash'
import { CrtOverlay } from './components/CrtOverlay'
import { CrewRoster } from './components/CrewRoster'
import { CockpitHud } from './components/CockpitHud'
import { CommsFeed } from './components/CommsFeed'
import { TabInk } from './components/TabInk'
import { TelemetryStrip } from './components/TelemetryStrip'
import { MissionBoard } from './components/MissionBoard'
import { CommandPalette } from './components/CommandPalette'
import { MissionChannel } from './components/MissionChannel'
import { commandsFor, loadReviewed, type MissionFilter, type Command, type Brief } from './flight'
import {
  canDispatch,
  currentMission,
  fleetTelemetry,
  isActiveMission,
  STATUS_LABELS
} from './operations'
import { colors, type } from './theme'
import { useMissionLogs } from './mission-logs'
import { sfx } from './audio/sfx'
import { resolveSoundSettings } from '../../shared/sound-settings'

type SidebarTab = 'operations' | 'log' | 'files' | 'journal'

const reviewKeys = { demo: 'mechbay.reviewed.demo', local: 'mechbay.reviewed.local' }

function App(): React.JSX.Element {
  const [state, setState] = useState<AppState | null>(null)
  const [selectedCompanionId, setSelectedCompanionId] = useState<string | null>(null)
  const [pendingDeploy, setPendingDeploy] = useState<Brief | null>(null)
  const [targetId, setTargetId] = useState('')
  const [commandOpen, setCommandOpen] = useState(false)
  const [channelId, setChannelId] = useState<string | null>(null)
  const [inboxVisit, setInboxVisit] = useState(0)
  const [filter, setFilter] = useState<MissionFilter>('All')
  const [reviewId, setReviewId] = useState<string | null>(null)
  const [indexes, setIndexes] = useState(() => ({
    demo: loadReviewed(reviewKeys.demo),
    local: loadReviewed(reviewKeys.local)
  }))
  const [indexError, setIndexError] = useState(false)
  const [recoveryZombies, setRecoveryZombies] = useState<Deployment[] | null>(null)
  const [stateHealth, setStateHealth] = useState<StateHealth | null>(null)
  // The loading notice (an upgrade, a fresh bay, a read-only bay) and the
  // save-failure warning are acknowledged separately: a save that recovers
  // must not hide a notice nobody has read. The warning opens at most once
  // per launch; the NOT SAVING chip covers any later failure.
  const [stateNoticeDismissed, setStateNoticeDismissed] = useState(false)
  const [writeWarning, setWriteWarning] = useState<'unseen' | 'showing' | 'done'>('unseen')
  const [browsingFacilityId, setBrowsingFacilityId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<SidebarTab>('operations')
  const [demo, setDemo] = useState(false)
  const [deploying, setDeploying] = useState(false)
  const [deployError, setDeployError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bulkImportOpen, setBulkImportOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const mode = demo ? 'demo' : 'local'
  const reviewed = indexes[mode]
  const [bootDone, setBootDone] = useState(false)
  const handleBootDone = useCallback(() => setBootDone(true), [])
  const dismissStateNotice = useCallback(() => {
    // The save warning also shows the loading notice, so OK covers both.
    setWriteWarning((w) => (w === 'showing' ? 'done' : w))
    setStateNoticeDismissed(true)
  }, [])
  const missionLogs = useMissionLogs(state?.deployments ?? [])
  // Flips as the splash starts fading, so the HUD's staggered reveal overlaps it.
  const [bootRevealed, setBootRevealed] = useState(false)
  const handleBootReveal = useCallback(() => setBootRevealed(true), [])

  const canvasParentRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<BayScene | null>(null)
  const gameRef = useRef<Phaser.Game | null>(null)

  const latestStateRef = useRef<AppState | null>(null)

  // Subscribe to IPC state (logs arrive through useMissionLogs)
  useEffect(() => {
    let active = true
    let healthChanged = false
    const receiveHealth = (health: StateHealth): void => {
      if (!active) return
      setStateHealth(health)
      const failing = health.ok && health.writeError !== undefined
      setWriteWarning((w) =>
        w === 'unseen' && failing ? 'showing' : w === 'showing' && !failing ? 'done' : w
      )
    }
    const offHealth = window.mechbay.onStateHealthChange((health) => {
      healthChanged = true
      receiveHealth(health)
    })
    window.mechbay
      .getState()
      .then((initialState) => {
        latestStateRef.current = initialState
        setState(initialState)
        setSelectedCompanionId(initialState.companions[0]?.id ?? null)
      })
      .catch((e) => setError(ipcErrorMessage(e)))
    void window.mechbay
      .getStateHealth()
      .then((health) => {
        if (!healthChanged) receiveHealth(health)
      })
      .catch((e) => console.error('[app] getStateHealth failed:', e))
    void window.mechbay
      .getAppMode()
      .then((mode) => setDemo(mode.demo))
      .catch((e) => console.error('[app] getAppMode failed:', e))
    const offState = window.mechbay.onStateChange((nextState) => {
      latestStateRef.current = nextState
      setState(nextState)
    })
    const offRecovery = window.mechbay.onRecoveryZombies((zombies) => setRecoveryZombies(zombies))
    return () => {
      active = false
      offState()
      offHealth()
      offRecovery()
    }
  }, [])

  // Mount Phaser once
  useEffect(() => {
    if (!canvasParentRef.current || gameRef.current) return
    const parent = canvasParentRef.current
    const scene = new BayScene()
    sceneRef.current = scene

    // Render the canvas at the window's true device-pixel resolution instead
    // of a fixed 1100×640 raster. On a maximized 4K window that fixed raster
    // was being CSS-upscaled ~3× by Scale.FIT, turning text and sprites to
    // mush. The game also takes the panel's own aspect ratio, so Scale.FIT
    // fills the panel: a 1100:640 canvas was letterboxed inside the wide
    // panel, and zooming in cut the deck off at the canvas edges. BayScene
    // derives its camera zoom from the game size (render-resolution.ts), so
    // the framing is unchanged, just sharp.
    const computeGameSize = (): { width: number; height: number } =>
      gameSizeFor(parent.clientWidth, parent.clientHeight, window.devicePixelRatio)
    const initialSize = computeGameSize()

    gameRef.current = new Phaser.Game({
      type: Phaser.AUTO,
      parent,
      transparent: true,
      // All sound is synthesized by audio/sfx.ts; Phaser's own audio system
      // would only hold an idle AudioContext open.
      audio: { noAudio: true },
      scene,
      scale: {
        mode: Phaser.Scale.FIT,
        autoCenter: Phaser.Scale.CENTER_BOTH,
        width: initialSize.width,
        height: initialSize.height
      }
    })

    // Re-render at native resolution when the window is resized/maximized.
    // Debounced to an animation frame so a drag-resize doesn't thrash the
    // WebGL backing store. setGameSize emits Phaser's RESIZE event, which
    // BayScene listens for to re-derive zoom and re-center the world.
    let resizeRaf = 0
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeRaf)
      resizeRaf = requestAnimationFrame(() => {
        const game = gameRef.current
        if (!game) return
        const size = computeGameSize()
        game.scale.setParentSize(parent.clientWidth, parent.clientHeight)
        game.scale.setGameSize(size.width, size.height)
      })
    })
    resizeObserver.observe(parent)
    // Automation hook: smoke scripts (Playwright-Electron) drive the scene
    // directly. Exposed only in demo mode, so a production renderer never
    // hands the Phaser scene to page scripts.
    void window.mechbay
      .getAppMode()
      .then(({ demo }) => {
        if (demo) (window as unknown as Record<string, unknown>).__mechbayScene = scene
      })
      .catch((error) => console.warn('[App] Could not resolve app mode:', error))

    const offDrop = (payload: { companionId: string; facilityId: string }): void => {
      setDeployError(null)
      setTargetId(payload.facilityId)
      setPendingDeploy(payload)
    }
    const offSelect = (payload: { companionId: string | null }): void => {
      setSelectedCompanionId(payload.companionId)
      // Keep mission preparation within reach; open the Journal explicitly.
      if (payload.companionId) {
        setActiveTab('operations')
      }
    }
    const offFacility = (payload: { facilityId: string }): void => {
      const facility = latestStateRef.current?.facilities.find(
        (candidate) => candidate.id === payload.facilityId
      )
      if (!facility) return
      if (facility.path) {
        setTargetId(facility.id)
        setBrowsingFacilityId(facility.id)
        setActiveTab('files')
        return
      }
      window.mechbay
        .linkFacility(facility.id)
        .then((linkedFacility) => {
          if (linkedFacility) {
            setTargetId(linkedFacility.id)
            setBrowsingFacilityId(linkedFacility.id)
            setActiveTab('files')
          }
        })
        .catch((e) => alert(`Could not link building: ${ipcErrorMessage(e)}`))
    }
    const offEmptyTile = (payload: { tile: { x: number; y: number } }): void => {
      window.mechbay
        .addFacilityFromPicker(payload.tile)
        .then((facility) => {
          if (facility) {
            setTargetId(facility.id)
            setBrowsingFacilityId(facility.id)
            setActiveTab('files')
          }
        })
        .catch((e) => alert(`Could not place building: ${ipcErrorMessage(e)}`))
    }
    const offFacilityRightClick = (payload: { facilityId: string }): void => {
      const facility = latestStateRef.current?.facilities.find(
        (candidate) => candidate.id === payload.facilityId
      )
      if (
        !facility ||
        !confirm(
          `Decommission «${facility.name}»? The building is removed from the bay; the project directory on disk is untouched.`
        )
      ) {
        return
      }
      window.mechbay
        .facilityRemove(facility.id)
        .then((result) => {
          if (!result.ok) {
            alert(result.error)
            return
          }
          setBrowsingFacilityId((current) => {
            if (current !== facility.id) return current
            setActiveTab('log')
            return null
          })
        })
        .catch((e) => alert(`Could not decommission building: ${ipcErrorMessage(e)}`))
    }
    bus.on('dropOnFacility', offDrop)
    bus.on('companionSelected', offSelect)
    bus.on('facilityClicked', offFacility)
    bus.on('facilityRightClicked', offFacilityRightClick)
    bus.on('emptyTileClicked', offEmptyTile)

    return () => {
      bus.off('dropOnFacility', offDrop)
      bus.off('companionSelected', offSelect)
      bus.off('facilityClicked', offFacility)
      bus.off('facilityRightClicked', offFacilityRightClick)
      bus.off('emptyTileClicked', offEmptyTile)
      resizeObserver.disconnect()
      cancelAnimationFrame(resizeRaf)
      gameRef.current?.destroy(true)
      gameRef.current = null
      sceneRef.current = null
    }
  }, [])

  // Push state into Phaser whenever it changes
  useEffect(() => {
    if (state) sceneRef.current?.setState(state)
  }, [state])

  // Mirror the sound settings into the synth engine. Keyed on primitives so
  // the frequent state broadcasts don't re-run it; the hangar room tone
  // starts once state has loaded (startLoop is idempotent per key).
  const stateLoaded = state !== null
  const sound = resolveSoundSettings(state?.settings ?? {})
  useEffect(() => {
    if (!stateLoaded) return
    sfx.setEnabled(sound.enabled)
    sfx.setVolume(sound.volume)
    sfx.startLoop('ambient', 'ambient')
  }, [stateLoaded, sound.enabled, sound.volume])

  // Hooks stay above conditional returns, including boot errors.
  const deploymentInfo = useMemo(() => {
    if (!state) return []
    const companionMap = new Map(state.companions.map((c) => [c.id, c]))
    return state.deployments.map((d) => ({
      id: d.id,
      companionName: companionMap.get(d.companionId)?.name ?? 'Unknown',
      startedAt: d.startedAt
    }))
  }, [state])

  // Queued and running missions, for the recall strip above the log.
  const openMissions = useMemo(() => {
    if (!state) return []
    const companionMap = new Map(state.companions.map((c) => [c.id, c]))
    return state.deployments
      .filter((d) => isOpen(d.status))
      .map((deployment) => ({
        deployment,
        companionName: companionMap.get(deployment.companionId)?.name ?? 'Unknown'
      }))
  }, [state])

  const selectCompanion = (id: string): void => {
    setSelectedCompanionId(id)
    sceneRef.current?.setSelectedCompanion(id)
  }

  const selectedCompanion = state?.companions.find((c) => c.id === selectedCompanionId) ?? null
  const debriefDeployment = state?.deployments.find((deployment) => deployment.id === reviewId)
  const debriefCompanion = state?.companions.find(
    (companion) => companion.id === debriefDeployment?.companionId
  )
  const debriefFacility = state?.facilities.find(
    (facility) => facility.id === debriefDeployment?.facilityId
  )
  const showWriteWarning =
    writeWarning === 'showing' && stateHealth?.ok === true && stateHealth.writeError !== undefined
  const unreadNotice =
    !stateNoticeDismissed &&
    stateHealth !== null &&
    (!stateHealth.ok || Boolean(stateHealth.notice))
  const showStateNotice = showWriteWarning || unreadNotice
  // Without the warning open, the dialog is about the notice alone.
  let noticeHealth = stateHealth
  if (stateHealth?.ok && !showWriteWarning && stateHealth.writeError !== undefined) {
    const { writeError: _writeError, ...notice } = stateHealth
    noticeHealth = notice
  }
  const otherModalOpen = Boolean(
    commandOpen ||
    pendingDeploy ||
    bulkImportOpen ||
    settingsOpen ||
    showStateNotice ||
    (recoveryZombies && recoveryZombies.length > 0)
  )

  const telemetry = state && fleetTelemetry(state)
  const target =
    state?.facilities.find((f) => f.path && f.id === targetId) ??
    state?.facilities.find((f) => f.path)
  const inbox = state ? reviewInbox(state.deployments, reviewed) : []
  const nextReview = inbox.find((d) => d.id !== reviewId)
  const activeMission =
    state &&
    (currentMission(selectedCompanionId ?? '', state.deployments) ??
      state.deployments.find(isActiveMission))
  const activeMech = state?.companions.find((c) => c.id === activeMission?.companionId)
  function follow(id: string | null): void {
    setReviewId(null)
    setChannelId(id)
    setActiveTab('log')
  }
  function prepare(brief: Brief): void {
    setReviewId(null)
    setDeployError(null)
    selectCompanion(brief.companionId)
    setTargetId(brief.facilityId)
    setPendingDeploy(brief)
  }
  async function linkFirstProject(): Promise<void> {
    if (!state || target) return
    const building =
      state.facilities.find((f) => f.facilityType === 'command-center') ?? state.facilities[0]
    try {
      // Only place a new building if the user has removed every starter building.
      const linked = building
        ? await window.mechbay.linkFacility(building.id)
        : await window.mechbay.addFacilityFromPicker({ x: 8, y: 6 })
      if (!linked) return
      setTargetId(linked.id)
      setActiveTab('operations')
    } catch (error) {
      alert('Could not link project. ' + ipcErrorMessage(error))
    }
  }
  function openInbox(): void {
    setActiveTab('operations')
    setFilter('Review')
    setInboxVisit((v) => v + 1)
  }
  function acknowledge(next = false, reopen = false): void {
    if (!state || !reviewId) return
    const ids = new Set(
      state.deployments
        .filter((d) => (d.id === reviewId ? !reopen : reviewed.has(d.id)))
        .map((d) => d.id)
    )
    setIndexes({ ...indexes, [mode]: ids })
    try {
      localStorage.setItem(reviewKeys[mode], JSON.stringify([...ids]))
      setIndexError(false)
    } catch {
      setIndexError(true)
    }
    setReviewId(next && nextReview ? nextReview.id : null)
  }
  function choose(command: Command): void {
    setCommandOpen(false)
    switch (command.kind) {
      case 'Prepare':
        return prepare(command.brief)
      case 'Select':
        selectCompanion(command.id)
        setActiveTab('operations')
        return
      case 'Link':
      case 'Browse':
        return bus.emit('facilityClicked', { facilityId: command.id })
      case 'Review':
        return setReviewId(command.id)
      case 'Log':
        return follow(command.id)
      case 'Open':
        switch (command.view) {
          case 'settings':
            return setSettingsOpen(true)
          case 'projects':
            return setBulkImportOpen(true)
          case 'recenter':
            return bus.emit('bayResetView')
          case 'inbox':
            return openInbox()
          case 'log':
            return follow(null)
          default:
            return setActiveTab(command.view)
        }
    }
  }
  useEffect(() => {
    if (!bootDone || !state || otherModalOpen || debriefDeployment || error) return
    const deployments = state.deployments
    function key(event: KeyboardEvent): void {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey
      )
        return
      const origin = event.target
      if (
        origin instanceof HTMLElement &&
        (origin.isContentEditable ||
          origin.closest('textarea,input,[role=dialog]') ||
          (origin.closest('select') && !event.ctrlKey && !event.metaKey))
      )
        return
      if (event.ctrlKey || event.metaKey) {
        if (event.key.toLowerCase() === 'k') {
          event.preventDefault()
          setCommandOpen(true)
        }
        if (event.key.toLowerCase() === 'n') {
          event.preventDefault()
          if (selectedCompanion && target && canDispatch(selectedCompanion, deployments)) {
            prepare({ companionId: selectedCompanion.id, facilityId: target.id })
          } else if (!target) void linkFirstProject()
          else setCommandOpen(true)
        }
        return
      }
      if (/^[1-5]$/.test(event.key)) {
        const mech = state?.companions[Number(event.key) - 1]
        if (mech) {
          event.preventDefault()
          selectCompanion(mech.id)
          setActiveTab('operations')
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  if (error) {
    return (
      <div style={shellStyle}>
        <h1>⚙ MECHBAY · BOOT ERROR</h1>
        <pre style={{ color: '#c44' }}>{error}</pre>
        {(state?.settings.crtOverlay ?? true) && <CrtOverlay />}
        {!bootDone && (
          <BootSplash
            key={state?.settings.reduceMotion ? 'reduced' : 'full'}
            reduceMotion={state?.settings.reduceMotion ?? false}
            onComplete={handleBootDone}
          />
        )}
      </div>
    )
  }

  return (
    <div
      className="command-shell"
      data-reduce-motion={state?.settings.reduceMotion ?? false}
      data-boot={bootDone || bootRevealed ? 'revealed' : 'pending'}
    >
      <HudHeader
        state={state}
        onCommand={() => setCommandOpen(true)}
        reviewCount={inbox.length}
        onInbox={openInbox}
        demo={demo}
        notSaving={
          stateHealth !== null && (!stateHealth.ok || stateHealth.writeError !== undefined)
        }
        onBulkImportClick={() => setBulkImportOpen(true)}
        onSettingsClick={() => setSettingsOpen(true)}
      />

      <main className="command-main">
        <section className="bay-sector" aria-label="Command bay">
          <div className="bay-viewport">
            <div className="field-title">
              <span className="eyebrow">
                <i className="status-dot" /> Bay 01
              </span>
              <h2>Orbital dock</h2>
              <button
                type="button"
                className="recenter"
                onClick={() => bus.emit('bayResetView')}
                aria-label="Recenter the isometric field view"
              >
                ⌖ Recenter
              </button>
            </div>
            <CockpitHud />
            <div
              ref={canvasParentRef}
              className="bay-canvas"
              aria-label="Interactive isometric bay. Use the crew and project controls for keyboard access."
            />
            <CommsFeed />
          </div>
          <div className="flight-strip">
            <div className="flight-summary">
              <span className="eyebrow">{activeMission ? 'On mission' : 'Crew roster'}</span>
              {activeMission ? (
                <button onClick={() => follow(activeMission.id)}>
                  {activeMech?.name} · {STATUS_LABELS[activeMission.status]} ↗
                </button>
              ) : (
                <span>Press 1 to 5 to select</span>
              )}
            </div>
            <TelemetryStrip telemetry={telemetry} />
          </div>
          <CrewRoster
            state={state}
            selectedId={selectedCompanionId}
            onSelect={(id) => {
              selectCompanion(id)
              setActiveTab('operations')
            }}
          />
        </section>

        {/* Sidebar */}
        <aside className="command-sidebar" aria-label="Mission control">
          {indexError && (
            <div role="alert" className="save-note">
              Review markers are only saved for this session.
            </div>
          )}
          <div className="sidebar-content">
            <div className="command-tabs" aria-label="Command views">
              <button
                type="button"
                className={activeTab === 'operations' ? 'active' : ''}
                aria-pressed={activeTab === 'operations'}
                onClick={() => setActiveTab('operations')}
              >
                OPERATIONS
              </button>
              <button
                type="button"
                className={activeTab === 'log' ? 'active' : ''}
                aria-pressed={activeTab === 'log'}
                onClick={() => setActiveTab('log')}
              >
                LIVE LOG
              </button>
              {browsingFacilityId && (
                <>
                  <button
                    type="button"
                    className={activeTab === 'files' ? 'active' : ''}
                    aria-pressed={activeTab === 'files'}
                    onClick={() => setActiveTab('files')}
                  >
                    FILES
                  </button>
                  <button
                    type="button"
                    className="tab-close"
                    onClick={() => {
                      setBrowsingFacilityId(null)
                      setActiveTab('log')
                    }}
                    title="Close file browser"
                  >
                    ×
                  </button>
                </>
              )}
              <button
                type="button"
                className={activeTab === 'journal' ? 'active' : ''}
                aria-pressed={activeTab === 'journal'}
                onClick={() => setActiveTab('journal')}
              >
                JOURNAL
              </button>
              <TabInk activeKey={`${activeTab}:${browsingFacilityId ?? ''}`} />
            </div>

            {activeTab === 'operations' && state && (
              <MissionBoard
                state={state}
                key={inboxVisit}
                selectedId={selectedCompanionId}
                targetId={target?.id ?? ''}
                onTarget={setTargetId}
                filter={filter}
                onFilter={setFilter}
                reviewed={reviewed}
                onSetup={() => setSettingsOpen(true)}
                onLinkProject={linkFirstProject}
                demo={demo}
                onSelect={selectCompanion}
                onDeploy={(companionId, facilityId) => prepare({ companionId, facilityId })}
                onReview={setReviewId}
                onFacility={(facilityId) => bus.emit('facilityClicked', { facilityId })}
                onJournal={() => setActiveTab('journal')}
                onLog={follow}
              />
            )}

            {activeTab === 'log' && channelId && state && (
              <MissionChannel
                key={channelId}
                id={channelId}
                recent={missionLogs}
                state={state}
                onReview={() => setReviewId(channelId)}
                onFleet={() => follow(null)}
              />
            )}
            {activeTab === 'log' && !channelId && (
              <LogPane
                logs={missionLogs}
                deployments={deploymentInfo}
                openMissions={openMissions}
              />
            )}

            {activeTab === 'files' &&
              browsingFacilityId &&
              state &&
              (() => {
                const facility = state.facilities.find((f) => f.id === browsingFacilityId)
                if (!facility)
                  return <div style={{ color: colors.textSecondary }}>Facility not found.</div>
                return (
                  <FileBrowser
                    key={`${facility.id}:${facility.path}`}
                    facilityPath={facility.path}
                    facilityName={facility.name}
                  />
                )
              })()}

            {activeTab === 'journal' && (
              <div className="journal-scroll">
                <CompanionPanel
                  companion={selectedCompanion}
                  deployments={state?.deployments ?? []}
                  facilities={state?.facilities ?? []}
                />
                <JournalTab key={selectedCompanionId ?? 'none'} companionId={selectedCompanionId} />
              </div>
            )}
          </div>
        </aside>
      </main>

      <HudFooter />
      {commandOpen && state && !showStateNotice && !recoveryZombies?.length && (
        <CommandPalette
          commands={commandsFor(state, selectedCompanionId, target?.id ?? '', reviewed)}
          onChoose={choose}
          onClose={() => setCommandOpen(false)}
        />
      )}

      {recoveryZombies && recoveryZombies.length > 0 && (
        <CrashRecoveryModal zombies={recoveryZombies} onDismiss={() => setRecoveryZombies(null)} />
      )}

      {noticeHealth && showStateNotice && (
        <StateRecoveryModal health={noticeHealth} onDismiss={dismissStateNotice} />
      )}

      {bulkImportOpen && <BulkImportModal onClose={() => setBulkImportOpen(false)} />}

      {settingsOpen && state && (
        <SettingsModal
          companions={state.companions}
          reduceMotion={state.settings.reduceMotion ?? false}
          crtOverlay={state.settings.crtOverlay ?? true}
          missionAlerts={state.settings.missionAlerts ?? true}
          sound={sound.enabled}
          soundVolume={sound.volume}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {!otherModalOpen && debriefDeployment && state && (
        <DebriefModal
          key={debriefDeployment.id}
          deployment={debriefDeployment}
          sharedPaths={sharedFiles(debriefDeployment, state.deployments, state.facilities)}
          companion={debriefCompanion}
          facility={debriefFacility}
          onLog={() => follow(debriefDeployment.id)}
          retryHint={
            !debriefFacility?.path
              ? 'Original project is no longer linked.'
              : !debriefCompanion?.cliAvailable
                ? 'Set up this runtime before retrying.'
                : 'This mech is on another mission.'
          }
          onRetry={
            debriefCompanion &&
            debriefFacility?.path &&
            canDispatch(debriefCompanion, state.deployments)
              ? () =>
                  prepare({
                    companionId: debriefCompanion.id,
                    facilityId: debriefFacility.id,
                    prompt: debriefDeployment.taskPrompt
                  })
              : undefined
          }
          reviewed={reviewed.has(debriefDeployment.id)}
          onAcknowledge={() => acknowledge()}
          onReopen={() => {
            acknowledge(false, true)
            openInbox()
          }}
          onNext={nextReview ? () => acknowledge(true) : undefined}
          onDismiss={() => setReviewId(null)}
        />
      )}

      {pendingDeploy &&
        state &&
        (() => {
          const companion = state.companions.find((c) => c.id === pendingDeploy.companionId)
          const facility = state.facilities.find((f) => f.id === pendingDeploy.facilityId)
          if (!companion || !facility) {
            // State drifted (rare) — just dismiss.
            setPendingDeploy(null)
            return null
          }
          const project = projectIds(facility.id, state.facilities)
          return (
            <DeployModal
              companion={companion}
              facility={facility}
              initialPrompt={pendingDeploy.prompt}
              demo={demo}
              otherMissions={
                state.deployments.filter((d) => isOpen(d.status) && project.has(d.facilityId))
                  .length
              }
              isLoading={deploying}
              error={deployError}
              onCancel={() => {
                if (!deploying) setPendingDeploy(null)
              }}
              onDeploy={(prompt, quickPrompt) => {
                setDeploying(true)
                setDeployError(null)
                window.mechbay
                  .deployStart({
                    companionId: pendingDeploy.companionId,
                    facilityId: pendingDeploy.facilityId,
                    taskPrompt: prompt,
                    quickPromptUsed: quickPrompt
                  })
                  .then(({ deploymentId }) => {
                    setPendingDeploy(null)
                    setFilter('All')
                    follow(deploymentId)
                  })
                  .catch((e) => setDeployError(ipcErrorMessage(e)))
                  .finally(() => setDeploying(false))
              }}
            />
          )
        })()}
      {(state?.settings.crtOverlay ?? true) && <CrtOverlay />}
      {!bootDone && (
        <BootSplash
          key={state?.settings.reduceMotion ? 'reduced' : 'full'}
          reduceMotion={state?.settings.reduceMotion ?? false}
          onReveal={handleBootReveal}
          onComplete={handleBootDone}
        />
      )}
    </div>
  )
}

const shellStyle: React.CSSProperties = {
  fontFamily: type.mono,
  color: colors.orange,
  background: colors.bgPanelDark,
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  fontSize: 14
}

export default App
