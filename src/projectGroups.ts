import type { WorkspaceSummary } from "./types"

export function workspaceGroupFor(groups: Readonly<Record<string, string>>, path: string): string {
  return Object.hasOwn(groups, path) ? groups[path] : ""
}

export function visibleProjectGroups(
  workspaces: readonly Pick<WorkspaceSummary, "path" | "pinned">[],
  groups: Readonly<Record<string, string>>,
  locale: string,
): string[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" })
  const values = new Set(
    workspaces
      .filter((workspace) => workspace.pinned)
      .map((workspace) => workspaceGroupFor(groups, workspace.path)),
  )
  values.delete("")
  return [...values].sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0))
}

export function workspaceMatchesGroup(groupFilter: string, projectGroup: string): boolean {
  if (groupFilter === "") return true
  if (groupFilter === "ungrouped") return projectGroup === ""
  return groupFilter.startsWith("group:") && groupFilter.slice(6) === projectGroup
}
