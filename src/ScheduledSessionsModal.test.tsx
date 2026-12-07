/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it } from "vitest"
import { ScheduledSessionsModal } from "./ScheduledSessionsModal"
import type { SessionSummary } from "./types"

const project = "/synthetic/project"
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
          projectName="Exact project"
          projectPath={project}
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
