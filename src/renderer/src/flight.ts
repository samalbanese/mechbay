import { boardOrder, isOpen, isTerminal } from '../../shared/mission-queue'
import type { AppState, Deployment } from '../../shared/types'
import { canDispatch, STATUS_LABELS } from './operations'
import { RUNTIME_NAMES } from './crew'

export type Brief = { companionId: string; facilityId: string; prompt?: string }
export type MissionFilter = 'All' | 'Live' | 'Review' | 'Failed'
export type Command = { title: string; detail: string; keywords?: string } & (
  | { kind: 'Prepare'; brief: Brief }
  | { kind: 'Browse' | 'Link' | 'Log' | 'Review' | 'Select'; id: string }
  | {
      kind: 'Open'
      view: 'settings' | 'projects' | 'journal' | 'operations' | 'log' | 'inbox' | 'recenter'
    }
)

export function matchesWords(query: string, ...fields: (string | undefined)[]): boolean {
  const haystack = fields.join(' ').toLowerCase()
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => haystack.includes(word))
}

export function missionNames(state: AppState, d: Deployment): { mech: string; project: string } {
  return {
    mech: state.companions.find((c) => c.id === d.companionId)?.name ?? 'Archived mech',
    project: state.facilities.find((f) => f.id === d.facilityId)?.name ?? 'Archived project'
  }
}

export function inFilter(
  d: Deployment,
  filter: MissionFilter,
  reviewed: ReadonlySet<string>
): boolean {
  switch (filter) {
    case 'All':
      return true
    case 'Live':
      return isOpen(d.status)
    case 'Review':
      return isTerminal(d.status) && !reviewed.has(d.id)
    case 'Failed':
      return d.status === 'failed'
  }
}

export function missionMatches(state: AppState, d: Deployment, query: string): boolean {
  const { mech, project } = missionNames(state, d)
  return matchesWords(
    query,
    d.taskPrompt,
    d.summary,
    mech,
    project,
    STATUS_LABELS[d.status],
    ...(d.diffFiles?.map((f) => f.path) ?? [])
  )
}

export function commandsFor(
  state: AppState,
  selectedId: string | null,
  targetId: string,
  reviewed: ReadonlySet<string>
): Command[] {
  const commands: Command[] = []
  const prioritize = (id: string | null) => (a: { id: string }, b: { id: string }) =>
    Number(b.id === id) - Number(a.id === id)
  const crew = [...state.companions].sort(prioritize(selectedId))
  const projects = state.facilities.filter((f) => f.path).sort(prioritize(targetId))
  for (const project of projects) {
    for (const member of crew) {
      if (!canDispatch(member, state.deployments)) continue
      commands.push({
        kind: 'Prepare',
        title: member.name + ' → ' + project.name,
        detail: RUNTIME_NAMES[member.runtime ?? member.family] + ' · ' + project.path,
        keywords: 'deploy dispatch new mission',
        brief: { companionId: member.id, facilityId: project.id }
      })
    }
  }
  commands.push(
    {
      kind: 'Open',
      view: 'inbox',
      title: 'Review inbox',
      detail: 'Missions awaiting review',
      keywords: 'unread'
    },
    {
      kind: 'Open',
      view: 'log',
      title: 'Fleet log',
      detail: 'Recent output across all agents',
      keywords: 'live'
    },
    {
      kind: 'Open',
      view: 'operations',
      title: 'Operations',
      detail: 'Mission history and dispatch'
    },
    {
      kind: 'Open',
      view: 'projects',
      title: 'Import projects',
      detail: 'Link folders to the bay',
      keywords: 'add folder'
    },
    {
      kind: 'Open',
      view: 'settings',
      title: 'Settings',
      detail: 'Runtimes, autonomy, sound and display',
      keywords: 'setup permissions'
    },
    {
      kind: 'Open',
      view: 'journal',
      title: 'Journal',
      detail: 'Selected mech, personality and memory'
    },
    { kind: 'Open', view: 'recenter', title: 'Recenter bay', detail: 'Reset zoom and position' }
  )
  for (const m of state.companions)
    commands.push({
      kind: 'Select',
      id: m.id,
      title: m.name,
      detail: RUNTIME_NAMES[m.runtime ?? m.family]
    })
  for (const f of state.facilities)
    commands.push({
      kind: f.path ? 'Browse' : 'Link',
      id: f.id,
      title: f.name,
      detail: f.path || 'Choose a project folder',
      keywords: 'files'
    })
  for (const d of boardOrder(state.deployments)) {
    const { mech, project } = missionNames(state, d)
    const action = isOpen(d.status) ? 'Log' : 'Review'
    commands.push({
      kind: action,
      id: d.id,
      title: d.taskPrompt,
      detail: [mech, project, STATUS_LABELS[d.status], reviewed.has(d.id) ? 'Reviewed' : '']
        .filter(Boolean)
        .join(' · '),
      keywords: [d.summary, ...(d.diffFiles ?? []).map((f) => f.path)].join(' ')
    })
  }
  return commands
}

// Store only acknowledged mission IDs. A missing or unreadable index must never hide work.
export function loadReviewed(key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(value)) return new Set(value.filter((id) => typeof id === 'string'))
  } catch {
    /* local storage may be unavailable */
  }
  return new Set()
}
