/** @vitest-environment jsdom */
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readSavedAnswerPreview, readSavedAnswerPreviews } from "./api"
import { SavedAnswerComparison } from "./SavedAnswerComparison"
import type {
  SavedAnswerPreview,
  SavedAnswerPreviewBatch,
  SessionSummary,
  WorkspaceSummary,
} from "./types"

vi.mock("./api", () => ({ readSavedAnswerPreview: vi.fn(), readSavedAnswerPreviews: vi.fn() }))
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
const readRecent = vi.mocked(readSavedAnswerPreviews)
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
    readRecent.mockReset()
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

  const singleMode = () =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "One session",
    )!
  const twoMode = () =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Two sessions",
    )!
  const readCaptured = () =>
    container.querySelector<HTMLButtonElement>(".answer-comparison-read-captured")!
  const capture = (
    answers: SavedAnswerPreview[],
    flags: Partial<SavedAnswerPreviewBatch> = {},
  ): SavedAnswerPreviewBatch => ({ answers, partial: false, olderOmitted: false, ...flags })
  const openSingle = async (sessions = [first, second, other]) => {
    await show(sessions)
    await act(async () => singleMode().click())
    expect(container.querySelectorAll("select")).toHaveLength(1)
  }

  it("compares distinct captured answers from one exact session with one explicit read", async () => {
    readRecent.mockResolvedValue(
      capture([
        preview("Exact A", {
          authorModel: { id: "model-a", provider: "provider-a" },
          recordedTokens: { input: 101, cacheRead: 20, cacheWrite: 0, output: 3 },
          recordedTiming: { requestMs: 1000, firstTokenMs: 10 },
        }),
        preview("Exact B", {
          authorModel: { id: "model-b", provider: "provider-b" },
          recordedTokens: { input: 202, cacheRead: 30, cacheWrite: 0, output: 4 },
          recordedTiming: { requestMs: 2000, firstTokenMs: 20 },
        }),
        preview("Later unrelated C", { authorModel: { id: "later", provider: null } }),
      ]),
    )
    await openSingle()
    expect(readCaptured().disabled).toBe(true)
    expect(container.textContent).not.toContain("other-project")
    await choose(0, first.filePath)
    expect(readRecent).not.toHaveBeenCalled()
    await act(async () => readCaptured().click())
    expect(readRecent).toHaveBeenCalledExactlyOnceWith(
      first.filePath,
      first.id,
      workspace.key,
      first.createdAt,
      first.cwd,
    )
    expect(read).not.toHaveBeenCalled()
    expect(bodies()).toEqual([])
    expect(container.querySelectorAll("select")).toHaveLength(3)
    await choose(1, "0")
    expect(
      [...container.querySelectorAll("select")[2].options].find((option) => option.value === "0")
        ?.disabled,
    ).toBe(true)
    await choose(2, "0")
    expect(bodies()).toEqual(["Exact A"])
    await choose(2, "1")
    expect(bodies()).toEqual(["Exact A", "Exact B"])
    expect(
      [...container.querySelectorAll(".answer-comparison-model")].map((e) => e.textContent),
    ).toEqual([
      "Model for this answer: provider-a / model-a",
      "Model for this answer: provider-b / model-b",
    ])
    const sides = container.querySelectorAll(".answer-comparison-side")
    expect(sides[0].querySelector(".answer-comparison-tokens dd")?.textContent).toBe("121")
    expect(sides[1].querySelector(".answer-comparison-tokens dd")?.textContent).toBe("232")
    expect(
      [...sides[0].querySelectorAll(".answer-comparison-timings dd")].map((e) => e.textContent),
    ).toEqual(["10 ms", "1 s"])
    expect(
      [...sides[1].querySelectorAll(".answer-comparison-timings dd")].map((e) => e.textContent),
    ).toEqual(["20 ms", "2 s"])
    await choose(2, "2")
    expect(bodies()).toEqual(["Exact A", "Later unrelated C"])
    expect(readRecent).toHaveBeenCalledTimes(1)
    const repeat = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      cancelable: true,
      bubbles: true,
    })
    await act(async () => readCaptured().dispatchEvent(repeat))
    expect(repeat.defaultPrevented).toBe(true)
    expect(readRecent).toHaveBeenCalledTimes(1)
    await act(async () => twoMode().click())
    expect(container.querySelectorAll("select")).toHaveLength(2)
    expect(read).not.toHaveBeenCalled()
  })

  it.each([
    {
      change: "identity and timestamp",
      pending: { createdAt: "2026-12-01T00:00:00Z" },
      loaded: { updatedAt: 8 },
    },
    { change: "file size alone", pending: { fileSizeBytes: 240 }, loaded: { fileSizeBytes: 240 } },
  ])("discards pending and loaded captures on changes to $change", async ({ pending, loaded }) => {
    const original = { ...first, fileSizeBytes: 120 }
    let finish!: (value: SavedAnswerPreviewBatch) => void
    readRecent.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await openSingle([original, second, other])
    await choose(0, original.filePath)
    const button = readCaptured()
    await act(async () => button.click())
    expect(readCaptured().disabled).toBe(true)
    expect(twoMode().disabled).toBe(true)
    // Returning to the original catalog revision must not restore a pending capture.
    await show([{ ...original, ...pending }, second, other])
    expect(button.isConnected).toBe(false)
    await show([original, second, other])
    await act(async () => finish(capture([preview("obsolete A"), preview("obsolete B")])))
    expect(bodies()).toEqual([])
    expect(container.querySelectorAll("select")).toHaveLength(1)
    expect(readRecent).toHaveBeenCalledTimes(1)
    expect(readCaptured().disabled).toBe(false)
    readRecent.mockResolvedValue(capture([preview("fresh A"), preview("fresh B")]))
    await act(async () => readCaptured().click())
    await choose(1, "0")
    await choose(2, "1")
    expect(bodies()).toEqual(["fresh A", "fresh B"])
    await show([{ ...original, ...loaded }, second, other])
    expect(bodies()).toEqual([])
    expect(container.textContent).toContain("The saved history changed. Read recent answers again.")
    expect(readRecent).toHaveBeenCalledTimes(2)
    await show([original, second, other])
    expect(bodies()).toEqual([])
  })

  it("retires the native read activation node across strict revision or identity ABA, not harmless metadata or a read response", async () => {
    await openSingle()
    await choose(0, first.filePath)
    const original = readCaptured()
    original.focus()
    await show([{ ...first, title: "harmless title" }, second, other])
    expect(readCaptured()).toBe(original)
    expect(document.activeElement).toBe(original)
    await show([{ ...first, updatedAt: 2 }, second, other])
    const revised = readCaptured()
    expect(revised).not.toBe(original)
    expect(original.isConnected).toBe(false)
    await act(async () => original.click())
    expect(readRecent).not.toHaveBeenCalled()
    await show([{ ...first, id: "replacement", createdAt: "2026-12-01T00:00:00Z" }, second, other])
    const unavailable = readCaptured()
    expect(unavailable).not.toBe(revised)
    expect(unavailable.disabled).toBe(true)
    await show([{ ...first, updatedAt: 2 }, second, other])
    const restored = readCaptured()
    expect(restored).not.toBe(revised)
    expect(restored).not.toBe(unavailable)
    expect(restored.disabled).toBe(false)
    await act(async () => revised.click())
    expect(readRecent).not.toHaveBeenCalled()
    await choose(0, second.filePath)
    expect(readCaptured()).not.toBe(restored)
    await choose(0, first.filePath)
    const fresh = readCaptured()
    expect(fresh).not.toBe(restored)
    let finish!: (value: SavedAnswerPreviewBatch) => void
    readRecent.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await act(async () => fresh.click())
    expect(readCaptured()).toBe(fresh)
    expect(fresh.disabled).toBe(true)
    await act(async () => finish(capture([preview("A"), preview("B")])))
    expect(readCaptured()).toBe(fresh)
    expect(fresh.disabled).toBe(false)
    expect(readRecent).toHaveBeenCalledExactlyOnceWith(
      first.filePath,
      first.id,
      workspace.key,
      first.createdAt,
      first.cwd,
    )
  })

  it("reports incomplete/cropped/omitted captures, empty and invalid responses without extra reads", async () => {
    readRecent
      .mockResolvedValueOnce(
        capture(
          [
            preview("clipped", { partial: true, cropped: true }),
            preview("second", { partial: true }),
          ],
          { partial: true, olderOmitted: true },
        ),
      )
      .mockResolvedValueOnce(capture([]))
      .mockResolvedValueOnce(capture(Array.from({ length: 9 }, () => preview("overflow"))))
      .mockResolvedValueOnce(capture([preview("😀".repeat(32_769)), preview("small")]))
    await openSingle()
    await choose(0, first.filePath)
    await act(async () => readCaptured().click())
    await choose(1, "0")
    expect(container.textContent).toContain("only partially read")
    expect(container.textContent).toContain("Earlier answers found in the read regions are omitted")
    expect(container.textContent).toContain("Only the beginning of this long answer is shown.")
    await act(async () => readCaptured().click())
    expect(container.textContent).toContain("Fewer than two completed text answers")
    expect(bodies()).toEqual([])
    for (let i = 0; i < 2; i++) {
      await act(async () => readCaptured().click())
      expect(container.textContent).toContain(
        "The session could not be read or is no longer available.",
      )
      expect(container.querySelectorAll("select")).toHaveLength(1)
    }
    expect(readRecent).toHaveBeenCalledTimes(4)
    expect(read).not.toHaveBeenCalled()
  })

  it("does not offer ambiguous literal session paths or foreign project candidates in one-session mode", async () => {
    await openSingle([first, { ...first, id: "replacement" }, second, other])
    expect(
      [...container.querySelectorAll("select")[0].options].map((option) => option.value),
    ).toEqual(["", second.filePath])
    expect(readRecent).not.toHaveBeenCalled()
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
