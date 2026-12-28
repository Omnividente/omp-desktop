/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { SessionNextStepsPanel } from "./SessionNextSteps"
import type { NextStepsState } from "./sessionNextStepStore"
import type { SessionSummary, WorkspaceSummary } from "./types"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it("does not resolve a collapsed catalogue, scans once on expansion and scans neither old nor new catalogue while closed", () => {
  const cwd = "/fixture"
  const workspace: WorkspaceSummary = {
    key: "work",
    name: "Fixture",
    path: cwd,
    pinned: true,
    sessionCount: 100,
    lastActive: 1,
  }
  const sessions: SessionSummary[] = Array.from({ length: 100 }, (_, i) => ({
    id: `same-${i}`,
    title: "Same title",
    cwd,
    projectKey: workspace.key,
    filePath: `/histories/${i}.jsonl`,
    pinnedTitle: null,
    parentSessionPath: null,
    createdAt: "2026-01-01",
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const state: NextStepsState = {
    status: "ready",
    revision: "fixture",
    generation: 1,
    notes: sessions.slice(-4).map((session) => ({ identity: session, text: `Note ${session.id}` })),
  }
  const measured = (rows: SessionSummary[]) => {
    let visits = 0
    const catalogue = new Proxy(rows, {
      get(target, key, receiver) {
        if (key === Symbol.iterator)
          return function* () {
            for (const row of target) {
              visits++
              yield row
            }
          }
        return Reflect.get(target, key, receiver)
      },
    })
    return { catalogue, visits: () => visits }
  }
  const first = measured(sessions),
    second = measured([...sessions])
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const render = (rows: readonly SessionSummary[]) =>
    act(() =>
      root.render(
        <SessionNextStepsPanel
          state={state}
          epoch={0}
          change={() => "saved"}
          retry={vi.fn()}
          sessions={rows}
          workspaces={[workspace]}
          onRead={vi.fn()}
          lang="en"
        />,
      ),
    )
  try {
    render(first.catalogue)
    expect(first.visits()).toBe(0)
    expect(container.querySelector(".next-step-row")).toBeNull()
    const summary = container.querySelector("summary")!
    act(() => summary.click())
    expect(first.visits()).toBe(100)
    expect(container.querySelectorAll(".next-step-row")).toHaveLength(4)
    act(() => summary.click())
    expect(first.visits()).toBe(100)
    render(second.catalogue)
    expect(second.visits()).toBe(0)
    expect(container.querySelector(".next-step-row")).toBeNull()
    act(() => summary.click())
    expect(second.visits()).toBe(100)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
