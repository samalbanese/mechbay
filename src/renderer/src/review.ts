import { boardOrder, isTerminal } from '../../shared/mission-queue'
import type { Deployment, Facility } from '../../shared/types'

// Several buildings can point at the same folder. Only fold case on Windows paths.
export function projectIds(id: string, facilities: Facility[]): Set<string> {
  const ids = new Set([id])
  const project = facilities.find((f) => f.id === id)
  if (!project?.path) return ids
  const key = (path: string): string =>
    /^(?:[a-z]:[\\/]|\\\\)/i.test(path)
      ? path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
      : path.replace(/\/+$/, '') || '/'
  const root = key(project.path)
  for (const f of facilities) {
    if (f.path && key(f.path) === root) ids.add(f.id)
  }
  return ids
}

/** Two overlapping snapshots are evidence of a shared path, never proof of which agent wrote it. */
export function sharedFiles(
  run: Deployment,
  history: Deployment[],
  facilities: Facility[] = []
): string[] {
  if (!run.diffFiles?.length || run.completedAt == null || run.neverLaunched) return []
  const ids = projectIds(run.facilityId, facilities)
  const others = new Set<string>()
  for (const other of history) {
    if (
      other.id === run.id ||
      !ids.has(other.facilityId) ||
      other.neverLaunched ||
      other.completedAt == null ||
      other.startedAt >= run.completedAt ||
      run.startedAt >= other.completedAt
    )
      continue
    for (const file of other.diffFiles ?? []) others.add(file.path)
  }
  return run.diffFiles.map((file) => file.path).filter((path) => others.has(path))
}

export function reviewInbox(history: Deployment[], reviewed: ReadonlySet<string>): Deployment[] {
  const pending = boardOrder(history).filter((d) => isTerminal(d.status) && !reviewed.has(d.id))
  const blocked = (d: Deployment): number =>
    Number(d.status === 'failed' || Boolean(d.permissionDenials?.length))
  return pending.sort((a, b) => blocked(b) - blocked(a))
}

export function missionPrompt(objective: string, check: string): string {
  const instruction = check.trim()
  return instruction
    ? objective.trim() +
        '\n\nRequested verification (report the result or explain why you could not check it)\n' +
        instruction
    : objective.trim()
}
