import { tmpdir } from 'os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../src/shared/ipc-channels'
import { StateManager } from '../../src/main/state-manager'
import { MissionRegistry, shutdownMissions } from '../../src/main/mission-registry'
import { killProcessTree } from '../../src/main/runners/process-tree'
import type { Runner } from '../../src/main/runners/types'
import type { Deployment, LogChunk } from '../../src/shared/types'
import {
  controllableRunner,
  type ControlledRun,
  fakeFsReader,
  makeFakeWin,
  makeInMemoryStore,
  runnersFor
} from '../helpers/ipc-harness'
import { FakeAgentRunner, waitUntilDead } from '../helpers/fake-agent-runner'
import { makeLogSink } from '../helpers/log-sink'

const handlers = vi.hoisted(
  () => new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
)
const baseline = vi.hoisted(() => ({ gate: null as Promise<void> | null }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      handlers.set(channel, fn)
    )
  },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: class {}
}))
vi.mock('../../src/main/git-diff', () => ({
  captureGitBaseline: vi.fn(async () => {
    if (baseline.gate) await baseline.gate
    return null
  }),
  computeDiffSummary: vi.fn(async () => null),
  isGitRepository: vi.fn(async () => 'none'),
  readFilePatch: vi.fn(),
  resolveInRepo: vi.fn()
}))
vi.mock('../../src/main/soul-memory', () => ({
  assembleSystemPrompt: (_n: string, _p: unknown, task: string) => task,
  appendMemoryEntry: vi.fn(),
  readSoul: vi.fn(),
  writeSoul: vi.fn(),
  readMemory: vi.fn()
}))

import { registerIpc } from '../../src/main/ipc'
import { computeDiffSummary } from '../../src/main/git-diff'
import { appendMemoryEntry } from '../../src/main/soul-memory'

// Everything a test started, so afterEach can stop it even when the test
// fails: a test only ever stops its own agents, through their own handles.
const started: { missions: MissionRegistry[]; runs: ControlledRun[][] } = {
  missions: [],
  runs: []
}

interface Harness {
  state: StateManager
  missions: MissionRegistry
  entries: LogChunk[]
  deploy: (mech: number, task?: string) => Promise<{ deploymentId: string }>
  abort: (id: string) => unknown
  mission: (id: string) => Deployment | undefined
}

function setup(runner: Runner, cap = 3): Harness {
  handlers.clear()
  const state = new StateManager(makeInMemoryStore(), '/tmp/mechbay-recall-test')
  state.updateState((s) => ({
    ...s,
    settings: { ...s.settings, concurrencyCap: cap },
    facilities: s.facilities.map((f) => ({ ...f, path: tmpdir() }))
  }))
  const missions = new MissionRegistry()
  started.missions.push(missions)
  const { sink, entries } = makeLogSink()
  registerIpc({
    win: makeFakeWin(),
    state,
    runners: runnersFor(runner),
    fsReader: fakeFsReader,
    secrets: { envFor: () => ({}), getSecret: () => null } as never,
    logs: sink,
    missions
  })
  const s = state.getState()
  const deploy: Harness['deploy'] = (mech, task = `task ${mech}`) =>
    handlers.get(IPC.DEPLOY_START)!(
      {},
      { companionId: s.companions[mech].id, facilityId: s.facilities[mech].id, taskPrompt: task }
    ) as Promise<{ deploymentId: string }>
  const abort: Harness['abort'] = (id) => handlers.get(IPC.DEPLOY_ABORT)!({}, id)
  const mission: Harness['mission'] = (id) => state.getState().deployments.find((d) => d.id === id)
  return { state, missions, entries, deploy, abort, mission }
}

function controlled(
  options?: Parameters<typeof controllableRunner>[0]
): ReturnType<typeof controllableRunner> {
  const made = controllableRunner(options)
  started.runs.push(made.runs)
  return made
}

afterEach(async () => {
  for (const run of started.runs.splice(0).flat()) run.finish(-1)
  await Promise.all(started.missions.splice(0).map((m) => m.abortAll(10_000)))
})

describe('recall', () => {
  beforeEach(() => {
    baseline.gate = null
  })

  it('recalling a real agent ends both processes and the mission stays cancelled after its late exit', async () => {
    const runner = new FakeAgentRunner({
      killTree: (child) => killProcessTree(child, { graceMs: 500 })
    })
    const { missions, entries, deploy, abort, mission } = setup(runner)
    const { deploymentId } = await deploy(0)

    let pids: number[] = []
    await vi.waitFor(
      () => {
        const text = entries.map((e) => e.text).join('\n')
        const parent = /PARENT_PID=(\d+)/.exec(text)
        const child = /CHILD_PID=(\d+)/.exec(text)
        expect(parent && child).toBeTruthy()
        pids = [Number(parent![1]), Number(child![1])]
      },
      { timeout: 10_000 }
    )

    await expect(abort(deploymentId)).resolves.toEqual({ ok: true })
    expect(await waitUntilDead(pids, 5000)).toEqual([])
    await vi.waitFor(() => expect(missions.ids()).toEqual([]), { timeout: 5000 })
    expect(mission(deploymentId)).toMatchObject({
      status: 'cancelled',
      summary: 'Recalled by the commander.'
    })
  }, 30_000)

  it('advances the queue after a recall', async () => {
    const { runner, runs } = controlled()
    const { deploy, abort } = setup(runner, 1)
    const first = await deploy(0, 'first')
    await deploy(1, 'second')
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    await abort(first.deploymentId)
    await vi.waitFor(() => expect(runs.map((r) => r.prompt)).toEqual(['first', 'second']))
    expect(runs[0].aborted).toBe(true)
  })

  it('the queue moves on even when a recalled agent does not exit', async () => {
    const { runner, runs } = controlled({ ignoreAbort: true })
    const { deploy, abort } = setup(runner, 1)
    const first = await deploy(0, 'first')
    await deploy(1, 'second')
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    await abort(first.deploymentId)
    await vi.waitFor(() => expect(runs.map((r) => r.prompt)).toEqual(['first', 'second']))
  })

  it('refuses to redeploy a mech until its stop settles, even if its agent survives', async () => {
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    const { runner, runs } = controlled({ ignoreAbort: true })
    const delayedRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => {
        const result = await runner.spawn(...args)
        return {
          ...result,
          abort: async () => {
            await result.abort()
            await stopping
          }
        }
      }
    }
    const { state, missions, deploy, abort } = setup(delayedRunner, 1)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    const recall = abort(deploymentId)
    try {
      await vi.waitFor(() => expect(runs[0].aborted).toBe(true))
      await expect(deploy(0)).rejects.toThrow(
        `${state.getState().companions[0].name} is still standing down from its last mission. Try again in a few seconds.`
      )
      expect(runs).toHaveLength(1)
      finishStop()
      await recall
      await deploy(0)
      await vi.waitFor(() => expect(runs).toHaveLength(2))
    } finally {
      finishStop()
      await recall
    }
  })

  it('holds the concurrency slot after a recalled mission ends until its stop settles', async () => {
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    const { runner, runs } = controlled()
    const delayedRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => {
        const result = await runner.spawn(...args)
        return {
          ...result,
          abort: async () => {
            await result.abort()
            await stopping
          }
        }
      }
    }
    const { missions, deploy, abort, mission } = setup(delayedRunner, 1)
    const { deploymentId } = await deploy(0, 'first')
    const queued = await deploy(1, 'second')
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    const recall = abort(deploymentId)
    try {
      await vi.waitFor(() => expect(runs[0].aborted).toBe(true))
      await vi.waitFor(() => expect(missions.ids()).not.toContain(deploymentId))
      await deploy(2, 'third')
      await new Promise((r) => setTimeout(r, 50))
      expect(runs).toHaveLength(1)
      expect(mission(queued.deploymentId)?.status).toBe('queued')
      finishStop()
      await recall
      await vi.waitFor(() => expect(runs.map((r) => r.prompt)).toEqual(['first', 'second']))
    } finally {
      finishStop()
      await recall
    }
  })

  it('a late exit with code 0 cannot turn a recall into a success', async () => {
    const { runner, runs } = controlled({ ignoreAbort: true })
    const { missions, deploy, abort, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    await abort(deploymentId)
    expect(runs[0].aborted).toBe(true)
    runs[0].finish(0)
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    await new Promise((r) => setTimeout(r, 50))
    expect(mission(deploymentId)?.exitCode).toBeUndefined()
    expect(mission(deploymentId)).toMatchObject({
      status: 'cancelled',
      summary: 'Recalled by the commander.'
    })
  })

  it('a recall before the agent starts means it never starts', async () => {
    let open!: () => void
    baseline.gate = new Promise<void>((r) => (open = r))
    const { runner, runs } = controlled()
    const { missions, deploy, abort, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await expect(abort(deploymentId)).resolves.toEqual({ ok: true })
    open()
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    await new Promise((r) => setTimeout(r, 50))
    expect(runs).toHaveLength(0)
    expect(mission(deploymentId)?.status).toBe('cancelled')
  })

  it('a recall while the agent is starting stops it as soon as it exists', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { runner, runs } = controlled()
    const slowRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => (await gate, runner.spawn(...args))
    }
    const { deploy, abort, mission } = setup(slowRunner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
    await abort(deploymentId)
    release()
    await vi.waitFor(() => expect(runs[0]?.aborted).toBe(true))
    expect(mission(deploymentId)?.status).toBe('cancelled')
  })

  it('tracks a stop recalled while starting even after the mission handle is removed', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    const { runner, runs } = controlled()
    const slowRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => {
        await gate
        const result = await runner.spawn(...args)
        return {
          ...result,
          abort: async () => {
            await result.abort()
            await stopping
          }
        }
      }
    }
    const { missions, deploy, abort, mission } = setup(slowRunner)
    try {
      const { deploymentId } = await deploy(0)
      await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
      await abort(deploymentId)
      release()
      await vi.waitFor(() => expect(runs[0]?.aborted).toBe(true))
      await vi.waitFor(() => expect(missions.ids()).toEqual([]))
      expect(missions.stoppingIds()).toEqual([deploymentId])
      finishStop()
      await vi.waitFor(() => expect(missions.stoppingIds()).toEqual([]))
    } finally {
      release()
      finishStop()
    }
  })

  it('reruns the queue when a late recall stop settles even if its agent survives', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    const { runner, runs } = controlled({ ignoreAbort: true })
    let launching = 0
    const slowRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => {
        if (launching++ === 0) await gate
        const result = await runner.spawn(...args)
        return {
          ...result,
          abort: async () => {
            await result.abort()
            await stopping
          }
        }
      }
    }
    const { missions, deploy, abort, mission } = setup(slowRunner, 1)
    try {
      const { deploymentId } = await deploy(0, 'first')
      await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
      await abort(deploymentId)
      release()
      await vi.waitFor(() => expect(missions.stoppingIds()).toEqual([deploymentId]))
      const queued = await deploy(1, 'second')
      await new Promise((r) => setTimeout(r, 50))
      expect(runs).toHaveLength(1)
      expect(mission(queued.deploymentId)?.status).toBe('queued')
      finishStop()
      await vi.waitFor(() => expect(runs.map((r) => r.prompt)).toEqual(['first', 'second']))
      expect(missions.ids()).toContain(deploymentId)
    } finally {
      release()
      finishStop()
    }
  })

  it('stops a late agent whose recalled mission was trimmed from history while it started', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { runner, runs } = controlled()
    const slowRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => (await gate, runner.spawn(...args))
    }
    const { state, deploy, abort, mission } = setup(slowRunner)
    try {
      const { deploymentId } = await deploy(0)
      await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
      await abort(deploymentId)
      // Newer missions push the cancelled one out of the 200-mission history.
      state.updateState((s) => ({
        ...s,
        deployments: s.deployments.filter((d) => d.id !== deploymentId)
      }))
      release()
      await vi.waitFor(() => expect(runs[0]?.aborted).toBe(true))
    } finally {
      release()
    }
  })

  it('holds the slot and the mech for a recall that lands while the agent is still starting', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    const { runner, runs } = controlled({ ignoreAbort: true })
    let launching = 0
    const slowRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => {
        if (launching++ === 0) await gate
        const result = await runner.spawn(...args)
        return {
          ...result,
          abort: async () => {
            await result.abort()
            await stopping
          }
        }
      }
    }
    const { deploy, abort, mission } = setup(slowRunner, 1)
    try {
      const { deploymentId } = await deploy(0, 'first')
      await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
      // Recalled before the agent exists: nothing to stop yet.
      await abort(deploymentId)
      await expect(deploy(0, 'same mech')).rejects.toThrow('is still standing down')
      const queued = await deploy(1, 'second')
      await new Promise((r) => setTimeout(r, 50))
      expect(runs).toHaveLength(0)
      expect(mission(queued.deploymentId)?.status).toBe('queued')
      // The late agent starts and is stopped; the line waits for that stop.
      release()
      await vi.waitFor(() => expect(runs[0]?.aborted).toBe(true))
      await new Promise((r) => setTimeout(r, 50))
      expect(runs.map((r) => r.prompt)).toEqual(['first'])
      finishStop()
      await vi.waitFor(() => expect(runs.map((r) => r.prompt)).toEqual(['first', 'second']))
    } finally {
      release()
      finishStop()
    }
  })
})

/** A runner whose abort records the call and then fails, as a broken kill would. */
function failingAbortRunner(): { runner: Runner; aborts: string[]; finishAll: () => void } {
  const aborts: string[] = []
  const finishers: Array<() => void> = []
  const runner: Runner = {
    isAvailable: async () => true,
    spawn: async (_cwd, prompt) => {
      let finish!: (code: number) => void
      const exit = new Promise<number>((resolve) => (finish = resolve))
      finishers.push(() => finish(-1))
      async function* stream(): AsyncGenerator<never> {
        await exit
        yield* []
      }
      return {
        stream: stream(),
        exit,
        abort: async () => {
          aborts.push(prompt)
          throw new Error('taskkill could not start')
        }
      }
    }
  }
  return { runner, aborts, finishAll: () => finishers.forEach((f) => f()) }
}

describe('recall when stopping the agent fails', () => {
  beforeEach(() => {
    baseline.gate = null
  })

  it('still reports the recall and keeps the mission cancelled', async () => {
    const { runner, aborts, finishAll } = failingAbortRunner()
    const { missions, deploy, abort, mission } = setup(runner)
    const { deploymentId } = await deploy(0, 'stubborn')
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    await expect(abort(deploymentId)).resolves.toEqual({ ok: true })
    expect(aborts).toEqual(['stubborn'])
    finishAll()
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    expect(mission(deploymentId)).toMatchObject({
      status: 'cancelled',
      summary: 'Recalled by the commander.'
    })
  })

  it('a failed stop of an agent recalled while starting is logged, not thrown', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { runner, aborts, finishAll } = failingAbortRunner()
    const slowRunner: Runner = {
      isAvailable: runner.isAvailable,
      spawn: async (...args) => (await gate, runner.spawn(...args))
    }
    const { missions, deploy, abort, mission } = setup(slowRunner)
    const { deploymentId } = await deploy(0, 'starting')
    await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
    await abort(deploymentId)
    release()
    await vi.waitFor(() => expect(aborts).toEqual(['starting']))
    finishAll()
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    expect(mission(deploymentId)?.status).toBe('cancelled')
  })
})

describe('agent output failures', () => {
  it('stops the agent when reading its output fails, and the mission fails', async () => {
    let aborted = false
    const runner: Runner = {
      isAvailable: async () => true,
      spawn: async () => {
        // The agent keeps running; only its output stream breaks.
        const exit = new Promise<number>(() => {})
        async function* stream(): AsyncGenerator<{ stream: 'stdout'; text: string }> {
          yield { stream: 'stdout', text: 'working\n' }
          throw new Error('output pipe broke')
        }
        return {
          stream: stream(),
          exit,
          abort: async () => {
            aborted = true
          }
        }
      }
    }
    const { missions, deploy, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('failed'))
    expect(aborted).toBe(true)
    expect(mission(deploymentId)?.summary).toBe('output pipe broke')
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
  })
})

describe('shutdownMissions', () => {
  it('waits for a stop registered while a starting mission is finishing during shutdown', async () => {
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    let finishRun!: () => void
    const run = new Promise<void>((r) => (finishRun = r))
    const { runner } = controlled()
    const { state, missions } = setup(runner)
    missions.track(run)
    let done = false
    const shutdown = shutdownMissions({
      state,
      missions,
      logs: { flushAll: vi.fn() },
      timeoutMs: 2000
    }).then(() => {
      done = true
    })
    try {
      // The initial abort sweep has finished. The launch registers its handle later.
      await new Promise((r) => setTimeout(r, 20))
      missions.set('late', { abort: () => stopping })
      missions.delete('late')
      finishRun()
      await new Promise((r) => setTimeout(r, 50))
      expect(done).toBe(false)
      finishStop()
      await shutdown
      expect(done).toBe(true)
    } finally {
      finishRun()
      finishStop()
      await shutdown
    }
  })

  it('waits for a pending stop after its mission handle has been deleted', async () => {
    let finishStop!: () => void
    const stopping = new Promise<void>((r) => (finishStop = r))
    const { runner } = controlled()
    const { state, missions } = setup(runner)
    const stop = vi.fn(() => stopping)
    missions.set('recalled', { abort: stop })
    const firstStop = missions.get('recalled')!.abort()
    const repeatedStop = missions.get('recalled')!.abort()
    missions.delete('recalled')
    let done = false
    const shutdown = shutdownMissions({
      state,
      missions,
      logs: { flushAll: vi.fn() },
      timeoutMs: 2000
    }).then(() => {
      done = true
    })
    try {
      await new Promise((r) => setTimeout(r, 50))
      expect(done).toBe(false)
      expect(firstStop).toBe(repeatedStop)
      expect(stop).toHaveBeenCalledTimes(1)
      finishStop()
      await shutdown
      expect(done).toBe(true)
    } finally {
      finishStop()
      await shutdown
    }
  })

  it('recalls running missions, cancels queued ones, and flushes logs', async () => {
    const { runner, runs } = controlled()
    const { state, missions, deploy, mission } = setup(runner, 1)
    const running = await deploy(0)
    const waiting = await deploy(1)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    const flushAll = vi.fn()
    await shutdownMissions({ state, missions, logs: { flushAll }, timeoutMs: 2000 })
    expect(mission(running.deploymentId)).toMatchObject({
      status: 'cancelled',
      summary: 'Recalled when MechBay closed.'
    })
    expect(mission(waiting.deploymentId)).toMatchObject({
      status: 'cancelled',
      summary: 'Cancelled: MechBay closed before it started.'
    })
    expect(runs[0].aborted).toBe(true)
    expect(flushAll).toHaveBeenCalled()
    // The aborted mission's exit reruns the scheduler; nothing is left to start.
    await new Promise((r) => setTimeout(r, 50))
    expect(runs).toHaveLength(1)
  })

  it('gives up waiting on an agent that will not stop', async () => {
    const { runner, runs } = controlled({ ignoreAbort: true })
    const { state, missions, deploy } = setup(runner)
    await deploy(0)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    const abortAll = vi.spyOn(missions, 'abortAll')
    const flushAll = vi.fn()
    const begun = Date.now()
    // The controllable runner's abort resolves at once, so model a hung stop.
    let finishHung!: () => void
    const hung = new Promise<void>((r) => (finishHung = r))
    missions.set('hung', { abort: () => hung })
    try {
      await shutdownMissions({ state, missions, logs: { flushAll }, timeoutMs: 200 })
      expect(Date.now() - begun).toBeLessThan(2000)
      expect(abortAll).toHaveBeenCalledWith(200)
      expect(flushAll).toHaveBeenCalled()
    } finally {
      finishHung()
      missions.delete('hung')
    }
  })

  it('sends no new mission once MechBay is closing', async () => {
    const { runner, runs } = controlled()
    const { state, missions, deploy } = setup(runner)
    await shutdownMissions({ state, missions, logs: { flushAll: vi.fn() }, timeoutMs: 2000 })
    await expect(deploy(0)).rejects.toThrow('MechBay is closing.')
    await new Promise((r) => setTimeout(r, 50))
    expect(runs).toHaveLength(0)
    expect(missions.ids()).toEqual([])
  })

  it('stops an agent that finishes starting after MechBay began closing', async () => {
    const aborted = vi.fn(async () => {})
    const missions = new MissionRegistry()
    missions.close()
    missions.set('late', { abort: aborted })
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledTimes(1))
  })
})

/** The outcome line most recently written to a mech's memory. */
function lastMemoryOutcome(): string | undefined {
  const calls = vi.mocked(appendMemoryEntry).mock.calls
  return (calls.at(-1)?.[1] as { outcome: string } | undefined)?.outcome
}

describe('missions finish even when the output stays open', () => {
  beforeEach(() => {
    baseline.gate = null
  })

  it('a mission completes when a process the agent left running holds its output open', async () => {
    const runner: Runner = {
      isAvailable: async () => true,
      spawn: async () => {
        // The agent started a dev server in the background and exited; the
        // server still holds the output pipe, so the stream never ends.
        async function* stream(): AsyncGenerator<{ stream: 'stdout'; text: string }> {
          yield { stream: 'stdout', text: 'Started the dev server on port 5173.\n' }
          await new Promise(() => {})
        }
        return {
          stream: stream(),
          exit: Promise.resolve(0),
          abort: async () => {},
          detachOutput
        }
      }
    }
    const detachOutput = vi.fn()
    const { missions, entries, deploy, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('completed'), {
      timeout: 5000
    })
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    const text = entries.map((e) => e.text).join('')
    expect(text).toContain('Started the dev server on port 5173.')
    expect(text).toContain('a process it started is still holding its output open')
    // The runner stops collecting that process's output once reading stops.
    expect(detachOutput).toHaveBeenCalledTimes(1)
  }, 10_000)
})

describe('what a recalled mech remembers', () => {
  beforeEach(() => {
    baseline.gate = null
    vi.mocked(appendMemoryEntry).mockClear()
  })

  it('remembers a recall by the commander as a recall, not a failure', async () => {
    const { runner } = controlled()
    const { missions, deploy, abort } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    await abort(deploymentId)
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    await vi.waitFor(() => expect(lastMemoryOutcome()).toBe('Recalled by the commander.'))
  })

  it('remembers a mission stopped by closing MechBay as closed, not as recalled by the commander', async () => {
    const { runner } = controlled()
    const { state, missions, deploy } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    await shutdownMissions({ state, missions, logs: { flushAll: vi.fn() }, timeoutMs: 2000 })
    await vi.waitFor(() => expect(missions.ids()).toEqual([]))
    await vi.waitFor(() => expect(lastMemoryOutcome()).toBe('Recalled when MechBay closed.'))
  })

  it('finishes writing a closed mission before shutdown returns, so quitting cannot cut it off', async () => {
    const { runner } = controlled()
    const { state, missions, deploy, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    const flushAll = vi.fn()
    await shutdownMissions({ state, missions, logs: { flushAll }, timeoutMs: 2000 })
    // No waiting: the app exits the moment shutdown returns.
    expect(lastMemoryOutcome()).toBe('Recalled when MechBay closed.')
    expect(missions.ids()).toEqual([])
    expect(mission(deploymentId)?.completedAt).toBeDefined()
    expect(flushAll).toHaveBeenCalled()
  })

  it('saves closed mission memory before a diff that outlasts shutdown, without writing it twice', async () => {
    let finishDiff!: () => void
    const diff = new Promise<Awaited<ReturnType<typeof computeDiffSummary>>>((resolve) => {
      finishDiff = () => resolve({ filesChanged: 1, insertions: 2, deletions: 0, files: [] })
    })
    vi.mocked(computeDiffSummary).mockImplementationOnce(() => diff)
    const { runner } = controlled()
    const { state, missions, deploy, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(missions.ids()).toEqual([deploymentId]))
    try {
      await shutdownMissions({ state, missions, logs: { flushAll: vi.fn() }, timeoutMs: 300 })
      // No waiting: MechBay exits now, while the optional diff is still pending.
      expect(lastMemoryOutcome()).toBe('Recalled when MechBay closed.')
      expect(mission(deploymentId)?.diffStats).toBeUndefined()
    } finally {
      finishDiff()
      await missions.settleAll(2000)
    }
    expect(appendMemoryEntry).toHaveBeenCalledTimes(1)
    expect(lastMemoryOutcome()).toBe('Recalled when MechBay closed.')
    expect(mission(deploymentId)?.diffStats).toEqual({
      filesChanged: 1,
      insertions: 2,
      deletions: 0
    })
  })

  it('saves the memory of a mission already counting its changes when MechBay closes', async () => {
    let finishDiff!: () => void
    const diff = new Promise<Awaited<ReturnType<typeof computeDiffSummary>>>((resolve) => {
      finishDiff = () => resolve({ filesChanged: 1, insertions: 2, deletions: 0, files: [] })
    })
    vi.mocked(computeDiffSummary).mockImplementationOnce(() => diff)
    const { runner, runs } = controlled()
    const { state, missions, deploy } = setup(runner)
    await deploy(0)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    // The agent finishes on its own; the slow diff starts before closing does.
    runs[0].finish(0)
    await vi.waitFor(() => expect(computeDiffSummary).toHaveBeenCalled())
    try {
      await shutdownMissions({ state, missions, logs: { flushAll: vi.fn() }, timeoutMs: 300 })
      // No waiting: MechBay exits now, while the diff is still pending.
      expect(lastMemoryOutcome()).toBe('Completed. MechBay closed before its changes were counted.')
    } finally {
      finishDiff()
      await missions.settleAll(2000)
    }
    expect(appendMemoryEntry).toHaveBeenCalledTimes(1)
  })

  it('waits for a mission still preparing its launch, and never starts its agent', async () => {
    let open!: () => void
    baseline.gate = new Promise<void>((r) => (open = r))
    const { runner, runs } = controlled()
    const { state, missions, deploy, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
    const done = shutdownMissions({ state, missions, logs: { flushAll: vi.fn() }, timeoutMs: 2000 })
    setTimeout(open, 20)
    await done
    expect(lastMemoryOutcome()).toBe('Recalled when MechBay closed. The agent never started.')
    expect(runs).toHaveLength(0)
  })

  it('remembers that a mission recalled before launch never started', async () => {
    let open!: () => void
    baseline.gate = new Promise<void>((r) => (open = r))
    const { runner } = controlled()
    const { deploy, abort, mission } = setup(runner)
    const { deploymentId } = await deploy(0)
    await vi.waitFor(() => expect(mission(deploymentId)?.status).toBe('working'))
    await abort(deploymentId)
    open()
    await vi.waitFor(() =>
      expect(lastMemoryOutcome()).toBe('Recalled by the commander. The agent never started.')
    )
  })
})
