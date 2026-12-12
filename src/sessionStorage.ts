import type { SessionSummary, WorkspaceSummary } from "./types"

const RANKING_LIMIT = 6

type Workspace = Pick<WorkspaceSummary, "key" | "name" | "path">
type Session = Pick<SessionSummary, "filePath" | "fileSizeBytes" | "projectKey" | "title">
type ProjectItem = Workspace & { bytes: number }
type FileItem = { path: string; title: string; bytes: number; projectName: string }

export function summarizeSessionStorage(
  workspaces: readonly Workspace[],
  sessions: readonly Session[],
) {
  const visible = new Map(workspaces.map((workspace) => [workspace.key, workspace]))
  const byProject = new Map<string, ProjectItem>()
  const seen = new Set<string>()
  const files: FileItem[] = []
  let known = 0
  let unknown = 0
  let totalBytes = 0
  for (const session of sessions) {
    const workspace = visible.get(session.projectKey)
    if (!workspace || seen.has(session.filePath)) continue
    seen.add(session.filePath)
    const bytes = session.fileSizeBytes
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
      unknown += 1
      continue
    }
    known += 1
    totalBytes += bytes
    const project = byProject.get(workspace.key) ?? { ...workspace, bytes: 0 }
    project.bytes += bytes
    byProject.set(workspace.key, project)
    const file = {
      path: session.filePath,
      title: session.title,
      bytes,
      projectName: workspace.name,
    }
    const ahead = files.findIndex((item) => item.bytes < bytes)
    if (ahead !== -1) files.splice(ahead, 0, file)
    else if (files.length < RANKING_LIMIT) files.push(file)
    if (files.length > RANKING_LIMIT) files.pop()
  }
  if (known === 0 && unknown === 0) return null
  return {
    known,
    unknown,
    totalBytes,
    projects: [...byProject.values()].sort((a, b) => b.bytes - a.bytes).slice(0, RANKING_LIMIT),
    files,
  }
}
