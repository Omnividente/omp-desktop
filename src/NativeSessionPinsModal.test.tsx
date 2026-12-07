/** @vitest-environment jsdom */
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { NativeSessionPinsModal } from "./NativeSessionPinsModal"
import { pickNativeSessionPins } from "./api"
import type { SessionSummary } from "./types"

vi.mock("./api", () => ({ pickNativeSessionPins: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function saved(id: string, projectKey = "a", updatedAt = 0): SessionSummary {
  return {
    id,
    projectKey,
    cwd: `/fixture/${projectKey}`,
    title: `Session ${projectKey} ${id}`,
    filePath: `/fixture/history/${projectKey}-${id}.jsonl`,
    pinnedTitle: null,
    parentSessionPath: null,
    createdAt: "2026-12-01",
    updatedAt,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }
}

let host: HTMLDivElement
let root: Root
const locateSession = vi.fn()
const close = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function render(inventory: SessionSummary[], project = "a") {
  await act(async () =>
    root.render(
      <StrictMode>
        <NativeSessionPinsModal
          key={project}
          inventory={inventory}
          language="en"
          workspaceKey={project}
          workspaceName={`Project ${project}`}
          onClose={close}
          workspacePath={`/fixture/${project}`}
          onLocate={locateSession}
        />
      </StrictMode>,
    ),
  )
}
function button(label: string) {
  const match = Array.from(host.querySelectorAll("button")).find(
    (node) => node.textContent === label || node.getAttribute("aria-label") === label,
  )
  expect(match).toBeDefined()
  return match!
}
async function press(label: string) {
  await act(async () => button(label).click())
}

it("reads only after choosing and shows unambiguous exact pins from this project, in recency order", async () => {
  const old = saved("old", "a", 1)
  const recent = saved("recent", "a", 5)
  await render([
    old,
    recent,
    saved("other", "b", 7),
    saved("duplicate", "a", 10),
    saved("duplicate", "b", 11),
    saved("wrongCase"),
    { ...saved("codex-only"), source: "codex" },
    { ...saved("different-folder"), cwd: "/fixture\\a" },
  ])
  expect(pickNativeSessionPins).not.toHaveBeenCalled()
  vi.mocked(pickNativeSessionPins).mockResolvedValueOnce([
    "old",
    "recent",
    "other",
    "duplicate",
    "WrongCase",
    "codex-only",
    "different-folder",
    "missing",
  ])
  await press("Choose file…")
  expect(
    Array.from(host.querySelectorAll("li button"), (li) => li.getAttribute("aria-label")),
  ).toEqual(["Find in history: Session a recent", "Find in history: Session a old"])
  expect(locateSession).not.toHaveBeenCalled()
  await press("Find in history: Session a old")
  expect(locateSession).toHaveBeenCalledExactlyOnceWith(old)
})

it("ignores an old chooser result when moving to another project, even when returning", async () => {
  let complete!: (result: string[]) => void
  vi.mocked(pickNativeSessionPins).mockImplementationOnce(
    () => new Promise((resolve) => (complete = resolve)),
  )
  const inventory = [saved("one"), saved("two", "b")]
  await render(inventory)
  await act(async () => {
    const choose = button("Choose file…")
    choose.click()
    choose.click()
  })
  expect(pickNativeSessionPins).toHaveBeenCalledTimes(1)
  await render(inventory, "b")
  await render(inventory)
  await act(async () => complete(["one", "two"]))
  expect(host.querySelectorAll("li")).toHaveLength(0)
  expect(locateSession).not.toHaveBeenCalled()
})

it("keeps a snapshot on cancel, but shows an error rather than previously matched rows on failure", async () => {
  await render([saved("one")])
  vi.mocked(pickNativeSessionPins)
    .mockResolvedValueOnce(["one"])
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("not a supported file"))
    .mockResolvedValueOnce([])
  await press("Choose file…")
  await press("Choose file…")
  expect(host.querySelector("li button")?.getAttribute("aria-label")).toBe(
    "Find in history: Session a one",
  )
  await press("Choose file…")
  expect(host.querySelector("li")).toBeNull()
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not read the file")
  await press("Choose file…")
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(host.querySelector('[role="status"]')?.textContent).toContain("No unambiguous matches")
})
