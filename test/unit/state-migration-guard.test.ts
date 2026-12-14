import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import Store from 'electron-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateManager } from '../../src/main/state-manager'
import { LogStore, prepareLogStore } from '../../src/main/log-store'
import {
  CURRENT_SCHEMA_VERSION,
  migrateV2ToV3,
  type AppStateV2
} from '../../src/main/state-migrations'
import { computeServiceRecord } from '../../src/renderer/src/service-record'
import type { Deployment } from '../../src/shared/types'
import { JsonFileStore } from '../helpers/json-file-store'

const FIXTURE = path.join(__dirname, '../fixtures/state/v2-mechbay-1.4.0.json')

vi.mock('electron', () => ({ default: {} }))

describe('migration guard (Phase 0 Track B done criterion, S7)', () => {
  let dir: string
  let file: string
  let original: Buffer
  const fixtureState = (): AppStateV2 =>
    (JSON.parse(readFileSync(FIXTURE, 'utf8')) as { state: AppStateV2 }).state
  const backups = (label: string): string[] =>
    readdirSync(dir).filter((name) => name.startsWith(`mechbay-state.${label}-backup-`))

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'mechbay-migrate-'))
    file = path.join(dir, 'mechbay-state.json')
    copyFileSync(FIXTURE, file)
    original = readFileSync(file)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('loads a v1.4.0 save after the schema bump with facilities, deployments and service records intact', () => {
    const before = fixtureState()
    const manager = new StateManager(new JsonFileStore(file), dir)
    const after = manager.getState()

    expect(after.version).toBe(CURRENT_SCHEMA_VERSION)
    expect(after.facilities.map((f) => [f.id, f.name, f.path])).toEqual(
      before.facilities.map((f) => [f.id, f.name, f.path])
    )
    expect(after.deployments.map((d) => [d.id, d.status, d.summary])).toEqual(
      before.deployments.map((d) => [d.id, d.status, d.summary])
    )
    for (const companion of before.companions) {
      expect(computeServiceRecord(companion.id, after.deployments)).toEqual(
        computeServiceRecord(companion.id, before.deployments as unknown as Deployment[])
      )
    }
    expect(after.companions.every((c) => c.autonomy === 'edit')).toBe(true)
    expect(manager.getHealth()).toEqual({ ok: true })
    expect(manager.startedFresh()).toBe(false)
    expect(manager.takeLegacyLogChunks()).toHaveLength(before.logChunks.length)
    expect(manager.takeLegacyLogChunks()).toEqual([])
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: { version: number } }
    expect(saved.state.version).toBe(CURRENT_SCHEMA_VERSION)
  })

  it('writes a byte-identical backup of the old file before upgrading', () => {
    new StateManager(new JsonFileStore(file), dir)
    const found = backups('v2')
    expect(found).toHaveLength(1)
    expect(readFileSync(path.join(dir, found[0])).equals(original)).toBe(true)
  })

  it('guards the v1.4.0 upgrade using the production electron-store class', () => {
    const store = new Store({ name: 'mechbay-state', cwd: dir })
    const manager = new StateManager(store, dir)
    const before = fixtureState()
    expect(manager.getState().version).toBe(CURRENT_SCHEMA_VERSION)
    expect(manager.getHealth()).toEqual({ ok: true })
    expect(manager.startedFresh()).toBe(false)
    expect(manager.getState().facilities.map((f) => [f.id, f.name, f.path])).toEqual(
      before.facilities.map((f) => [f.id, f.name, f.path])
    )
    expect(manager.getState().deployments.map((d) => [d.id, d.status, d.summary])).toEqual(
      before.deployments.map((d) => [d.id, d.status, d.summary])
    )
    for (const companion of before.companions) {
      expect(computeServiceRecord(companion.id, manager.getState().deployments)).toEqual(
        computeServiceRecord(companion.id, before.deployments as unknown as Deployment[])
      )
    }
    expect(manager.takeLegacyLogChunks()).toEqual(before.logChunks)
    const saved = store.get('state') as { version: number; logChunks: unknown[] }
    expect(saved.version).toBe(CURRENT_SCHEMA_VERSION)
    expect(saved.logChunks).toEqual(before.logChunks)
    const found = backups('v2')
    expect(found).toHaveLength(1)
    expect(readFileSync(path.join(dir, found[0])).equals(original)).toBe(true)
  })

  it('names the backup when old logs could not be moved out of the save', () => {
    const manager = new StateManager(new JsonFileStore(file), dir)
    manager.noteLegacyLogsNotMoved()
    manager.noteLegacyLogsNotMoved()
    const health = manager.getHealth()
    const backup = path.join(dir, backups('v2')[0])
    expect(health).toEqual({ ok: true, notice: expect.stringContaining(backup) })
    expect(health.ok && health.notice?.split(backup)).toHaveLength(2)
  })

  it('leaves the original byte-identical when a migration fails, even after the app changes state', () => {
    const manager = new StateManager(new JsonFileStore(file), dir, {
      migrations: {
        2: () => {
          throw new Error('deliberate failure')
        }
      }
    })
    manager.updateState((s) => ({ ...s, settings: { ...s.settings, reduceMotion: false } }))
    expect(readFileSync(file).equals(original)).toBe(true)
    expect(manager.getHealth()).toMatchObject({
      ok: false,
      reason: 'migration-failed',
      statePath: file
    })
  })

  it('refuses a newer-version save without overwriting it', () => {
    writeFileSync(
      file,
      JSON.stringify({ state: { ...fixtureState(), version: 99 } }, undefined, '\t')
    )
    const newer = readFileSync(file)
    const manager = new StateManager(new JsonFileStore(file), dir)
    manager.updateState((s) => ({ ...s, settings: { ...s.settings, concurrencyCap: 5 } }))
    expect(readFileSync(file).equals(newer)).toBe(true)
    expect(manager.getHealth()).toMatchObject({ ok: false, reason: 'newer-version' })
    expect(manager.getState().version).toBe(CURRENT_SCHEMA_VERSION)
  })

  it('keeps a copy of an unreadable save and starts a fresh bay with a notice', () => {
    const v1 = {
      state: {
        version: 1,
        companions: [],
        facilities: [],
        deployments: [],
        logChunks: [],
        settings: {}
      }
    }
    writeFileSync(file, JSON.stringify(v1, undefined, '\t'))
    const before = readFileSync(file)
    const manager = new StateManager(new JsonFileStore(file), dir)
    const found = backups('unreadable')
    expect(found).toHaveLength(1)
    expect(readFileSync(path.join(dir, found[0])).equals(before)).toBe(true)
    expect(manager.getState().companions).toHaveLength(5)
    expect(manager.getHealth()).toMatchObject({
      ok: true,
      notice: expect.stringContaining('started a fresh one')
    })
    expect(manager.startedFresh()).toBe(true)
  })

  it('moves log lines out of a schema 3 save written by an earlier development build', () => {
    rmSync(file)
    new StateManager(new JsonFileStore(file), dir)
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: Record<string, unknown> }
    const line = { id: 'u1', deploymentId: 'M1', timestamp: 1, stream: 'stdout', text: 'old' }
    saved.state.logChunks = [line]
    writeFileSync(file, JSON.stringify(saved))
    const manager = new StateManager(new JsonFileStore(file), dir)
    expect(manager.takeLegacyLogChunks()).toEqual([line])
    expect(manager.getState()).not.toHaveProperty('logChunks')
    const rewritten = JSON.parse(readFileSync(file, 'utf8')) as { state: Record<string, unknown> }
    expect(rewritten.state.logChunks).toEqual([line])
    expect(backups('v3-logs')).toEqual([])
    manager.confirmLegacyLogsMoved([])
    expect(JSON.parse(readFileSync(file, 'utf8')).state).not.toHaveProperty('logChunks')
  })

  it('resumes schema 3 logs without requiring another backup', () => {
    rmSync(file)
    new StateManager(new JsonFileStore(file), dir)
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: Record<string, unknown> }
    saved.state.logChunks = [
      { id: 'u1', deploymentId: 'M1', timestamp: 1, stream: 'stdout', text: 'old' }
    ]
    writeFileSync(file, JSON.stringify(saved))
    const withLogs = readFileSync(file)
    const manager = new StateManager(new JsonFileStore(file), dir, {
      copyFile: () => {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
    })
    expect(manager.takeLegacyLogChunks()).toEqual(saved.state.logChunks)
    expect(readFileSync(file).equals(withLogs)).toBe(true)
    expect(manager.getHealth()).toMatchObject({
      ok: true,
      notice: expect.stringContaining('mission logs')
    })
  })

  it('reports a fresh bay when there was no saved file', () => {
    rmSync(file)
    const manager = new StateManager(new JsonFileStore(file), dir)
    expect(manager.startedFresh()).toBe(true)
  })

  describe.each([2, 3])('damaged schema %s startup', (version) => {
    it.each([
      ['facility tile', { facilities: [{ tile: null }] }],
      ['null facility', { facilities: [null] }],
      ['null deployment', { deployments: [null] }],
      ['companion home tile', { companions: [{ id: 'c1', homeTile: null }] }]
    ])('opens a fresh bay and keeps one backup for an invalid %s', (_label, damage) => {
      writeFileSync(file, JSON.stringify({ state: { ...fixtureState(), version, ...damage } }))
      const damaged = readFileSync(file)
      const manager = new StateManager(new JsonFileStore(file), dir)
      expect(manager.getHealth()).toMatchObject({
        ok: true,
        freshBay: true,
        notice: expect.any(String)
      })
      expect(manager.getState().companions).toHaveLength(5)
      expect(manager.sweepZombieDeployments()).toEqual([])
      const found = backups('unreadable')
      expect(found).toHaveLength(1)
      expect(readFileSync(path.join(dir, found[0])).equals(damaged)).toBe(true)
      expect(readdirSync(dir).filter((name) => name.includes('-backup-'))).toHaveLength(1)
    })
  })

  it('opens read-only when an unexpected repair error escapes migration validation', () => {
    const manager = new StateManager(new JsonFileStore(file), dir, {
      migrations: {
        2: (input) => {
          const migrated = migrateV2ToV3(input)
          const tile = migrated.facilities[0].tile
          let reads = 0
          migrated.facilities[0].tile = {
            get x() {
              if (reads++ > 0) throw new Error('unexpected repair failure')
              return tile.x
            },
            y: tile.y
          }
          return migrated
        }
      }
    })
    expect(manager.getHealth()).toMatchObject({ ok: false, reason: 'migration-failed' })
    manager.updateState((s) => ({ ...s }))
    expect(readFileSync(file).equals(original)).toBe(true)
  })

  it('opens read-only when cloning a migration input unexpectedly throws', () => {
    const store = new JsonFileStore(file)
    store.get = () => ({ ...fixtureState(), unexpected: () => {} })
    const manager = new StateManager(store, dir)
    expect(manager.getHealth()).toMatchObject({ ok: false, reason: 'migration-failed' })
    expect(readFileSync(file).equals(original)).toBe(true)
  })

  it('never writes when the saved file cannot be read', () => {
    const locked = new JsonFileStore(file)
    locked.get = () => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    }
    const manager = new StateManager(locked, dir)
    manager.updateState((s) => ({ ...s }))
    expect(readFileSync(file).equals(original)).toBe(true)
    expect(manager.getHealth()).toMatchObject({ ok: false, reason: 'read-failed' })
  })

  it('does not upgrade when it cannot make the backup', () => {
    const manager = new StateManager(new JsonFileStore(file), dir, {
      copyFile: () => {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
    })
    expect(readFileSync(file).equals(original)).toBe(true)
    expect(manager.getHealth()).toMatchObject({
      ok: false,
      reason: 'migration-failed',
      message: expect.stringContaining('ENOSPC')
    })
  })

  it('keeps every legacy line across writes and restarts until the import is confirmed', () => {
    const chunks = fixtureState().logChunks
    const first = new StateManager(new JsonFileStore(file), dir)
    expect(first.takeLegacyLogChunks()).toEqual(chunks)
    first.updateState((s) => ({ ...s, settings: { ...s.settings, concurrencyCap: 5 } }))
    const saved = JSON.parse(readFileSync(file, 'utf8')).state
    expect(saved.version).toBe(3)
    expect(saved.logChunks).toEqual(chunks)
    const second = new StateManager(new JsonFileStore(file), dir)
    expect(second.takeLegacyLogChunks()).toEqual(chunks)
    second.confirmLegacyLogsMoved([])
    expect(JSON.parse(readFileSync(file, 'utf8')).state).not.toHaveProperty('logChunks')
    expect(second.getState()).not.toHaveProperty('logChunks')
    expect(second.getHealth()).toEqual({ ok: true })
    expect(new StateManager(new JsonFileStore(file), dir).takeLegacyLogChunks()).toEqual([])
  })

  it('keeps only failed missions pending and repeats the notice on the next launch', () => {
    const failedId = fixtureState().logChunks[0].deploymentId
    const remaining = fixtureState().logChunks.filter((c) => c.deploymentId === failedId)
    const first = new StateManager(new JsonFileStore(file), dir)
    first.takeLegacyLogChunks()
    first.confirmLegacyLogsMoved([failedId])
    first.updateState((s) => ({ ...s }))
    expect(JSON.parse(readFileSync(file, 'utf8')).state.logChunks).toEqual(remaining)
    const second = new StateManager(new JsonFileStore(file), dir)
    expect(second.takeLegacyLogChunks()).toEqual(remaining)
    expect(second.getHealth()).toMatchObject({
      ok: true,
      notice: expect.stringContaining('mission logs')
    })
  })

  it('retains logs and a notice after the startup catch has already taken the handoff', () => {
    const manager = new StateManager(new JsonFileStore(file), dir)
    manager.takeLegacyLogChunks()
    manager.noteLegacyLogsNotMoved()
    expect(manager.takeLegacyLogChunks()).toEqual([])
    expect(manager.getHealth()).toMatchObject({
      ok: true,
      notice: expect.stringContaining('mission logs')
    })
    expect(new StateManager(new JsonFileStore(file), dir).takeLegacyLogChunks()).toEqual(
      fixtureState().logChunks
    )
  })

  it('retries safely after confirming logs succeeds but saving the confirmation fails', () => {
    const store = new JsonFileStore(file)
    const manager = new StateManager(store, dir)
    const set = store.set.bind(store)
    store.set = () => {
      throw Object.assign(new Error('locked'), { code: 'EPERM' })
    }
    prepareLogStore(new LogStore({ dir: path.join(dir, 'logs') }), manager)
    expect(manager.getHealth()).toMatchObject({ ok: true, writeError: 'EPERM' })
    expect(JSON.parse(readFileSync(file, 'utf8')).state.logChunks).toEqual(fixtureState().logChunks)
    store.set = set
    const restarted = new StateManager(new JsonFileStore(file), dir)
    prepareLogStore(new LogStore({ dir: path.join(dir, 'logs') }), restarted)
    expect(restarted.getHealth()).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(file, 'utf8')).state).not.toHaveProperty('logChunks')
  })
})
