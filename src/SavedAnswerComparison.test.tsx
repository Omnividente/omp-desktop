/** @vitest-environment jsdom */
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readSavedAnswerPreview } from "./api"
import { SavedAnswerComparison } from "./SavedAnswerComparison"
import type { SavedAnswerPreview, SessionSummary, WorkspaceSummary } from "./types"

vi.mock("./api", () => ({ readSavedAnswerPreview: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const workspace: WorkspaceSummary = {
  key: "project-a",
  name: "Synthetic A",
  path: "/synthetic/a",
  pinned: false,
  sessionCount: 3,
  lastActive: 100,
}

function session(file: string, values: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "same-id",
    title: "Same title",
    pinnedTitle: null,
    cwd: workspace.path,
    projectKey: workspace.key,
    filePath: `/synthetic/${file}.jsonl`,
    parentSessionPath: null,
    createdAt: "2026-11-30T00:00:00Z",
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
    ...values,
  }
}
function preview(body: string, flags: Partial<SavedAnswerPreview> = {}): SavedAnswerPreview {
  return {
    body,
    timestamp: "2026-11-30T12:00:00Z",
    authorModel: null,
    recordedTokens: null,
    recordedTiming: null,
    partial: false,
    cropped: false,
    ...flags,
  }
}

let container: HTMLDivElement
let root: Root
let opener: HTMLButtonElement
const read = vi.mocked(readSavedAnswerPreview)
const first = session("first")
const second = session("second")
const other = session("other-project", { projectKey: "project-b" })

async function show(sessions: SessionSummary[], close = vi.fn()) {
  await act(async () =>
    root.render(
      <StrictMode>
        <SavedAnswerComparison
          lang="en"
          onClose={close}
          platform="linux"
          sessions={sessions}
          workspace={workspace}
        />
      </StrictMode>,
    ),
  )
}

const choose = async (side: number, path: string) => {
  const select = container.querySelectorAll("select")[side]
  await act(async () => {
    select.value = path
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
const compare = () =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === "Read answers")!
const bodies = () => [...container.querySelectorAll("pre")].map((pre) => pre.textContent)

describe("Compare saved answers", () => {
  beforeEach(() => {
    read.mockReset()
    container = document.createElement("div")
    opener = document.createElement("button")
    document.body.append(opener, container)
    opener.focus()
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    expect(document.activeElement).toBe(opener)
    opener.remove()
    container.remove()
  })

  it("withdraws displayed text if the discovered file is now another session with the same ID", async () => {
    read.mockResolvedValue(preview("previous snapshot"))
    await show([first, second])
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    await act(async () => compare().click())
    expect(bodies()).toHaveLength(2)
    await show([{ ...first, createdAt: "2026-12-01T00:00:00Z" }, second])
    expect(bodies()).toEqual([])
    expect(compare().disabled).toBe(true)
  })

  it("reads only two explicitly selected project paths even when titles and IDs match", async () => {
    read
      .mockResolvedValueOnce(preview("FIRST <script> plain text"))
      .mockResolvedValueOnce(preview("SECOND"))
    await show([first, second, other, session("no-dialogue", { hasMessages: false })])
    expect(compare().disabled).toBe(true)
    expect(container.textContent).not.toContain("other-project")
    expect(container.textContent).not.toContain("no-dialogue")
    await choose(0, first.filePath)
    expect(
      [...container.querySelectorAll("select")[1].options].find(
        (item) => item.value === first.filePath,
      )?.disabled,
    ).toBe(true)
    await choose(1, first.filePath)
    expect(compare().disabled).toBe(true)
    await choose(1, second.filePath)
    expect(read).not.toHaveBeenCalled()
    await act(async () => compare().click())
    expect(read.mock.calls).toEqual([
      [first.filePath, first.id, workspace.key, first.createdAt],
      [second.filePath, second.id, workspace.key, second.createdAt],
    ])
    expect(bodies()).toEqual(["FIRST <script> plain text", "SECOND"])
    expect(container.querySelector("script")).toBeNull()
    expect(container.textContent).toContain(first.filePath)
    expect(container.textContent).toContain(second.filePath)
    await choose(0, "")
    expect(bodies()).toEqual([])
    expect(compare().disabled).toBe(true)
  })

  it("labels each saved reply with its own model, not the session model", async () => {
    read
      .mockResolvedValueOnce(
        preview("A", { authorModel: { id: "shared", provider: "provider-a" } }),
      )
      .mockResolvedValueOnce(
        preview("B", { authorModel: { id: "shared", provider: "provider-b" } }),
      )
      .mockResolvedValueOnce(preview("Old A"))
      .mockResolvedValueOnce(preview("Old B", { authorModel: { id: "stored-id", provider: null } }))
    await show([
      { ...first, model: "current/session-model-a" },
      { ...second, model: "current/session-model-b" },
    ])
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    await act(async () => compare().click())
    const labels = () =>
      [...container.querySelectorAll(".answer-comparison-model")].map((node) => node.textContent)
    expect(labels()).toEqual([
      "Model for this answer: provider-a / shared",
      "Model for this answer: provider-b / shared",
    ])
    await act(async () => compare().click())
    expect(labels()).toEqual([
      "Model for this answer: not recorded",
      "Model for this answer: stored-id (provider not recorded)",
    ])
    expect(container.textContent).not.toContain("current/session-model")
  })

  it("separates cache from recorded input and never puts zeroes on an unknown answer", async () => {
    read
      .mockResolvedValueOnce(
        preview("A", {
          recordedTokens: { input: 11_123, cacheRead: 499_000, cacheWrite: 0, output: 17 },
        }),
      )
      .mockResolvedValueOnce(preview("B"))
    await show([first, second])
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    await act(async () => compare().click())
    const sides = container.querySelectorAll(".answer-comparison-side")
    expect(sides[0].textContent).toContain("Tokens recorded by OMP (not a quota)")
    expect(
      [...sides[0].querySelectorAll(".answer-comparison-tokens div")].map((row) => row.textContent),
    ).toEqual(["Input including cache510,123", "Cache read499,000", "Cache write0", "Output17"])
    expect(sides[1].textContent).toContain("Token data for this answer is unavailable.")
    expect(sides[1].querySelector(".answer-comparison-tokens")).toBeNull()
  })

  it("shows each selected answer's own recorded request measurements beside model and tokens", async () => {
    read
      .mockResolvedValueOnce(
        preview("A", {
          authorModel: { id: "model-a", provider: "provider-a" },
          recordedTiming: { requestMs: 1234.5, firstTokenMs: 250.25 },
        }),
      )
      .mockResolvedValueOnce(
        preview("B", {
          authorModel: { id: "model-b", provider: "provider-b" },
          recordedTiming: { requestMs: 5200 },
          partial: true,
        }),
      )
    await show([first, second])
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    expect(container.querySelector(".answer-comparison-timings")).toBeNull()
    await act(async () => compare().click())
    const values = () =>
      [...container.querySelectorAll(".answer-comparison-timings")].map((table) =>
        [...table.querySelectorAll("dd")].map((node) => node.textContent),
      )
    expect(values()).toEqual([
      ["250.3 ms", "1.2 s"],
      ["Not recorded", "5.2 s"],
    ])
    expect(container.textContent).toContain("Timings recorded by OMP")
    expect(container.textContent).toContain("The first token may not be the first visible text")
    expect(container.textContent).toContain("Request time is not total turn time")
    expect(container.textContent).toContain("history was only partially read")
    expect(read).toHaveBeenCalledTimes(2)
    await show([{ ...first, createdAt: "2026-12-01T00:00:00Z" }, second])
    expect(values()).toEqual([])
    expect(compare().disabled).toBe(true)
  })

  it("does not display absent, contradictory or invalid timing as a measured value", async () => {
    await show([first, second])
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    const values = () =>
      [...container.querySelectorAll(".answer-comparison-timings")].map((table) =>
        [...table.querySelectorAll("dd")].map((node) => node.textContent),
      )
    for (const invalid of [0, -1, Infinity, NaN, 0x100000000]) {
      read
        .mockResolvedValueOnce(
          preview("invalid duration", { recordedTiming: { requestMs: invalid, firstTokenMs: 1 } }),
        )
        .mockResolvedValueOnce(preview("missing duration"))
      await act(async () => compare().click())
      expect(values()).toEqual([
        ["Not recorded", "Not recorded"],
        ["Not recorded", "Not recorded"],
      ])
    }
    read
      .mockResolvedValueOnce(
        preview("contradictory first", { recordedTiming: { requestMs: 500, firstTokenMs: 501 } }),
      )
      .mockResolvedValueOnce(
        preview("small", { recordedTiming: { requestMs: 500, firstTokenMs: 0.025 } }),
      )
    await act(async () => compare().click())
    expect(values()).toEqual([
      ["Not recorded", "500 ms"],
      ["< 0.1 ms", "500 ms"],
    ])
    read
      .mockResolvedValueOnce(preview("", { recordedTiming: { requestMs: 300, firstTokenMs: 200 } }))
      .mockRejectedValueOnce(new Error("unavailable"))
    await act(async () => compare().click())
    expect(values()).toEqual([])
  })

  it("refuses stale identity, keeps an independently readable answer, and labels partial history and crop", async () => {
    read
      .mockResolvedValueOnce(preview("Bounded preview", { partial: true, cropped: true }))
      .mockRejectedValueOnce(new Error("identity changed: private diagnostic"))
    await show([first, second])
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    await act(async () => compare().click())
    expect(bodies()).toEqual(["Bounded preview"])
    expect(container.textContent).toContain("history was only partially read")
    expect(container.textContent).toContain("beginning of this long answer")
    expect(container.textContent).toContain("could not be read")
    expect(container.textContent).not.toContain("private diagnostic")
    await show([first, { ...second, id: "replacement" }])
    expect(compare().disabled).toBe(true)
  })

  it("starts one pair while pending and can be dismissed before the read resolves", async () => {
    let finish!: (response: SavedAnswerPreview) => void
    read.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    read.mockRejectedValueOnce(new Error("/raw-private-diagnostic"))
    const close = vi.fn()
    await show([first, second], close)
    await choose(0, first.filePath)
    await choose(1, second.filePath)
    await act(async () => {
      compare().click()
      compare().click()
    })
    expect(compare().disabled).toBe(true)
    expect(container.textContent).toContain("Reading saved answers")
    expect(read).toHaveBeenCalledTimes(2)
    const panel = container.querySelector<HTMLElement>('[role="dialog"]')!
    await act(async () =>
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(close).toHaveBeenCalledTimes(1)
    await act(async () => {
      root.render(null)
      finish(preview("Late answer"))
    })
    await show([first, second])
    expect(bodies()).toEqual([])
    expect(container.textContent).not.toContain("raw-private-diagnostic")
  })

  it("filters the whole catalog but renders a bounded list and keeps the selected session", async () => {
    const items = Array.from({ length: 60 }, (_, index) =>
      session(String(index), { title: String(index), updatedAt: index }),
    )
    await show(items)
    expect(container.querySelectorAll("select")[0].options).toHaveLength(51)
    expect(container.textContent).toContain("Up to 50")
    await choose(0, items[59].filePath)
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "0.jsonl",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const selects = container.querySelectorAll("select")
    expect(selects[0].value).toBe(items[59].filePath)
    expect([...selects[1].options].some((item) => item.value === items[0].filePath)).toBe(true)
    expect(selects[1].options.length).toBeLessThan(12)
    expect(read).not.toHaveBeenCalled()
  })
})
