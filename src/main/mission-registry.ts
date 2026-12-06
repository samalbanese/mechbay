import { isActive } from '../shared/mission-queue'
import { setDeployment } from './deployment-patch'
import type { StateManager } from './state-manager'

export const MISSION_SHUTDOWN_BUDGET_MS = 8000

export interface MissionHandle {
  abort: () => Promise<void>
}

/**
 * Abort handles of missions whose agent process is running (P0-11), and the
 * run of every launched mission until it has saved its outcome.
 */
export class MissionRegistry {
  private readonly handles = new Map<string, MissionHandle>()
  private readonly stopping = new Map<string, Promise<void>>()
  private readonly launching = new Set<string>()
  /** The mech of each mission that is starting, running or stopping. */
  private readonly mechs = new Map<string, string>()
  private readonly runs = new Set<Promise<void>>()
  private closingNow = false
  private readonly closeListeners = new Set<() => void>()

  /** True once MechBay has begun closing: nothing new may start. */
  get closing(): boolean {
    return this.closingNow
  }

  /** MechBay is closing: refuse new missions and stop any agent that still registers. */
  close(): void {
    this.closingNow = true
    for (const listener of [...this.closeListeners]) {
      try {
        listener()
      } catch (err) {
        console.error('[missions] a close listener failed:', err)
      }
    }
    this.closeListeners.clear()
  }

  /** Run `listener` once when closing begins. Returns a function that cancels it. */
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  set(missionId: string, handle: MissionHandle): void {
    const tracked: MissionHandle = { abort: () => this.stop(missionId, handle) }
    this.handles.set(missionId, tracked)
    // An agent that finished starting after closing began: stop it now, or
    // it would outlive MechBay.
    if (this.closingNow) void tracked.abort()
  }

  private stop(missionId: string, handle: MissionHandle): Promise<void> {
    const pending = this.stopping.get(missionId)
    if (pending) return pending
    const stopping = Promise.resolve()
      .then(() => handle.abort())
      .catch((err) => {
        console.error(`[missions] stopping ${missionId} failed:`, err)
      })
      .finally(() => {
        this.stopping.delete(missionId)
        this.forgetMech(missionId)
      })
    this.stopping.set(missionId, stopping)
    return stopping
  }

  /**
   * A mission's agent is being started. Until endLaunch, its mech stays
   * held even if the mission is recalled, since the agent may still appear.
   */
  beginLaunch(missionId: string, companionId: string): void {
    this.launching.add(missionId)
    this.mechs.set(missionId, companionId)
  }

  /** The launch returned or threw. A stop it began keeps the mech held. */
  endLaunch(missionId: string): void {
    this.launching.delete(missionId)
    this.forgetMech(missionId)
  }

  private forgetMech(missionId: string): void {
    if (this.launching.has(missionId) || this.stopping.has(missionId)) return
    if (this.handles.has(missionId)) return
    this.mechs.delete(missionId)
  }

  /**
   * Mechs whose agent is starting or still stopping. The queue keeps their
   * slot taken and a new mission for them waits: a recalled agent may
   * otherwise run beside its mech's next one.
   */
  heldMechs(): Set<string> {
    // Not every mission with a handle: an agent that survives its
    // time-bounded stop keeps its handle, and would hold the line forever.
    const ids = [...this.launching, ...this.stopping.keys()]
    return new Set(ids.flatMap((id) => this.mechs.get(id) ?? []))
  }

  get(missionId: string): MissionHandle | undefined {
    return this.handles.get(missionId)
  }

  delete(missionId: string): void {
    this.handles.delete(missionId)
    this.forgetMech(missionId)
  }

  ids(): string[] {
    return [...this.handles.keys()]
  }

  stoppingIds(): string[] {
    return [...this.stopping.keys()]
  }

  /** Follow a launched mission until it has written its outcome, log and memory. */
  track(run: Promise<void>): void {
    const settled = run.then(
      () => undefined,
      () => undefined
    )
    this.runs.add(settled)
    void settled.then(() => this.runs.delete(settled))
  }

  /** Stop every running agent; gives up waiting after `timeoutMs`. Never rejects. */
  async abortAll(timeoutMs: number): Promise<void> {
    // A mission can finish and lose its handle while its process tree is
    // still stopping. Keep waiting for that stop too.
    await withTimeout(
      Promise.allSettled([
        ...[...this.handles.values()].map((h) => h.abort()),
        ...this.stopping.values()
      ]),
      timeoutMs
    )
  }

  /** Wait for every launched mission to save its outcome; gives up after `timeoutMs`. Never rejects. */
  async settleAll(timeoutMs: number): Promise<void> {
    // A launch may register its stop after abortAll's sweep. Once the runs
    // have saved, keep waiting for those late stops within the same budget.
    await withTimeout(
      Promise.all([...this.runs]).then(() => Promise.allSettled([...this.stopping.values()])),
      timeoutMs
    )
  }
}

/** Resolves when `work` settles or `timeoutMs` passes, whichever is first. */
async function withTimeout(work: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((r) => {
    timer = setTimeout(r, Math.max(0, timeoutMs))
  })
  try {
    await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Closing MechBay: refuse new missions, mark every open mission cancelled
 * (so late exits cannot change the outcome), stop the agents, wait for each
 * mission to save its outcome and memory, then save the last log lines. The
 * waits share one `timeoutMs` budget. Never rejects, so quitting cannot hang
 * on it.
 */
export async function shutdownMissions(deps: {
  state: StateManager
  missions: MissionRegistry
  logs: { flushAll(): void }
  timeoutMs?: number
}): Promise<void> {
  const budget = deps.timeoutMs ?? MISSION_SHUTDOWN_BUDGET_MS
  const deadline = Date.now() + budget
  deps.missions.close()
  try {
    const now = Date.now()
    for (const d of deps.state.getState().deployments) {
      if (d.status === 'queued') {
        setDeployment(deps.state, d.id, {
          status: 'cancelled',
          completedAt: now,
          summary: 'Cancelled: MechBay closed before it started.'
        })
      } else if (isActive(d.status)) {
        setDeployment(deps.state, d.id, {
          status: 'cancelled',
          completedAt: now,
          summary: 'Recalled when MechBay closed.'
        })
      }
    }
  } catch (err) {
    console.error('[shutdown] marking missions cancelled failed:', err)
  }
  // Stop the agents even if saving the outcome failed: a mission left
  // "working" is swept as interrupted on the next start.
  await deps.missions.abortAll(budget)
  // An aborted agent's mission still writes its outcome, diff and memory
  // after the exit: quitting before that would lose them.
  await deps.missions.settleAll(deadline - Date.now())
  try {
    deps.logs.flushAll()
  } catch (err) {
    console.error('[shutdown] writing the last log lines failed:', err)
  }
}
