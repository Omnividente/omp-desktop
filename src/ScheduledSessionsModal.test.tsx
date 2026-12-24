/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it } from "vitest"
import { ScheduledSessionsModal } from "./ScheduledSessionsModal"
import type { SessionSummary, WorkspaceSummary } from "./types"

const project = "/synthetic/project"
const workspace: WorkspaceSummary = {
  key: "same-normalized-bucket",
  path: project,
  name: "Exact project",
  sessionCount: 0,
  lastActive: 0,
  pinned: false,
}
function session(id: string, due?: number, cwd = project): SessionSummary {
  return {
    id,
    title: id,
    model: null,
    pinnedTitle: null,
    cwd,
    projectKey: "same-normalized-bucket",
    filePath: `${cwd}/${id}.jsonl`,
    parentSessionPath: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: 1,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: false,
    primaryProviderPinned: false,
    savedSchedule: due === undefined ? undefined : { count: 2, earliestDueAt: due },
  }
}

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

it("shows only positively known exact project schedules in due order and closes to the initiating control", async () => {
  const box = document.createElement("div")
  const trigger = document.createElement("button")
  document.body.append(trigger, box)
  const root = createRoot(box)
  trigger.focus()
  const early = session("Early", Date.UTC(2026, 11, 3, 10))
  const late = session("Late", Date.UTC(2026, 11, 4, 10))
  const alias = session("Alias", Date.UTC(2026, 11, 2, 10), "/synthetic\\project")
  const duplicate = session("Late", late.savedSchedule?.earliestDueAt, "/another")
  const render = (sessions: SessionSummary[]) =>
    act(async () =>
      root.render(
        <ScheduledSessionsModal
          language="en"
          onClose={() => root.render(null)}
          workspace={workspace}
          workspaces={[workspace]}
          sessions={sessions}
        />,
      ),
    )
  try {
    await render([late, alias, early, session("Unknown")])
    function titles() {
      return Array.from(box.querySelectorAll("li strong"), (el) => el.textContent)
    }
    const panel = box.querySelector<HTMLElement>('[role="dialog"]')!
    expect(document.activeElement).toBe(panel)
    expect(titles()).toEqual(["Early", "Late"])
    expect(box.textContent).toContain("2 saved · next")
    expect(box.textContent).toContain("Incomplete files may be omitted")
    await render([{ ...early, savedSchedule: undefined }, alias, late, duplicate])
    expect(titles()).toEqual([])
    expect(box.textContent).toContain("No matching saved schedules found")
    await act(async () =>
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(box.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  } finally {
    await act(async () => root.unmount())
    trigger.remove()
    box.remove()
  }
})

it("scopes all saved queues to unique visible project/path identities, preserves current semantics and follows refresh", async () => {
  const box = document.createElement("div")
  const trigger = document.createElement("button")
  document.body.append(trigger, box)
  const root = createRoot(box)
  trigger.focus()
  const makeProject = (key: string, path: string, patch: Partial<WorkspaceSummary> = {}) => ({
    ...workspace,
    key,
    path,
    name: "Repeated project",
    ...patch,
  })
  const a = { ...workspace, name: "Repeated project" }
  const b = makeProject("other", "/synthetic/other")
  const missing = makeProject("missing", "/synthetic/missing", { directoryMissing: true })
  const offline = makeProject("offline", "/synthetic/offline", { favoriteUnavailable: true })
  const hidden = makeProject("hidden", "/synthetic/hidden")
  const amb1 = makeProject("ambiguous", "/synthetic/first")
  const amb2 = makeProject("ambiguous", "/synthetic/second")
  const path1 = makeProject("path1", "/synthetic/alias")
  const path2 = makeProject("path2", "/synthetic/alias")
  const catalog = [a, b, missing, offline, amb1, amb2, path1, path2]
  const at = Date.UTC(2026, 11, 24)
  const row = (w: WorkspaceSummary, id: string, title: string, due?: number) => ({
    ...session(id, due, w.path),
    projectKey: w.key,
    title,
  })
  // ID reuse in two independent exact projects is not ambiguity in either one.
  const current = row(a, "shared", "Current queue", at + 3000)
  const earlier = row(b, "shared", "Earlier queue", at + 1000)
  const currentDuplicatePath = row(a, "literal", "Current literal path", at + 5000)
  const otherDuplicatePath = {
    ...row(b, "literal-other", "Duplicate literal path", at - 1000),
    filePath: currentDuplicatePath.filePath,
  }
  const localDuplicates = row(b, "duplicate", "Ambiguous ID", at - 2000)
  const wrongCwd = {
    ...row(b, "duplicate", "Wrong cwd duplicate", at - 3000),
    cwd: "/synthetic\\other",
  }
  const absent = row(b, "cancelled", "Cancelled or unknown", undefined)
  const invalidWorkspace = row(amb1, "ambiguous-key", "Ambiguous project key", at - 4000)
  const invalidProjectPath = row(path1, "ambiguous-path", "Ambiguous project path", at - 5000)
  const vanished = row(missing, "missing", "Visible missing folder", at + 2000)
  const omitted = [
    row(hidden, "hidden", "Hidden queue", at - 5000),
    row(offline, "offline", "Unavailable favorite", at - 6000),
    row(b, "unknown", "Incomplete history", undefined),
    invalidWorkspace,
    invalidProjectPath,
    localDuplicates,
    wrongCwd,
    absent,
    otherDuplicatePath,
  ]
  const allSessions = [current, earlier, currentDuplicatePath, vanished, ...omitted]
  const render = (workspaces = catalog, sessions = allSessions) =>
    act(() =>
      root.render(
        <ScheduledSessionsModal
          language="en"
          onClose={() => root.render(null)}
          workspace={a}
          workspaces={workspaces}
          sessions={sessions}
        />,
      ),
    )
  try {
    render()
    const panel = box.querySelector<HTMLElement>('[role="dialog"]')!
    const select = panel.querySelector<HTMLSelectElement>("select")!
    const titles = () => [...panel.querySelectorAll("ol li strong")].map((el) => el.textContent)
    expect(select.value).toBe("project")
    // Existing current-project scope still counts IDs within its project bucket.
    expect(titles()).toEqual(["Current queue", "Current literal path"])
    const choose = (value: string) =>
      act(() => {
        select.focus()
        select.value = value
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
    choose("all")
    expect(titles()).toEqual(["Earlier queue", "Visible missing folder", "Current queue"])
    expect(panel.textContent).toContain("Sessions shown with saved queues: 3.")
    const rows = [...panel.querySelectorAll("ol li")]
    expect(rows[0].textContent).toContain(b.name + " · " + b.path)
    expect(rows[2].textContent).toContain(a.name + " · " + a.path)
    expect(rows[0].textContent).toContain(earlier.filePath)
    expect(panel.textContent).toContain("not live delivery status")
    expect(panel.textContent).toContain("An absent entry does not establish an empty queue.")
    expect(document.activeElement).toBe(select)
    // An updated saved snapshot clears one queue; hidden project disappears.
    render(
      catalog.filter((item) => item.key !== missing.key),
      allSessions.map((item) => (item === earlier ? { ...item, savedSchedule: undefined } : item)),
    )
    expect(select.value).toBe("all")
    expect(titles()).toEqual(["Current queue"])
    expect(document.activeElement).toBe(select)
    // A later validated snapshot is reflected in the same scope; no stale results.
    render(
      catalog,
      allSessions.map((item) =>
        item === earlier
          ? {
              ...item,
              savedSchedule: { count: 4, earliestDueAt: at + 4000 },
            }
          : item,
      ),
    )
    expect(titles()).toEqual(["Visible missing folder", "Current queue", "Earlier queue"])
    expect(panel.textContent).toContain("4 saved")
    choose("project")
    expect(titles()).toEqual(["Current queue", "Current literal path"])
    expect(document.activeElement).toBe(select)
    act(() =>
      select.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(panel.isConnected).toBe(true)
    panel.focus()
    await act(async () =>
      panel.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(panel.isConnected).toBe(false)
    expect(document.activeElement).toBe(trigger)
  } finally {
    act(() => root.unmount())
    trigger.remove()
    box.remove()
  }
})
