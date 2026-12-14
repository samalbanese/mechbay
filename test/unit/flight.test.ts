import { describe, expect, it } from 'vitest'
import type { Deployment, AppState } from '../../src/shared/types'
import { commandsFor, inFilter, missionMatches } from '../../src/renderer/src/flight'
import { missionPrompt, reviewInbox, sharedFiles } from '../../src/renderer/src/review'

function run(id: string, overrides: Partial<Deployment> = {}): Deployment {
  return {
    id,
    companionId: 'a',
    facilityId: 'lab',
    status: 'completed',
    startedAt: 10,
    completedAt: 25,
    taskPrompt: 'Check the meter',
    diffFiles: [{ path: 'src/level.ts', insertions: 3, deletions: 1 }],
    ...overrides
  }
}
const state = {
  companions: [
    { id: 'a', name: 'Atlas', cliAvailable: true, family: 'claude', runtime: 'codex' },
    { id: 'b', name: 'Raven', family: 'kimi', cliAvailable: false }
  ],
  facilities: [
    { id: 'lab', name: 'Reactor', path: 'C:/lab' },
    { id: 'empty', name: 'Unlinked', path: '' }
  ],
  deployments: [run('old')]
} as unknown as AppState

describe('Flight deck', () => {
  it('only prepares available crew on linked projects and respects the configured runtime', () => {
    const commands = commandsFor(state, 'a', 'lab', new Set()).filter((c) => c.kind === 'Prepare')
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({
      detail: 'Codex · C:/lab',
      brief: { companionId: 'a', facilityId: 'lab' }
    })
    expect(
      commandsFor(
        { ...state, deployments: [run('q', { status: 'queued' })] },
        null,
        'lab',
        new Set()
      ).some((c) => c.kind === 'Prepare')
    ).toBe(false)
  })
  it('matches multiple terms across files, projects, tasks and mechs, even in older history', () => {
    expect(missionMatches(state, run('1'), ' REACTOR  level.ts meter ATLAS ')).toBe(true)
    expect(missionMatches(state, run('2'), 'Reactor absent')).toBe(false)
    const history = Array.from({ length: 12 }, (_, i) => run(String(i)))
    expect(
      commandsFor({ ...state, deployments: history }, null, '', new Set()).filter(
        (c) => c.kind === 'Review'
      )
    ).toHaveLength(12)
  })
  it('puts failures and blocked work first while keeping live and reviewed runs out of the inbox', () => {
    const history = [
      run('1'),
      run('2', { status: 'queued' }),
      run('3', { status: 'failed' }),
      run('4', { status: 'cancelled' }),
      run('5', { permissionDenials: ['blocked'] }),
      run('6', { status: 'working' })
    ]
    const reviewed = new Set(['1'])
    expect(reviewInbox(history, reviewed).map((d) => d.id)).toEqual(['5', '3', '4'])
    expect(history.filter((d) => inFilter(d, 'Live', reviewed)).map((d) => d.id)).toEqual([
      '2',
      '6'
    ])
    expect(history.filter((d) => inFilter(d, 'All', reviewed))).toHaveLength(6)
  })
  it('only flags the same saved file for overlapping runs in the same project', () => {
    const a = run('one')
    expect(sharedFiles(a, [a, run('two', { startedAt: 22 }), run('three')])).toEqual([
      'src/level.ts'
    ])
    expect(
      sharedFiles(a, [
        a,
        run('two', { startedAt: 25 }),
        run('three', { facilityId: 'other' }),
        run('empty', { diffFiles: undefined }),
        run('never', { neverLaunched: true })
      ])
    ).toEqual([])
  })
  it('warns across alternate links to a Windows project and keeps different folders separate', () => {
    const a = run('one')
    const b = run('two', { facilityId: 'alias' })
    const links = (path: string): AppState['facilities'] => [
      ...state.facilities,
      { ...state.facilities[0], id: 'alias', path }
    ]
    expect(sharedFiles(a, [b], links('c:\\LAB\\'))).toEqual(['src/level.ts'])
    expect(sharedFiles(a, [b], links('C:/lab-2'))).toEqual([])
    expect(sharedFiles(a, [b], links(''))).toEqual([])
  })
  it('adds only a requested check and preserves the original prompt when retrying', () => {
    const task = missionPrompt('Test load', '  ')
    expect(task).toBe('Test load')
    const withCheck = missionPrompt(task, 'Compare meter values')
    expect(withCheck).toContain('Compare meter values')
    expect(missionPrompt(withCheck, '')).toBe(withCheck)
  })
})
