/** @vitest-environment jsdom */
import { act, useEffect } from "react"
import { marked } from "marked"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import {
  readScopedSessionTranscript,
  readSessionTranscript,
  readRecordedFileChanges,
  readRecordedFileEdits,
  readSavedSideQuestions,
  listSavedDelegatedAgents,
  readSavedDelegatedDialogue,
  readTranscriptPage,
  openContentLink,
  saveLoadedDialogue,
} from "./api"
import { TranscriptModal } from "./TranscriptModal"
import { useTranscript } from "./useTranscript"
import { t, type Lang } from "./i18n"
import { SEARCH_HIGHLIGHT_LIMIT } from "./transcriptSearch"
import { makeReferenceMark, referenceMarkKey, referenceMarksKey } from "./transcriptReferenceMarks"
import type { SessionSummary, SessionTranscript } from "./types"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("./api", () => ({
  readSessionTranscript: vi.fn(),
  readScopedSessionTranscript: vi.fn(),
  readTranscriptPage: vi.fn(),
  readRecordedFileChanges: vi.fn(),
  readRecordedFileEdits: vi.fn(),
  readSavedSideQuestions: vi.fn(),
  listSavedDelegatedAgents: vi.fn(),
  readSavedDelegatedDialogue: vi.fn(),
  openContentLink: vi.fn().mockResolvedValue(undefined),
  saveLoadedDialogue: vi.fn().mockResolvedValue(null),
  errorMessage: (error: unknown) => String(error),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const session: SessionSummary = {
  id: "synthetic",
  title: "Synthetic transcript",
  pinnedTitle: null,
  cwd: "/tmp/project",
  projectKey: "project",
  filePath: "/tmp/synthetic.jsonl",
  parentSessionPath: null,
  createdAt: "2026-01-01",
  updatedAt: 1,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "test",
  hasMessages: true,
  primaryProviderPinned: false,
}
let transcript: SessionTranscript
let container: HTMLDivElement
let root: Root
let frames: Map<number, FrameRequestCallback>
let nextFrame: number
let sessionNumber = 0
let rowHeights: Map<number, number>
let wrappedRowHeights: Map<number, number>
let wrappedMarkOffsets: Map<string, number>
let plainMarkOffsets: Map<string, number>
let viewportWidth: number
let resizeObservers: Set<() => void>

function Harness({
  hideSearchedEntries = false,
  lang = "en",
  withResumeModel = false,
}: {
  hideSearchedEntries?: boolean
  withResumeModel?: boolean
  lang?: Lang
}) {
  const state = useTranscript(lang)
  const { loadTranscript } = state
  useEffect(() => {
    void loadTranscript(session)
  }, [loadTranscript])
  return (
    <>
      <button onClick={() => void state.loadTranscript(session)}>Open transcript</button>
      <button
        onClick={() =>
          void state.loadTranscriptBookmark(session, {
            path: session.filePath,
            sessionId: session.id,
            createdAt: session.createdAt,
            cwd: session.cwd,
            entryId: "entry-85",
          })
        }
      >
        Open project bookmark
      </button>
      <button
        onClick={() =>
          void state.loadDialogueMatch(session, "needle", {
            byteOffset: "42",
            rowSha256: "a".repeat(64),
          })
        }
      >
        Open matched dialogue
      </button>
      <button onClick={() => void state.loadTranscriptPath(session.filePath)}>
        Read current transcript
      </button>
      <button
        onClick={() =>
          void state.loadTranscript({ ...session, filePath: `${session.filePath}.other` })
        }
      >
        Open other transcript
      </button>
      {state.transcriptSession && (
        <TranscriptModal
          lang={lang}
          {...state}
          initialPosition={state.transcriptInitialPosition}
          initialBookmarkEntryId={state.transcriptBookmarkEntryId}
          bookmarkReader={state.transcriptBookmarkReader}
          initialSourceMode={state.transcriptInitialSourceMode}
          dialogueTarget={state.transcriptDialogueTarget}
          transcriptSession={state.transcriptSession}
          launching={null}
          runtimeAvailable

          resumeModels={
            withResumeModel
              ? [
                  {
                    provider: "fixture",
                    id: "chat",
                    selector: "fixture/chat",
                    name: "Synthetic chat",
                    available: true,
                    status: "available",
                    detail: null,
                    thinking: [],
                  },
                ]
              : undefined
          }
          onResumeWithModel={withResumeModel ? () => undefined : undefined}
          visibleEntries={hideSearchedEntries && state.transcriptSearch ? [] : state.visibleEntries}
          onClose={state.closeTranscript}
          onRefresh={() => void state.refreshTranscript()}
          onReread={() => undefined}
          onError={() => undefined}
          onSearchChange={state.setSearch}
          onClearSearch={() => state.setSearch("")}
          savedBranchAllowed={state.transcriptSavedBranchAllowed}
          onModeChange={state.setMode}
        />
      )}
    </>
  )
}

async function flushFrames() {
  for (let turn = 0; frames.size && turn < 20; turn++) {
    const batch = Array.from(frames.values())
    frames.clear()
    await act(async () => {
      for (const callback of batch) callback(turn)
    })
  }
  expect(frames.size).toBe(0)
}
async function searchFor(query: string) {
  const input = container.querySelector<HTMLInputElement>("input[type=search]")!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await flushFrames()
}
async function click(label: string) {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) =>
      item.getAttribute("aria-label") === label ||
      item.title === label ||
      item.textContent === label,
  )!
  expect(button).toBeDefined()
  await act(async () => button.click())
  await flushFrames()
}
function currentOccurrence() {
  return container.querySelector<HTMLElement>("mark.is-current")
}

async function scrollTo(top: number) {
  const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
  act(() => {
    scroll.scrollTop = top
    scroll.dispatchEvent(new Event("scroll"))
  })
  await flushFrames()
  return scroll
}

function readingRow() {
  return Array.from(container.querySelectorAll<HTMLElement>("article[data-virtual-index]")).find(
    (row) => row.getBoundingClientRect().bottom > 0,
  )!
}

async function resizeTo(width: number, containerFirst = false) {
  await act(async () => {
    viewportWidth = width
    const callbacks = Array.from(resizeObservers)
    if (containerFirst) callbacks.reverse()
    for (const callback of callbacks) callback()
  })
  await flushFrames()
}

beforeEach(async () => {
  vi.clearAllMocks()
  session.filePath = `/tmp/synthetic-${++sessionNumber}.jsonl`
  rowHeights = new Map([[120, 1200]])
  wrappedRowHeights = new Map()
  wrappedMarkOffsets = new Map()
  plainMarkOffsets = new Map()
  viewportWidth = 800
  resizeObservers = new Set()
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      private targets = new Set<Element>()
      private notify: () => void
      constructor(callback: ResizeObserverCallback) {
        this.notify = () =>
          callback(
            Array.from(this.targets, (target) => ({ target }) as ResizeObserverEntry),
            this,
          )
        resizeObservers.add(this.notify)
      }
      observe(target: Element) {
        this.targets.add(target)
      }
      unobserve(target: Element) {
        this.targets.delete(target)
      }
      disconnect() {
        this.targets.clear()
        resizeObservers.delete(this.notify)
      }
    },
  )
  frames = new Map()
  nextFrame = 0
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const scroll = this.closest<HTMLElement>(".transcript-scroll")
    const article = this.closest<HTMLElement>("article")
    let top = article ? Number.parseFloat(article.style.top) - (scroll?.scrollTop ?? 0) : 0
    let height = this.classList.contains("transcript-scroll") ? 480 : 92
    if (this.tagName === "ARTICLE") {
      const index = Number(this.dataset.virtualIndex)
      const wrappedHeight = scroll?.classList.contains("is-code-wrapped")
        ? wrappedRowHeights.get(index)
        : undefined
      height = wrappedHeight ?? rowHeights.get(index) ?? 92
    }
    if (this.tagName === "MARK") {
      const index = this.dataset.matchIndex ?? ""
      const fragments = article?.querySelectorAll(`mark[data-match-index="${index}"]`) ?? []
      const fragment = Array.from(fragments).indexOf(this)
      const offsets = scroll?.classList.contains("is-code-wrapped")
        ? wrappedMarkOffsets
        : plainMarkOffsets
      const offset = offsets.get(`${index}:${fragment}`) ?? offsets.get(index)
      top += offset ?? (index === "1" ? 1050 : 50)
      height = 16
    }
    return {
      x: 0,
      y: top,
      left: 0,
      top,
      right: 800,
      bottom: top + height,
      width: 800,
      height,
      toJSON: () => ({}),
    }
  })
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480)
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => viewportWidth)
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const entries = this.querySelector<HTMLElement>(".transcript-entries")
    return entries ? Number.parseFloat(entries.style.height) : 480
  })
  transcript = {
    session,
    updatedAt: 1,
    truncated: false,
    malformedRecords: 0,
    incompleteLastRecord: false,
    entries: Array.from({ length: 180 }, (_, index) => ({
      id: `entry-${index}`,
      timestamp: "2026-01-01",
      role: "assistant",
      category: "dialogue" as const,
      text:
        index === 0
          ? "  selected\ntext  "
          : index === 120
            ? `needle${"\ncontext".repeat(80)}\nneedle`
            : index === 170
              ? "[needle](local://needle.txt)"
              : `Message ${index}`,
      dialogueText:
        index === 0
          ? "  selected\ntext  "
          : index === 120
            ? null
            : index === 170
              ? "[needle](local://needle.txt)"
              : `Message ${index}`,
    })),
  }
  vi.mocked(readSessionTranscript).mockResolvedValue(transcript)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<Harness />))
  await flushFrames()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(["en", "ru"] as const)(
  "describes the find field with the search scope only while the transcript is bounded (%s)",
  async (lang) => {
    vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, truncated: true })
    await act(async () => root.render(<Harness lang={lang} />))
    await flushFrames()
    await click("Open transcript")
    await searchFor("not-in-the-loaded-transcript")

    const findField = () => container.querySelector<HTMLInputElement>("input[type=search]")!
    expect(findField().getAttribute("aria-label")).toBe(t(lang, "transcriptSearch"))
    const descriptionId = findField().getAttribute("aria-describedby")
    expect(descriptionId).toBeTruthy()
    expect(document.getElementById(descriptionId!)?.textContent).toBe(
      t(lang, "transcriptTruncated"),
    )
    expect(container.textContent).toContain(t(lang, "transcriptNoMatches"))

    vi.mocked(readSessionTranscript).mockResolvedValue(transcript)
    await click("Open transcript")
    expect(findField().getAttribute("aria-describedby")).toBeNull()
    expect(document.getElementById(descriptionId!)).toBeNull()
  },
)

it.each(["ru", "en", "zh"] as const)(
  "shows the audio label only in full history, outside text search and message copy (%s)",
  async (lang) => {
    const marker = t(lang, "transcriptAudioAttachment")
    const caption = "Fixture caption"
    vi.mocked(readSessionTranscript).mockResolvedValue({
      ...transcript,
      entries: [
        {
          id: "audio",
          role: "toolResult",
          timestamp: "",
          text: "",
          dialogueText: null,
          category: "service",
          hasAudio: true,
        },
        {
          id: "mixed",
          role: "user",
          timestamp: "",
          text: caption,
          dialogueText: caption,
          category: "dialogue",
          hasAudio: true,
        },
      ],
    })
    await act(async () => root.render(<Harness lang={lang} />))
    await click("Open transcript")
    const articles = () => Array.from(container.querySelectorAll("article"))
    expect(articles()).toHaveLength(2)
    for (const article of articles()) expect(article.textContent).toContain(marker)
    expect(articles()[0].querySelector("button")).toBeNull()
    await click(t(lang, "copyMarkdown"))
    expect(writeText).toHaveBeenLastCalledWith(caption)
    await searchFor(marker)
    expect(currentOccurrence()).toBeNull()
    await searchFor(caption)
    expect(currentOccurrence()?.closest("article")?.dataset.role).toBe("user")
    await searchFor("")
    await click(t(lang, "transcriptDialogueOnly"))
    expect(articles()).toHaveLength(1)
    expect(articles()[0].textContent).toContain(caption)
    expect(articles()[0].textContent).not.toContain(marker)
  },
)

it.each(["ru", "en", "zh"] as const)(
  "searches literal inline command output only in the service view (%s)",
  async (lang) => {
    const body = "  **build** &amp; 中文\n[log](local://7.log)  "
    const bash = {
      id: "shell",
      role: "bashExecution",
      timestamp: "",
      text: body,
      category: "service",
      dialogueText: null,
      kind: "bashOutputTruncated",
    } as const
    vi.mocked(readSessionTranscript).mockResolvedValue({
      ...transcript,
      entries: [
        {
          ...bash,
          id: "answer",
          role: "assistant",
          dialogueText: body,
          category: "dialogue",
          kind: "message",
        },
        bash,
        { ...bash, id: "older", kind: undefined, text: "older command output" },
      ],
    })
    await act(async () => root.render(<Harness lang={lang} />))
    await click("Open transcript")
    const articles = () => Array.from(container.querySelectorAll("article"))
    const [answer, output, older] = articles()
    expect(answer.querySelector("a")).not.toBeNull()
    expect(output.querySelector("pre")?.textContent).toBe(body)
    expect(output.querySelector("a")).toBeNull()
    expect(output.querySelectorAll("button")).toHaveLength(1)
    expect(output.textContent).toContain(t(lang, "transcriptRoleBashOutput"))
    expect(output.querySelector(".transcript-bash-output-partial")?.textContent).toBe(
      t(lang, "transcriptBashOutputTruncated"),
    )
    expect(older.querySelector(".transcript-bash-output-partial")).toBeNull()
    expect(answer.querySelector(".transcript-bash-output-partial")).toBeNull()
    const reads = vi.mocked(readSessionTranscript).mock.calls.length
    await searchFor("**build**")
    expect(currentOccurrence()?.closest("article")?.dataset.role).toBe("bashExecution")
    await searchFor("")
    await act(async () =>
      output
        .querySelector<HTMLButtonElement>(`[aria-label="${t(lang, "transcriptCopyBashOutput")}"]`)!
        .click(),
    )
    expect(writeText).toHaveBeenLastCalledWith(body)
    await click(t(lang, "transcriptDialogueOnly"))
    expect(articles()).toHaveLength(1)
    expect(articles()[0].dataset.role).toBe("assistant")
    await searchFor("older command output")
    expect(currentOccurrence()).toBeNull()
    expect(readSessionTranscript).toHaveBeenCalledTimes(reads)
    expect(openContentLink).not.toHaveBeenCalled()
  },
)

it("jumps to the last loaded compaction without searching or copying its metadata", async () => {
  const records: SessionTranscript["entries"] = [
    ...transcript.entries.slice(0, 40),
    {
      id: "compaction-1",
      role: "system",
      timestamp: "2026-01-01T00:00:00Z",
      text: "",
      category: "compaction",
      dialogueText: null,
    },
    ...transcript.entries.slice(40, 145),
    {
      id: "compaction-2",
      role: "system",
      timestamp: "2026-01-01T01:00:00Z",
      text: "",
      category: "compaction",
      dialogueText: null,
      contextTokensBefore: 510123,
      contextTokensAfter: 11000,
      compactionMethod: "soft",
      idleCompaction: { trigger: "cold-resume", fallbackFrom: "shake" },
    },
    ...transcript.entries.slice(145),
  ]
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, entries: records })
  await click("Open transcript")
  expect(container.querySelector('[data-category="compaction"]')).toBeNull()
  const reads = vi.mocked(readSessionTranscript).mock.calls.length
  await click("Go to last compaction")
  expect(readingRow().textContent).toContain("Context compacted")
  expect(readingRow().textContent).toContain("510,123")
  expect(readingRow().textContent).toContain("Method: Text summary (soft)")
  expect(readingRow().textContent).toContain("On cold resume")
  expect(readingRow().textContent).toContain("Fallback from: Local trimming (shake)")
  expect(readingRow().textContent).toContain("Estimated tokens after: 11,000")
  expect(readingRow().querySelector("button")).toBeNull()
  for (const metadata of ["510,123", "Text summary", "cold resume", "Local trimming"]) {
    await searchFor(metadata)
    expect(currentOccurrence()).toBeNull()
  }
  await click("Dialogue only")
  expect(container.textContent).not.toContain("Go to last compaction")
  expect(container.querySelector('[data-category="compaction"]')).toBeNull()
  expect(vi.mocked(readSessionTranscript).mock.calls.length).toBe(reads)
  expect(writeText).not.toHaveBeenCalled()
})

it("does not infer a method for an older saved compaction", async () => {
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [
      {
        id: "legacy-compaction",
        role: "system",
        timestamp: "2026-01-01T00:00:00Z",
        text: "",
        category: "compaction",
        dialogueText: null,
      },
      ...transcript.entries.slice(0, 3),
    ],
  })
  await click("Reread file")
  const record = container.querySelector('[data-category="compaction"]')
  expect(record?.textContent).toContain("Method: Unknown")
  expect(record?.textContent).not.toContain("Estimated tokens after")
})

it("offers match case for loaded transcript text and resets match navigation without rereading", async () => {
  transcript.entries[120] = { ...transcript.entries[120], text: "path PATH Path" }
  transcript.entries[170] = {
    ...transcript.entries[170],
    text: "PATH path",
    dialogueText: "PATH path",
  }
  await click("Reread file")
  await searchFor("PATH")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 5")
  await click("Previous match")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("5 / 5")
  const reads = vi.mocked(readSessionTranscript).mock.calls.length
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Match case"]')!
  expect(toggle).not.toBeNull()
  expect(toggle.getAttribute("aria-pressed")).toBe("false")
  act(() => toggle.focus())
  await click("Match case")
  expect(document.activeElement).toBe(toggle)
  expect(toggle.getAttribute("aria-pressed")).toBe("true")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 2")
  expect(currentOccurrence()?.textContent).toBe("PATH")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("120")
  await click("Previous match")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("2 / 2")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("170")
  await click("Match case")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 5")
  expect(vi.mocked(readSessionTranscript).mock.calls.length).toBe(reads)
  expect(writeText).not.toHaveBeenCalled()
})

it("keeps match case through refresh and appearance changes, handles zero matches, and resets on reopen", async () => {
  await searchFor("NEEDLE")
  await click("Match case")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  expect(container.querySelector("mark")).toBeNull()
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')?.disabled).toBe(
    true,
  )
  await click("Reread file")
  await searchFor("NEEDLE")
  expect(container.querySelector('[aria-label="Match case"]')?.getAttribute("aria-pressed")).toBe(
    "true",
  )
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  await click("Source")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  await searchFor("needle")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 4")
  await click("Close")
  await click("Open transcript")
  expect(container.querySelector('[aria-label="Match case"]')?.getAttribute("aria-pressed")).toBe(
    "false",
  )
})

it("does not move the reading position when match case changes with an empty query", async () => {
  const scroll = await scrollTo(80 * 102 + 25)
  const before = scroll.scrollTop
  await click("Match case")
  expect(scroll.scrollTop).toBe(before)
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  await click("Match case")
  expect(scroll.scrollTop).toBe(before)
})

it("shows loaded session details without launching, rereading or copying", async () => {
  const loaded = {
    ...session,
    id: "loaded-identity",
    fileSizeBytes: 4194304,
    cwd: "/synthetic/loaded-project",
    model: "synthetic/loaded-model",
    parentSessionPath: "raw-previous-reference",
  }
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    truncated: true,
    session: loaded,
  })
  await click("Open transcript")
  const calls = vi.mocked(readSessionTranscript).mock.calls.length
  const details = container.querySelector<HTMLDetailsElement>(".session-details")!
  expect(details.open).toBe(false)
  await act(async () => details.querySelector("summary")!.click())
  expect(details.open).toBe(true)
  expect(details.textContent).toContain("loaded-identity")
  expect(details.textContent).toContain("History file size at load")
  expect(details.textContent).toContain("4.00 MiB")
  expect(details.textContent).toContain("/synthetic/loaded-project")
  expect(details.textContent).toContain("synthetic/loaded-model")
  expect(details.textContent).toContain("raw-previous-reference")
  expect(readSessionTranscript).toHaveBeenCalledTimes(calls)
  expect(writeText).not.toHaveBeenCalled()
  expect(openContentLink).not.toHaveBeenCalled()
})

it("hides session details while reloading and after a failed read", async () => {
  await act(async () =>
    container
      .querySelector(".session-details summary")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  )
  let reject!: (error: Error) => void
  vi.mocked(readSessionTranscript).mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  await click("Reread file")
  expect(container.querySelector(".session-details")).toBeNull()
  await act(async () => reject(new Error("Synthetic read failure")))
  expect(container.querySelector(".session-details")).toBeNull()
  expect(container.textContent).toContain("Synthetic read failure")
  vi.mocked(readSessionTranscript).mockResolvedValue(transcript)
  await click("Reread file")
  expect(container.querySelector<HTMLDetailsElement>(".session-details")?.open).toBe(false)
})

it("copies the loaded history-file path rather than the selected row's path", async () => {
  const filePath = " /synthetic/loaded e\u0301/$&/history.jsonl "
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    session: { ...session, filePath },
  })
  await click("Open transcript")
  await act(async () => container.querySelector<HTMLElement>(".session-details summary")!.click())
  const reads = vi.mocked(readSessionTranscript).mock.calls.length
  await click("Copy history file path")
  expect(writeText).toHaveBeenCalledExactlyOnceWith(filePath)
  expect(readSessionTranscript).toHaveBeenCalledTimes(reads)
  expect(openContentLink).not.toHaveBeenCalled()
})

it("does not carry expanded details to another history", async () => {
  await act(async () => container.querySelector<HTMLElement>(".session-details summary")!.click())
  const next = { ...session, id: "other-id", filePath: "/synthetic/other.jsonl" }
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, session: next })
  await click("Open other transcript")
  const details = container.querySelector<HTMLDetailsElement>(".session-details")!
  expect(details.open).toBe(false)
  expect(details.textContent).toContain("other-id")
  expect(details.textContent).toContain("/synthetic/other.jsonl")
})

it("announces empty and filtered-out transcripts as status changes", async () => {
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, entries: [] })
  await click("Open transcript")
  expect(container.querySelector('[role="status"].transcript-state')?.textContent).toContain(
    "There are no history entries yet",
  )

  vi.mocked(readSessionTranscript).mockResolvedValue(transcript)
  await click("Open transcript")
  await act(async () => root.render(<Harness hideSearchedEntries />))
  await searchFor("needle")
  expect(container.querySelector('[role="status"].transcript-state')?.textContent).toContain(
    "No matches in the selected transcript content",
  )
})

it("restores a tall-message anchor after asynchronous reopen and remeasurement without borrowing another session's position", async () => {
  await scrollTo(120 * 102 + 850)
  expect(readingRow().dataset.virtualIndex).toBe("120")
  expect(readingRow().getBoundingClientRect().top).toBe(-850)
  await click("Close")

  const original = transcript
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...original,
    session: { ...session, filePath: `${session.filePath}.other` },
  })
  await click("Open other transcript")
  expect(container.querySelector<HTMLElement>(".transcript-scroll")!.scrollTop).toBe(0)
  await scrollTo(40 * 102 + 25)
  await click("Close")

  let resolve!: (value: SessionTranscript) => void
  vi.mocked(readSessionTranscript).mockReturnValue(
    new Promise((done) => {
      resolve = done
    }),
  )
  rowHeights.set(110, 300)
  await click("Open transcript")
  expect(container.querySelector("article")).toBeNull()
  await act(async () => resolve(original))
  await flushFrames()
  expect(readingRow().dataset.virtualIndex).toBe("120")
  expect(readingRow().getBoundingClientRect().top).toBe(-850)

  await click("Close")
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...original,
    session: { ...session, filePath: `${session.filePath}.other` },
  })
  await click("Open other transcript")
  expect(readingRow().dataset.virtualIndex).toBe("40")
  expect(readingRow().getBoundingClientRect().top).toBe(-25)
})

it("follows a moved anchor, clamps a shortened message, and falls back when the anchor disappears", async () => {
  await scrollTo(120 * 102 + 850)
  await click("Close")
  const moved = { ...transcript, entries: transcript.entries.slice(5) }
  rowHeights.clear()
  rowHeights.set(115, 200)
  vi.mocked(readSessionTranscript).mockResolvedValue(moved)
  await click("Open transcript")
  expect(readingRow().dataset.virtualIndex).toBe("115")
  expect(readingRow().textContent).toContain("needle")
  expect(readingRow().getBoundingClientRect().top).toBe(-199)
  await click("Close")

  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: transcript.entries.slice(0, 8),
  })
  await click("Open transcript")
  const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
  expect(scroll.scrollTop).toBe(scroll.scrollHeight - scroll.clientHeight)
  expect(container.textContent).toContain("Message 7")
})

it("lets explicit search and mode navigation supersede an unsettled restore", async () => {
  await scrollTo(120 * 102 + 850)
  await click("Close")
  // Reopen without advancing animation frames: restoration is still settling.
  await act(async () => {
    Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Open transcript")!
      .click()
  })
  await searchFor("Message 40")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("40")
  await searchFor("")
  expect(container.querySelector<HTMLElement>(".transcript-scroll")!.scrollTop).toBe(0)

  await scrollTo(60 * 102 + 25)
  await click("Close")
  await act(async () => {
    Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Open transcript")!
      .click()
  })
  await click("Dialogue only")
  expect(container.querySelector<HTMLElement>(".transcript-scroll")!.scrollTop).toBe(0)
})

it("keeps the transcript viewport keyboard-accessible without consuming native scroll keys", () => {
  const panel = container.querySelector<HTMLElement>('[role="dialog"]')!
  const scroll = container.querySelector<HTMLElement>('[role="region"]')!
  const first = panel.querySelector<HTMLButtonElement>("button")!
  act(() => {
    first.focus()
    first.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
    )
  })
  expect(document.activeElement).toBe(panel.querySelector("article:last-child button:last-child"))
  expect(scroll.tabIndex).toBe(0)
  expect(document.getElementById(scroll.getAttribute("aria-labelledby")!)?.textContent).toBe(
    session.title,
  )
  for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    act(() => scroll.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(false)
  }
})

it("finds offscreen occurrences, scrolls inside one tall message and wraps in both directions without breaking links", async () => {
  expect(container.textContent).not.toContain("needle")
  await searchFor("needle")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 3")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("120")
  const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
  const firstScroll = scroll.scrollTop
  await click("Next match")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("1")
  expect(scroll.scrollTop).toBeGreaterThan(firstScroll + 400)
  const input = container.querySelector("input")!
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  )
  await flushFrames()
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("3 / 3")
  const link = currentOccurrence()!.closest("a")!
  await act(async () => link.click())
  expect(openContentLink).toHaveBeenCalledWith("local://needle.txt", session.filePath, "open")
  await click("Next match")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("0")
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  )
  await flushFrames()
  expect(currentOccurrence()?.dataset.matchIndex).toBe("2")
})

it("opens the exact selected offscreen project message instead of the earlier repeat", async () => {
  const entries = transcript.entries.map((entry, index) => {
    const text =
      index === 1
        ? "needle early fixture"
        : index === 130
          ? "needle selected fixture"
          : `filler ${index}`
    return { ...entry, category: "dialogue" as const, role: "assistant", text, dialogueText: text }
  })
  expect(entries.length).toBeGreaterThan(130)
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    entries,
    matchedEntryIndex: 130,
  })
  await click("Close")
  await click("Open matched dialogue")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("2 / 2")
  expect(currentOccurrence()?.closest("article")?.textContent).toContain("needle selected fixture")
  await click("Previous match")
  expect(currentOccurrence()?.closest("article")?.textContent).toContain("needle early fixture")
})

it("keeps the verified project row when local Unicode search produces no highlight there", async () => {
  const entries = transcript.entries.map((entry, index) => {
    const text =
      index === 1
        ? "needle early fixture"
        : index === 130
          ? "loaded exact fixture"
          : `filler ${index}`
    return { ...entry, category: "dialogue" as const, text, dialogueText: text }
  })
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    entries,
    matchedEntryIndex: 130,
  })
  await click("Close")
  await click("Open matched dialogue")
  expect(currentOccurrence()).toBeNull()
  expect(readingRow().textContent).toContain("loaded exact fixture")
  await click("Next match")
  expect(currentOccurrence()?.closest("article")?.textContent).toContain("needle early fixture")
})

it.each([
  ["backticks", "```", "\t", "\n", false],
  ["tildes with mixed padding", "~~~", " \t ", "\n", false],
  ["backticks before another block (CRLF)", "```", "\t", "\r\n", true],
  ["tildes before another block", "~~~", " \t ", "\n", true],
] as const)(
  "reads and copies a tab-terminated code fence: %s",
  async (_name, fence, suffix, eol, nextBlock) => {
    const tail = "IMPORTANT follow-up"
    const literal = "  alpha\n"
    const source = [
      fence + "text",
      "  alpha",
      fence + suffix,
      "",
      tail,
      nextBlock ? fence : "",
    ].join(eol)
    vi.mocked(readSessionTranscript).mockResolvedValueOnce({
      ...transcript,
      entries: [{ ...transcript.entries[0], text: source, dialogueText: source }],
    })
    await click("Reread file")
    await searchFor("IMPORTANT")
    const article = container.querySelector("article")!
    expect(Array.from(article.querySelectorAll("pre code"), (code) => code.textContent)).toEqual(
      nextBlock ? [literal, ""] : [literal],
    )
    expect(currentOccurrence()?.closest("p")?.textContent).toBe(tail)
    expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
    await click("Copy block")
    expect(writeText).toHaveBeenLastCalledWith(literal)
    await click("Copy text")
    expect(writeText).toHaveBeenLastCalledWith(literal + "\n\n" + tail + (nextBlock ? "\n\n" : ""))
    await click("Copy Markdown")
    expect(writeText).toHaveBeenLastCalledWith(source)
    await click("Source")
    expect(article.querySelector("pre.markdown-source")?.textContent).toBe(source)
    expect(currentOccurrence()?.textContent).toBe("IMPORTANT")
    expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  },
)

it.each([
  ["line separator", "\u2028"],
  ["paragraph separator", "\u2029"],
])("preserves spaces after a %s inside indented fenced code", async (_name, separator) => {
  const needle = "left" + separator + "  right"
  const literal = needle + "\n\nkept\n  indented\n"
  const source = "  ~~~text\n  " + needle + "\n\n kept\n    indented\n  ~~~\t\n\nfollowing"
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    entries: [{ ...transcript.entries[0], text: source, dialogueText: source }],
  })
  await click("Reread file")
  await searchFor(needle)
  const code = container.querySelector("pre code")
  expect(currentOccurrence()?.closest("code")).toBe(code)
  expect(currentOccurrence()?.textContent).toBe(needle)
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  expect(code?.textContent).toBe(literal)
  await click("Copy block")
  expect(writeText).toHaveBeenLastCalledWith(literal)
})

it("wraps only formatted code, preserving its literal copy and the active search occurrence", async () => {
  const literal = "  \t" + "WideLine".repeat(75) + " NEEDLE_END\n  last line\n"
  const source = "\`\`\`text\n" + literal + "\`\`\`"
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [{ ...transcript.entries[0], text: source, dialogueText: source }],
  })
  await click("Reread file")
  await searchFor("NEEDLE_END")
  const wrap = () => container.querySelector<HTMLButtonElement>(".transcript-code-wrap")
  const scroller = () => container.querySelector(".transcript-scroll")
  expect(wrap()?.getAttribute("aria-pressed")).toBe("false")
  expect(scroller()?.classList.contains("is-code-wrapped")).toBe(false)
  const code = container.querySelector("pre code")
  expect(code?.textContent).toBe(literal)
  expect(currentOccurrence()?.textContent).toBe("NEEDLE_END")
  wrappedRowHeights.set(0, 1300)
  wrappedMarkOffsets.set("0", 1000)
  await click("Wrap code lines")
  expect(currentOccurrence()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
  expect(currentOccurrence()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(480)
  expect(wrap()?.getAttribute("aria-pressed")).toBe("true")
  expect(scroller()?.classList.contains("is-code-wrapped")).toBe(true)
  expect(container.querySelector("pre code")?.textContent).toBe(literal)
  expect(currentOccurrence()?.textContent).toBe("NEEDLE_END")
  await click("Copy block")
  expect(writeText).toHaveBeenLastCalledWith(literal)
  await click("Source")
  expect(wrap()).toBeNull()
  expect(scroller()?.classList.contains("is-code-wrapped")).toBe(false)
  expect(container.querySelector("pre.markdown-source")?.textContent).toBe(source)
  await click("Formatted")
  expect(wrap()?.getAttribute("aria-pressed")).toBe("true")
  await click("Wrap code lines")
  expect(scroller()?.classList.contains("is-code-wrapped")).toBe(false)
})

it("keeps the visible message when code wrapping changes cached and visible row heights", async () => {
  await scrollTo(59 * 102 + 25)
  expect(readingRow().dataset.virtualIndex).toBe("59")
  wrappedRowHeights.set(58, 380)
  wrappedRowHeights.set(59, 510)
  await click("Wrap code lines")
  expect(readingRow().dataset.virtualIndex).toBe("59")
  await click("Wrap code lines")
  expect(readingRow().dataset.virtualIndex).toBe("59")
})

it("does not return to a search match the reader scrolled away from before wrapping", async () => {
  await searchFor("Message 11")
  expect(currentOccurrence()?.textContent).toBe("Message 11")
  await scrollTo(75 * 102 + 25)
  expect(readingRow().dataset.virtualIndex).toBe("75")
  wrappedRowHeights.set(74, 330)
  await click("Wrap code lines")
  expect(readingRow().dataset.virtualIndex).toBe("75")
})

it("keeps the visible fragment of a search match split by Markdown formatting", async () => {
  const text = "split **found** here"
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [{ ...transcript.entries[0], text, dialogueText: text }],
  })
  await click("Reread file")
  await searchFor("split found")
  const marks = () => container.querySelectorAll<HTMLElement>("mark.is-current")
  expect(Array.from(marks(), (mark) => mark.textContent)).toEqual(["split ", "found"])
  plainMarkOffsets.set("0:0", -100)
  plainMarkOffsets.set("0:1", 100)
  wrappedMarkOffsets.set("0:0", -100)
  wrappedMarkOffsets.set("0:1", 900)
  wrappedRowHeights.set(0, 1300)
  await scrollTo(0)
  expect(marks()[0].getBoundingClientRect().bottom).toBeLessThan(0)
  expect(marks()[1].getBoundingClientRect().top).toBe(100)
  await click("Wrap code lines")
  expect(marks()[1].getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
  expect(marks()[1].getBoundingClientRect().bottom).toBeLessThanOrEqual(480)
})

it("reindexes rendered and source text without shifting Unicode highlights or selection", async () => {
  const source = "😀**K** [k](local://k.txt)"
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [{ ...transcript.entries[0], text: source, dialogueText: source }],
  })
  await click("Reread file")
  await searchFor("k")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 2")
  expect(currentOccurrence()?.textContent).toBe("K")
  expect(currentOccurrence()?.closest("strong")).not.toBeNull()
  await click("Previous match")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("1")
  expect(currentOccurrence()?.closest("a")?.getAttribute("href")).toBe("local://k.txt")

  await click("Source")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 3")
  const pre = container.querySelector<HTMLElement>("pre.markdown-source")!
  expect(pre.textContent).toBe(source)
  const marks = Array.from(pre.querySelectorAll("mark"))
  expect(marks.map((mark) => [mark.dataset.matchIndex, mark.textContent])).toEqual([
    ["0", "K"],
    ["1", "k"],
    ["2", "k"],
  ])
  expect(marks[0].previousSibling?.textContent).toBe("😀**")
  expect(marks[0].nextSibling?.textContent).toBe("** [")
  expect(marks[1].nextSibling?.textContent).toBe("](local://")
  expect(marks[2].nextSibling?.textContent).toBe(".txt)")
  const range = document.createRange()
  range.selectNodeContents(pre)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  expect(window.getSelection()!.toString()).toBe(source)
  window.getSelection()!.removeAllRanges()

  await click("Previous match")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("2")
  await click("Next match")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("0")
  await click("Formatted")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 2")
  expect(currentOccurrence()?.textContent).toBe("K")
})

it("allows manual scrolling after find and returns to a lone match on Next", async () => {
  await searchFor("needle")
  await click("Dialogue only")
  const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
  act(() => {
    scroll.scrollTop = 3000
    scroll.dispatchEvent(new Event("scroll"))
  })
  await flushFrames()
  expect(scroll.scrollTop).toBe(3000)
  expect(currentOccurrence()).toBeNull()
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  await click("Next match")
  expect(currentOccurrence()?.closest("a")?.getAttribute("href")).toBe("local://needle.txt")
})

it("resets occurrence state for mode changes, missing queries, clear and refreshed content", async () => {
  await searchFor("needle")
  await click("Next match")
  await click("Dialogue only")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  await searchFor("absent")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')?.disabled).toBe(
    true,
  )
  expect(currentOccurrence()).toBeNull()
  await searchFor("")
  expect(container.querySelector<HTMLElement>(".transcript-scroll")?.scrollTop).toBe(0)
  await searchFor("needle")
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [{ ...transcript.entries[0], text: "needle needle", dialogueText: "needle needle" }],
  })
  await click("Reread file")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 2")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("0")
})

it("scopes Ctrl/Cmd+F to the modal and preserves exact selected text until Copy", async () => {
  const panel = container.querySelector<HTMLElement>('[role="dialog"]')!
  const input = container.querySelector<HTMLInputElement>("input[type=search]")!
  for (const modifier of ["ctrlKey", "metaKey"]) {
    const event = new KeyboardEvent("keydown", {
      key: "f",
      code: "KeyF",
      [modifier]: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => panel.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input)
  }
  const outside = document.createElement("input")
  document.body.appendChild(outside)
  const externalFind = new KeyboardEvent("keydown", {
    key: "f",
    code: "KeyF",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  })
  outside.dispatchEvent(externalFind)
  expect(externalFind.defaultPrevented).toBe(false)
  outside.remove()
  await click("Source")
  const pre = container.querySelector("pre")!
  const range = document.createRange()
  range.selectNodeContents(pre)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  const rightDown = new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true })
  act(() => pre.dispatchEvent(rightDown))
  expect(rightDown.defaultPrevented).toBe(true)
  act(() =>
    pre.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 1020,
        clientY: 760,
      }),
    ),
  )
  const copy = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
  act(() => copy.dispatchEvent(down))
  expect(down.defaultPrevented).toBe(true)
  expect(selection.toString()).toBe("  selected\ntext  ")
  await act(async () => copy.click())
  expect(writeText).toHaveBeenCalledWith("  selected\ntext  ")
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

it("offers reveal for file links and does not steal an unrelated selection", async () => {
  await searchFor("needle")
  await click("Previous match")
  const link = currentOccurrence()!.closest("a")!
  const outside = document.createElement("p")
  outside.textContent = "unrelated selection"
  document.body.appendChild(outside)
  const range = document.createRange()
  range.selectNodeContents(outside)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  expect(window.getSelection()?.toString()).toBe("unrelated selection")
  act(() => link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })))
  expect(
    Array.from(document.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
  ).not.toContain("Copy")
  expect(window.getSelection()?.toString()).toBe("unrelated selection")
  await click("Show in folder")
  expect(openContentLink).toHaveBeenCalledWith("local://needle.txt", session.filePath, "reveal")
  expect(writeText).not.toHaveBeenCalled()
  outside.remove()
})

it("keeps native copy available when a selected file link crosses the transcript boundary", async () => {
  await searchFor("needle")
  await click("Previous match")
  const link = currentOccurrence()!.closest("a")!
  const outside = document.createElement("p")
  outside.textContent = "selection beyond the virtual viewport"
  document.body.appendChild(outside)
  try {
    const range = document.createRange()
    range.setStart(link, 0)
    range.setEnd(outside.firstChild!, outside.textContent.length)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const down = new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true })
    act(() => link.dispatchEvent(down))
    expect(down.defaultPrevented).toBe(true)
    const context = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    act(() => link.dispatchEvent(context))
    expect(context.defaultPrevented).toBe(false)
    expect(document.querySelector('[role="menu"]')).toBeNull()
  } finally {
    outside.remove()
  }
})

it("does not offer Copy for a selection crossing the transcript boundary", () => {
  const outside = document.createElement("p")
  outside.textContent = "outside"
  document.body.appendChild(outside)
  try {
    const pre = container.querySelector(".markdown-content")!
    const range = document.createRange()
    range.setStart(pre, 0)
    range.setEnd(outside.firstChild!, 7)
    window.getSelection()!.addRange(range)
    const context = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    act(() => pre.dispatchEvent(context))
    expect(context.defaultPrevented).toBe(false)
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(writeText).not.toHaveBeenCalled()
  } finally {
    outside.remove()
  }
})

it("opens direct reads at the latest saved dialogue and returns there after search", async () => {
  await click("Close")
  const calls = vi.mocked(readSessionTranscript).mock.calls.length
  await click("Read current transcript")
  expect(readSessionTranscript).toHaveBeenCalledTimes(calls + 1)
  expect(
    container.querySelector('[aria-label="History contents"] button[aria-pressed="true"]')
      ?.textContent,
  ).toBe("Dialogue only")
  const last = container.querySelector<HTMLElement>('article[data-virtual-index="178"]')!
  expect(last.textContent).toContain("Message 179")
  expect(last.getBoundingClientRect().top).toBeLessThan(480)
  expect(last.getBoundingClientRect().bottom).toBeGreaterThan(0)
  await searchFor("Message 20")
  await click("Latest message")
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe("")
  expect(
    container
      .querySelector<HTMLElement>('article[data-virtual-index="178"]')!
      .getBoundingClientRect().bottom,
  ).toBeGreaterThan(0)
})

it("keeps the reading message through source toggles and a refresh with appended entries", async () => {
  await scrollTo(60 * 102 + 25)
  await click("Source")
  expect(readingRow().dataset.virtualIndex).toBe("60")
  await click("Formatted")
  expect(readingRow().dataset.virtualIndex).toBe("60")
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [
      ...transcript.entries,
      {
        ...transcript.entries[0],
        id: "appended",
        text: "Latest appended",
        dialogueText: "Latest appended",
      },
    ],
  })
  await click("Reread file")
  expect(readingRow().dataset.virtualIndex).toBe("60")
  await click("Latest message")
  expect(container.textContent).toContain("Latest appended")
})

it("preserves a tall visible row through width invalidation, clamps shrinking content, and yields to navigation", async () => {
  // Seed a measured row that will be offscreen when width changes.
  rowHeights.set(20, 400)
  await scrollTo(20 * 102)
  await scrollTo(120 * 102 + 308 + 850)
  expect(readingRow().dataset.virtualIndex).toBe("120")
  expect(readingRow().getBoundingClientRect().top).toBe(-850)

  rowHeights.set(20, 200)
  rowHeights.set(110, 300)
  rowHeights.set(120, 1000)
  await resizeTo(600)
  expect(readingRow().dataset.virtualIndex).toBe("120")
  expect(readingRow().getBoundingClientRect().top).toBe(-850)
  // The unmounted row 20 must no longer contribute its stale 400px height.
  expect(Number.parseFloat(readingRow().style.top)).toBe(120 * 102 + 208)

  rowHeights.set(120, 400)
  await resizeTo(1000, true)
  expect(readingRow().dataset.virtualIndex).toBe("120")
  expect(readingRow().getBoundingClientRect().top).toBe(-399)
  rowHeights.set(120, 1200)
  await resizeTo(600)
  expect(readingRow().getBoundingClientRect().top).toBe(-399)
  await click("Close")
  await click("Open transcript")
  expect(readingRow().dataset.virtualIndex).toBe("120")
  expect(readingRow().getBoundingClientRect().top).toBe(-399)

  await searchFor("needle")
  await click("Next match")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("1")
  expect(currentOccurrence()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
  expect(currentOccurrence()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(480)
  await scrollTo(40 * 102 + 25)
  await resizeTo(900)
  expect(readingRow().dataset.virtualIndex).toBe("40")
  expect(readingRow().getBoundingClientRect().top).toBe(-25)
  await click("Latest message")
  expect(container.querySelector('article[data-virtual-index="179"]')).not.toBeNull()
})

it.each([
  { key: "Enter", shiftKey: false, isComposing: true, keyCode: 13, nextCount: "2 / 3" },
  { key: "Enter", shiftKey: true, isComposing: true, keyCode: 13, nextCount: "3 / 3" },
  { key: "Escape", shiftKey: false, isComposing: true, keyCode: 27, nextCount: "0 / 0" },
  { key: "Enter", shiftKey: false, isComposing: false, keyCode: 229, nextCount: "2 / 3" },
  { key: "Enter", shiftKey: true, isComposing: false, keyCode: 229, nextCount: "3 / 3" },
  { key: "Escape", shiftKey: false, isComposing: false, keyCode: 229, nextCount: "0 / 0" },
])(
  "leaves marked search $key (shift=$shiftKey, composing=$isComposing, code=$keyCode) untouched",
  async ({ key, shiftKey, isComposing, keyCode, nextCount }) => {
    await searchFor("needle")
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
    const previousTop = scroll.scrollTop
    const reads = vi.mocked(readSessionTranscript).mock.calls.length
    act(() => input.focus())
    const marked = new KeyboardEvent("keydown", {
      key,
      shiftKey,
      isComposing,
      keyCode,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => input.dispatchEvent(marked))
    await flushFrames()
    expect(marked.defaultPrevented).toBe(false)
    expect(input.value).toBe("needle")
    expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 3")
    expect(currentOccurrence()?.dataset.matchIndex).toBe("0")
    expect(scroll.scrollTop).toBe(previousTop)
    expect(document.activeElement).toBe(input)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(readSessionTranscript).toHaveBeenCalledTimes(reads)

    const ordinary = new KeyboardEvent("keydown", {
      key,
      shiftKey,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => input.dispatchEvent(ordinary))
    await flushFrames()
    expect(ordinary.defaultPrevented).toBe(true)
    expect(input.value).toBe(key === "Escape" ? "" : "needle")
    expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe(nextCount)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(readSessionTranscript).toHaveBeenCalledTimes(reads)
  },
)

it("does not close an empty transcript search for a keyCode 229 Escape", async () => {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
  act(() => input.focus())
  const marked = new KeyboardEvent("keydown", {
    key: "Escape",
    keyCode: 229,
    bubbles: true,
    cancelable: true,
  })
  await act(async () => input.dispatchEvent(marked))
  expect(marked.defaultPrevented).toBe(false)
  expect(input.value).toBe("")
  expect(container.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.activeElement).toBe(input)

  const ordinary = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  })
  await act(async () => input.dispatchEvent(ordinary))
  expect(ordinary.defaultPrevented).toBe(true)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
})

it("clears a focused transcript query on Escape before Escape closes the reader", async () => {
  await searchFor("needle")
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
  act(() => input.focus())
  const clear = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  await act(async () => input.dispatchEvent(clear))
  expect(clear.defaultPrevented).toBe(true)
  expect(container.querySelector('[role="dialog"]')).not.toBeNull()
  expect(input.value).toBe("")
  expect(document.activeElement).toBe(input)

  const close = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  await act(async () => input.dispatchEvent(close))
  expect(close.defaultPrevented).toBe(true)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
})

it("reaches the bottom of an oversized final message on Latest and a direct read", async () => {
  rowHeights.set(179, 1400)
  await click("Latest message")
  let scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
  expect(scroll.scrollTop).toBe(scroll.scrollHeight - scroll.clientHeight)
  rowHeights.set(179, 2200)
  await resizeTo(viewportWidth)
  expect(scroll.scrollTop).toBe(scroll.scrollHeight - scroll.clientHeight)
  expect(
    container
      .querySelector<HTMLElement>('article[data-virtual-index="179"]')!
      .getBoundingClientRect().bottom,
  ).toBe(480)
  const readingTop = scroll.scrollTop - 250
  await scrollTo(readingTop)
  rowHeights.set(179, 3000)
  await resizeTo(viewportWidth)
  expect(scroll.scrollTop).toBe(readingTop)

  await click("Close")
  rowHeights.set(178, 1400)
  await click("Read current transcript")
  scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
  expect(scroll.scrollTop).toBe(scroll.scrollHeight - scroll.clientHeight)
  expect(
    container
      .querySelector<HTMLElement>('article[data-virtual-index="178"]')!
      .getBoundingClientRect().bottom,
  ).toBe(480)
})

it("returns both explicit Clear search actions to the search input without stealing Latest focus", async () => {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
  await searchFor("needle")
  const inline = container.querySelector<HTMLButtonElement>(".transcript-search-field button")!
  act(() => inline.focus())
  await act(async () => inline.click())
  await flushFrames()
  expect(input.value).toBe("")
  expect(document.activeElement).toBe(input)

  await act(async () => root.render(<Harness hideSearchedEntries />))
  await searchFor("missing")
  const empty = container.querySelector<HTMLButtonElement>(".transcript-state button")!
  act(() => empty.focus())
  await act(async () => empty.click())
  await flushFrames()
  expect(input.value).toBe("")
  expect(document.activeElement).toBe(input)

  await act(async () => root.render(<Harness />))
  await searchFor("needle")
  const latest = container.querySelector<HTMLButtonElement>('[aria-label="Latest message"]')!
  act(() => latest.focus())
  await click("Latest message")
  expect(document.activeElement).toBe(latest)
})

it("consumes menu-item Tab in both directions but leaves outside Tab navigation alone", async () => {
  await searchFor("needle")
  await click("Next match")
  await click("Next match")
  const link = container.querySelector<HTMLAnchorElement>('a[href="local://needle.txt"]')!
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
  const downstream = vi.fn()
  document.addEventListener("keydown", downstream)
  try {
    for (const shiftKey of [false, true]) {
      act(() => {
        link.focus()
        link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
      })
      act(() =>
        link.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        ),
      )
      expect(document.activeElement?.getAttribute("role")).toBe("menuitem")
      const tab = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey,
        bubbles: true,
        cancelable: true,
      })
      act(() => document.activeElement!.dispatchEvent(tab))
      expect(tab.defaultPrevented).toBe(true)
      expect(document.querySelector('[role="menu"]')).toBeNull()
      expect(document.activeElement).toBe(link)
      expect(downstream).not.toHaveBeenCalled()
    }

    act(() =>
      link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    )
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
    act(() => {
      input.focus()
      input.dispatchEvent(tab)
    })
    expect(tab.defaultPrevented).toBe(false)
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(input)
    expect(downstream).toHaveBeenCalledTimes(1)
  } finally {
    document.removeEventListener("keydown", downstream)
  }
})

it("keeps the transcript open when its link menu receives IME-marked keys", async () => {
  await searchFor("needle")
  await click("Next match")
  await click("Next match")
  const link = container.querySelector<HTMLAnchorElement>('a[href="local://needle.txt"]')!
  act(() => {
    link.focus()
    link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
  })
  const item = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!
  expect(item).not.toBeNull()
  for (const target of [link, item]) {
    act(() => target.focus())
    for (const key of ["Escape", "Tab", "ArrowDown", "ArrowUp"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      })
      act(() => target.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(target)
      expect(document.querySelector('[role="menu"]')).not.toBeNull()
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    }
  }
  expect(openContentLink).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
  const escape = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  })
  act(() => item.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(container.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.activeElement).toBe(link)
})

it("navigates and wraps a million-match entry with bounded replacement windows through reindex and clear", async () => {
  const text = "x".repeat(1_000_000)
  const dense = {
    ...transcript,
    entries: [{ ...transcript.entries[0], text, dialogueText: text }],
  }
  rowHeights.set(0, 1200)
  vi.mocked(readSessionTranscript).mockResolvedValue(dense)
  await click("Open transcript")
  await searchFor("x")
  const expectWindow = (index: number) => {
    expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe(
      `${index + 1} / 1000000`,
    )
    const marks = container.querySelectorAll("mark[data-match-index]")
    expect(marks.length).toBeGreaterThan(0)
    expect(marks.length).toBeLessThanOrEqual(SEARCH_HIGHLIGHT_LIMIT)
    const current = currentOccurrence()!
    expect(current?.dataset.matchIndex).toBe(String(index))
    expect(current?.textContent).toBe("x")
    let precedingLength = 0
    for (let sibling = current.previousSibling; sibling; sibling = sibling.previousSibling) {
      precedingLength += sibling.textContent?.length ?? 0
    }
    expect(precedingLength).toBe(index)
    expect(container.querySelector(".markdown-content")?.textContent).toBe(text)
    if (index === 999_999) expect(container.querySelector('mark[data-match-index="0"]')).toBeNull()
    if (index === 0) expect(container.querySelector('mark[data-match-index="999999"]')).toBeNull()
  }
  expectWindow(0)
  for (let repeat = 0; repeat < 2; repeat++) {
    await click("Previous match")
    expectWindow(999_999)
    await click("Next match")
    expectWindow(0)
    await click("Next match")
    expectWindow(1)
    await click("Previous match")
    expectWindow(0)
  }
  await click("Previous match")
  expectWindow(999_999)
  await click("Source")
  expectWindow(0)
  await click("Previous match")
  expectWindow(999_999)
  await click("Formatted")
  expectWindow(0)
  await searchFor("X")
  expectWindow(0)
  await click("Previous match")
  expectWindow(999_999)
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...dense, updatedAt: 2 })
  await click("Reread file")
  expectWindow(0)
  await click("Copy text")
  expect(writeText).toHaveBeenLastCalledWith(text)
  await click("Copy Markdown")
  expect(writeText).toHaveBeenLastCalledWith(text)
  await searchFor("")
  expect(container.querySelector("mark")).toBeNull()
  expect(container.querySelector(".markdown-content")?.textContent).toBe(text)
  await searchFor("x")
  expectWindow(0)
})

it("jumps to an unmounted user message after search and keeps subsequent manual reading", async () => {
  const entries = transcript.entries.map((entry, index) => ({
    ...entry,
    role: index === 40 || index === 120 ? "user" : "assistant",
  }))
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, entries })
  await click("Reread file")
  await searchFor("needle")
  const select = container.querySelector<HTMLSelectElement>('[aria-label="User message"]')!
  expect(select.options.length).toBe(3)
  const choose = async () => {
    await act(async () => {
      select.focus()
      select.value = "entry-40"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await flushFrames()
    expect(select.value).toBe("entry-40")
    await click("Go to message")
  }
  await choose()
  expect(readingRow().dataset.virtualIndex).toBe("40")
  expect(select.isConnected).toBe(true)
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("")
  await scrollTo(60 * 102)
  expect(readingRow().dataset.virtualIndex).toBe("60")
  await click("Latest message")
  await choose()
  expect(readingRow().dataset.virtualIndex).toBe("40")
  await searchFor("needle")
  expect(currentOccurrence()).not.toBeNull()
})

it("jumps to the selected OMP label without making its label searchable as dialogue", async () => {
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    ompLabels: {
      items: [
        { entryId: "entry-40", label: "Plan landmark" },
        { entryId: "entry-150", label: "Review landmark" },
      ],
      limited: false,
    },
  })
  await click("Reread file")
  await click("Dialogue only")
  await searchFor("Review landmark")
  expect(currentOccurrence()).toBeNull()
  const select = container.querySelector<HTMLSelectElement>('[aria-label="OMP /tree labels"]')!
  expect(select.options[2].textContent).toBe("2. Review landmark")
  const readingIndex = readingRow().dataset.virtualIndex
  await act(async () => {
    select.focus()
    select.value = "entry-150"
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await flushFrames()
  expect(readingRow().dataset.virtualIndex).toBe(readingIndex)
  await click("Go to OMP label")
  expect(readingRow().textContent).toContain("Message 150")
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("")
  expect(readSessionTranscript).toHaveBeenLastCalledWith(session.filePath)

  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, truncated: true })
  await click("Reread file")
  expect(container.querySelector('[aria-label="OMP /tree labels"]')).toBeNull()
})

async function openTimings() {
  const panel = container.querySelector<HTMLElement>(".transcript-timings")!
  expect(panel).not.toBeNull()
  const control = panel.querySelector<HTMLButtonElement>(".transcript-timings-toggle")!
  expect(control.getAttribute("aria-expanded")).toBe("false")
  expect(panel.querySelector("table")).toBeNull()
  const region = document.getElementById(control.getAttribute("aria-controls")!)!
  expect(region.hidden).toBe(true)
  await act(async () => control.click())
  await flushFrames()
  expect(control.getAttribute("aria-expanded")).toBe("true")
  expect(region.hidden).toBe(false)
  return panel
}

it("ranks recorded answer timing, then jumps to the exact virtual transcript row", async () => {
  const entries = transcript.entries.map((entry, index) =>
    index === 40
      ? { ...entry, answerTiming: { requestMs: 530, firstTokenMs: 420 } }
      : index === 153
        ? { ...entry, answerTiming: { requestMs: 760, firstTokenMs: 75 } }
        : entry,
  )
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, entries })
  await click("Reread file")
  await searchFor("needle")
  const reads = vi.mocked(readSessionTranscript).mock.calls.length
  const panel = await openTimings()
  const rows = [...panel.querySelectorAll("tbody tr")].map((row) => row.textContent)
  expect(rows).toEqual(["Message 15375 ms760 ms", "Message 40420 ms530 ms"])
  const jump = panel.querySelector<HTMLButtonElement>("tbody button")!
  act(() => jump.focus())
  await click("Message 153")
  expect(readingRow().dataset.virtualIndex).toBe("153")
  expect(document.activeElement).toBe(readingRow())
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
  act(() => readingRow().dispatchEvent(tab))
  expect(tab.defaultPrevented).toBe(false)
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe("")
  expect(readSessionTranscript).toHaveBeenCalledTimes(reads)
})

it("keeps only one inspector open so the answer area remains available", async () => {
  const entries = transcript.entries.map((entry, index) =>
    index === 0 ? { ...entry, answerTiming: { requestMs: 530 } } : entry,
  )
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, entries })
  await click("Reread file")
  const details = container.querySelector<HTMLDetailsElement>("details.session-details")!
  await act(async () => details.querySelector("summary")!.click())
  expect(details.open).toBe(true)
  const timing = await openTimings()
  expect(details.open).toBe(false)
  expect(timing.querySelector("table")).not.toBeNull()
  await act(async () => {
    details.open = true
    details.dispatchEvent(new Event("toggle"))
  })
  expect(timing.querySelector("table")).toBeNull()
})

it("bounds the timing list, does not invent a first-token reading or jump to an ambiguous ID", async () => {
  const entries = transcript.entries.map((entry, index) => {
    if (index >= 28) return entry
    const id = index === 27 || index === 25 ? "duplicate-measurement" : entry.id
    return {
      ...entry,
      id,
      answerTiming: {
        requestMs: index + 1,
        firstTokenMs: index === 27 ? 40 : index === 26 ? 27 : undefined,
      },
    }
  })
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    entries,
    truncated: true,
  })
  await click("Reread file")
  const panel = await openTimings()
  expect(panel.querySelectorAll("tbody tr")).toHaveLength(20)
  expect(panel.textContent).toContain("Only the 20 longest recorded requests")
  expect(panel.querySelectorAll("tbody tr")[0]?.textContent).toBe("Message 27Not recorded28 ms")
  expect(panel.querySelectorAll("tbody tr")[0]?.querySelector("button")).toBeNull()
  expect(panel.querySelectorAll("tbody tr")[1]?.textContent).toBe("Message 2627 ms27 ms")
  const warningId = container.querySelector("input[type=search]")?.getAttribute("aria-describedby")
  expect(warningId).toBeTruthy()
  expect(document.getElementById(warningId!)?.getAttribute("role")).toBe("status")

  vi.mocked(readSessionTranscript).mockResolvedValueOnce(transcript)
  await click("Reread file")
  expect(container.querySelector(".transcript-timings")).toBeNull()
})

it("disables the user-message outline when there are no loaded user entries", () => {
  const select = container.querySelector<HTMLSelectElement>('[aria-label="User message"]')!
  expect(select.disabled).toBe(true)
  expect(select.options.length).toBe(1)
})

it("retains native selection without moving the reader until the explicit Go action", async () => {
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: transcript.entries.map((entry) => ({ ...entry, role: "user" })),
  })
  await click("Reread file")
  const select = container.querySelector<HTMLSelectElement>('[aria-label="User message"]')!
  expect(select.options.length).toBe(101)
  expect(container.textContent).toContain("The list shows the first 100 user messages")
  await act(async () => {
    select.value = "entry-40"
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await flushFrames()
  expect(select.value).toBe("entry-40")
  expect(readingRow().dataset.virtualIndex).toBe("0")
  await act(async () => {
    select.value = "entry-41"
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(select.value).toBe("entry-41")
  expect(readingRow().dataset.virtualIndex).toBe("0")
  await click("Go to message")
  expect(readingRow().dataset.virtualIndex).toBe("41")
})

it.each(["same-turn", "before-animation-frame"])(
  "does not replay a %s jump after refresh replaces its snapshot",
  async (timing) => {
    const snapshot = {
      ...transcript,
      entries: transcript.entries.map((entry, index) => ({
        ...entry,
        role: index === 40 ? "user" : "assistant",
      })),
    }
    vi.mocked(readSessionTranscript).mockResolvedValue(snapshot)
    await click("Reread file")
    await scrollTo(60 * 102)
    const select = container.querySelector<HTMLSelectElement>('[aria-label="User message"]')!
    await act(async () => {
      select.value = "entry-40"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    let finish!: (value: SessionTranscript) => void
    vi.mocked(readSessionTranscript).mockImplementationOnce(
      () =>
        new Promise<SessionTranscript>((resolve) => {
          finish = resolve
        }),
    )
    const go = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Go to message",
    )!
    const refresh = container.querySelector<HTMLButtonElement>('[title="Reread file"]')!
    if (timing === "before-animation-frame") {
      await act(async () => go.click())
      expect(frames.size).toBeGreaterThan(0)
      await act(async () => refresh.click())
    } else {
      await act(async () => {
        go.click()
        refresh.click()
      })
    }
    expect(select.isConnected).toBe(false)
    expect(container.querySelector('[aria-label="User message"]')).toBeNull()
    await act(async () => {
      finish({
        ...snapshot,
        updatedAt: 2,
        entries: snapshot.entries.map((entry, index) =>
          index === 40 ? { ...entry, id: "replacement-40" } : entry,
        ),
      })
    })
    await flushFrames()
    const refreshedSelect = container.querySelector<HTMLSelectElement>(
      '[aria-label="User message"]',
    )!
    expect(refreshedSelect).not.toBe(select)
    expect(refreshedSelect.disabled).toBe(false)
    expect(readingRow().dataset.virtualIndex).toBe("60")
  },
)

it("cancels an unsettled jump on direct snapshot replacement without preservePosition", async () => {
  const first = {
    ...transcript,
    entries: transcript.entries.map((entry, index) => ({
      ...entry,
      role: index === 40 ? "user" : "assistant",
    })),
  }
  const renderSnapshot = (value: SessionTranscript) => {
    root.render(
      <TranscriptModal
        lang="en"
        transcriptSession={session}
        transcript={value}
        transcriptLoading={false}
        transcriptError={null}
        transcriptSearch=""
        transcriptMode="dialogue"
        launching={null}
        runtimeAvailable
        visibleEntries={value.entries}
        onClose={() => undefined}
        onRefresh={() => undefined}
        onError={() => undefined}
        onReread={() => undefined}
        onSearchChange={() => undefined}
        onClearSearch={() => undefined}
        onModeChange={() => undefined}
      />,
    )
  }
  await act(async () => renderSnapshot(first))
  await flushFrames()
  await scrollTo(60 * 102)
  const select = container.querySelector<HTMLSelectElement>('[aria-label="User message"]')!
  await act(async () => {
    select.value = "entry-40"
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  const go = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Go to message",
  )!
  await act(async () => go.click())
  expect(frames.size).toBeGreaterThan(0)
  await act(async () =>
    renderSnapshot({
      ...first,
      updatedAt: 2,
      entries: first.entries.map((entry, index) =>
        index === 40 ? first.entries[100] : index === 100 ? first.entries[40] : entry,
      ),
    }),
  )
  await flushFrames()
  // The first jump already moved the viewport. Cancellation must not chase the
  // old entry ID to its new location in the replacement snapshot.
  expect(readingRow().dataset.virtualIndex).toBe("40")
  expect(select.value).toBe("entry-40")
  await scrollTo(60 * 102)
  expect(readingRow().dataset.virtualIndex).toBe("60")
})
it("copies the loaded dialogue beyond the mounted rows, excluding service text", async () => {
  expect(container.querySelectorAll("article").length).toBeLessThan(transcript.entries.length)
  expect(container.textContent).not.toContain("Message 179")
  await click("Copy loaded dialogue (Markdown)")
  const copied = vi.mocked(writeText).mock.calls.at(-1)![0]
  expect(copied).toContain("  selected\ntext  ")
  expect(copied).toContain("Message 179")
  expect(copied).not.toContain("context")
  expect(copied).toContain("This is not a complete session export.")
  expect(copied).not.toContain(session.filePath)
  expect(readSessionTranscript).toHaveBeenCalledTimes(1)
})

it("copies the same loaded dialogue after search, display and service-filter changes", async () => {
  await click("Copy loaded dialogue (Markdown)")
  const original = vi.mocked(writeText).mock.calls.at(-1)![0]
  await searchFor("nothing-matches-this")
  await click("Source")
  await click("Dialogue only")
  await click("Copy loaded dialogue (Markdown)")
  expect(vi.mocked(writeText).mock.calls.at(-1)![0]).toBe(original)
})

it("saves the loaded Markdown to a file without copying, filtering, or reading again", async () => {
  vi.mocked(saveLoadedDialogue).mockResolvedValueOnce("omp-dialogue-2.md")
  await searchFor("nothing-matches-this")
  expect(saveLoadedDialogue).not.toHaveBeenCalled()
  await click("Save loaded dialogue (.md)…")
  const saved = vi.mocked(saveLoadedDialogue).mock.calls.at(-1)![0]
  expect(saved).toContain("Message 179")
  expect(saved).toContain("This is not a complete session export.")
  expect(saved).not.toContain("context")
  expect(saved).not.toContain(session.filePath)
  expect(writeText).not.toHaveBeenCalled()
  expect(readSessionTranscript).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain("Saved as omp-dialogue-2.md")
})

it("opens one dialogue export at a time and handles cancellation without success feedback", async () => {
  let resolve!: (filename: string | null) => void
  vi.mocked(saveLoadedDialogue).mockReturnValueOnce(new Promise((done) => (resolve = done)))
  await click("Save loaded dialogue (.md)…")
  await click("Save loaded dialogue (.md)…")
  expect(saveLoadedDialogue).toHaveBeenCalledTimes(1)
  await act(async () => resolve(null))
  expect(container.textContent).not.toContain("Saved as")
  vi.mocked(saveLoadedDialogue).mockRejectedValueOnce(new Error("test write failure"))
  await click("Save loaded dialogue (.md)…")
  expect(container.textContent).toContain("Could not save the dialogue")
  await click("Save loaded dialogue (.md)…")
  expect(saveLoadedDialogue).toHaveBeenCalledTimes(3)
})

it("does not apply a completed export to a different loaded dialogue", async () => {
  let resolve!: (filename: string) => void
  vi.mocked(saveLoadedDialogue).mockReturnValueOnce(new Promise((done) => (resolve = done)))
  await click("Save loaded dialogue (.md)…")
  const other = {
    ...transcript,
    session: { ...session, filePath: `${session.filePath}.other` },
    entries: [{ ...transcript.entries[0], dialogueText: "Other session" }],
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(other)
  await click("Open other transcript")
  await act(async () => resolve("omp-dialogue.md"))
  expect(container.textContent).not.toContain("Saved as")
  await click("Save loaded dialogue (.md)…")
  expect(vi.mocked(saveLoadedDialogue).mock.calls.at(-1)![0]).toContain("Other session")
})

it("does not offer loaded-dialogue copy or save during refresh or after a failed read", async () => {
  let rejectRead!: (reason: unknown) => void
  vi.mocked(readSessionTranscript).mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectRead = reject
    }),
  )
  await click("Reread file")
  expect(container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')).toBeNull()
  expect(container.querySelector('[aria-label="Save loaded dialogue (.md)…"]')).toBeNull()
  await act(async () => rejectRead(new Error("synthetic read failure")))
  expect(container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')).toBeNull()
  expect(container.querySelector('[aria-label="Save loaded dialogue (.md)…"]')).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("does not offer copy or save for service-only transcripts", async () => {
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    entries: transcript.entries.map((entry) => ({ ...entry, dialogueText: null })),
  })
  await click("Reread file")
  expect(container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')).toBeNull()
  expect(container.querySelector('[aria-label="Save loaded dialogue (.md)…"]')).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("waits for the clipboard response and prevents repeated copy while pending", async () => {
  let complete!: () => void
  vi.mocked(writeText).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      complete = resolve
    }),
  )
  const button = container.querySelector<HTMLButtonElement>(
    '[aria-label="Copy loaded dialogue (Markdown)"]',
  )!
  button.focus()
  await act(async () => button.click())
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(button.textContent).toBe("Copying…")
  await act(async () => button.click())
  expect(writeText).toHaveBeenCalledTimes(1)
  const save = container.querySelector<HTMLButtonElement>(
    '[aria-label="Save loaded dialogue (.md)…"]',
  )!
  save.focus()
  await act(async () => complete())
  expect(document.activeElement).toBe(save)
  expect(button.getAttribute("aria-disabled")).toBe("false")
  expect(button.textContent).toBe("Copied")
})

it("does not apply an old clipboard response to a different transcript", async () => {
  let complete!: () => void
  vi.mocked(writeText).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      complete = resolve
    }),
  )
  await click("Copy loaded dialogue (Markdown)")
  const other = {
    ...transcript,
    session: { ...session, filePath: `${session.filePath}.other` },
    entries: [{ ...transcript.entries[0], dialogueText: "Other session" }],
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(other)
  await click("Open other transcript")
  await act(async () => complete())
  const button = container.querySelector<HTMLButtonElement>(
    '[aria-label="Copy loaded dialogue (Markdown)"]',
  )!
  expect(button.textContent).toBe("Copy loaded dialogue (Markdown)")
  expect(writeText).toHaveBeenCalledTimes(1)
  await click("Copy loaded dialogue (Markdown)")
  expect(vi.mocked(writeText).mock.calls.at(-1)![0]).toContain("Other session")
  expect(vi.mocked(writeText).mock.calls.at(-1)![0]).not.toContain("Message 179")
})

it("explains the clipboard and privacy scope before copying", () => {
  const button = container.querySelector<HTMLButtonElement>(
    '[aria-label="Copy loaded dialogue (Markdown)"]',
  )!
  const hint = document.getElementById(button.getAttribute("aria-describedby")!)!
  expect(hint.textContent).toContain("system clipboard")
  expect(hint.textContent).toContain("private data")
  expect(hint.textContent).toContain("Search and display filters do not limit the contents")
  expect(hint.textContent).toContain("new file in the selected folder")
  expect(
    container
      .querySelector('[aria-label="Save loaded dialogue (.md)…"]')
      ?.getAttribute("aria-describedby"),
  ).toBe(hint.id)
  expect(writeText).not.toHaveBeenCalled()
})

it("refuses oversized dialogue without dispatching copy or save", async () => {
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    entries: [{ ...transcript.entries[0], dialogueText: "x".repeat(4 * 1024 * 1024) }],
  })
  await click("Reread file")
  expect(container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')).toBeNull()
  expect(container.querySelector('[aria-label="Save loaded dialogue (.md)…"]')).toBeNull()
  expect(container.querySelector(".transcript-copy-action [role=status]")?.textContent).toContain(
    "too large",
  )
  expect(writeText).not.toHaveBeenCalled()
})

it.each([
  ["another session", "resolve"],
  ["another session", "reject"],
  ["a refreshed snapshot", "resolve"],
  ["a refreshed snapshot", "reject"],
])(
  "ignores old clipboard feedback after %s with identical content (%s)",
  async (context, outcome) => {
    const onError = vi.fn()
    const render = async (value: SessionTranscript) => {
      await act(async () =>
        root.render(
          <TranscriptModal
            lang="en"
            transcriptSession={value.session}
            transcript={value}
            transcriptLoading={false}
            transcriptError={null}
            transcriptSearch=""
            transcriptMode="all"
            launching={null}
            runtimeAvailable
            visibleEntries={value.entries}
            onClose={() => undefined}
            onRefresh={() => undefined}
            onReread={() => undefined}
            onError={onError}
            onSearchChange={() => undefined}
            onClearSearch={() => undefined}
            onModeChange={() => undefined}
          />,
        ),
      )
      await flushFrames()
    }
    await render(transcript)
    let settle!: () => void
    vi.mocked(writeText).mockReturnValueOnce(
      new Promise<void>((resolve, reject) => {
        settle =
          outcome === "resolve"
            ? resolve
            : () => reject(new Error("old synthetic clipboard failure"))
      }),
    )
    await click("Copy loaded dialogue (Markdown)")
    await render({
      ...transcript,
      session:
        context === "another session"
          ? { ...session, filePath: `${session.filePath}.other` }
          : session,
    })
    await act(async () => settle())
    expect(onError).not.toHaveBeenCalled()
    expect(
      container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')?.textContent,
    ).toBe("Copy loaded dialogue (Markdown)")
    expect(writeText).toHaveBeenCalledTimes(1)
  },
)

it.each(["en", "ru"] as const)(
  "keeps a refused search editable and recovers without rereading (%s)",
  async (lang) => {
    await act(async () => root.render(<Harness lang={lang} />))
    await flushFrames()
    await searchFor("needle")
    await click(t(lang, "transcriptNextMatch"))
    expect(currentOccurrence()).not.toBeNull()
    const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
    const previousTop = scroll.scrollTop
    const reads = vi.mocked(readSessionTranscript).mock.calls.length
    const query = "a".repeat(50_000)
    const exec = RegExp.prototype.exec
    vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
      if (this.source === query) throw new SyntaxError("synthetic compiler limit")
      return exec.call(this, text)
    })

    await searchFor(query)
    expect(scroll.scrollTop).toBe(previousTop)
    const input = container.querySelector<HTMLInputElement>("input[type=search]")!
    expect(input.value).toBe(query)
    expect(container.querySelector(".transcript-find-navigation [role=alert]")?.textContent).toBe(
      t(lang, "transcriptSearchUnavailable"),
    )
    expect(container.textContent).not.toContain(t(lang, "transcriptNoMatches"))
    expect(container.querySelector(".transcript-find-navigation [role=status]")).toBeNull()
    expect(container.querySelectorAll("mark")).toHaveLength(0)
    for (const label of ["transcriptPreviousMatch", "transcriptNextMatch"] as const) {
      expect(
        container.querySelector<HTMLButtonElement>(`[aria-label="${t(lang, label)}"]`)?.disabled,
      ).toBe(true)
    }
    const top = scroll.scrollTop
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await flushFrames()
    expect(scroll.scrollTop).toBe(top)
    await click(t(lang, "transcriptMatchCase"))
    expect(input.value).toBe(query)
    expect(container.querySelector(".transcript-find-navigation [role=alert]")).not.toBeNull()

    await searchFor("needle")
    expect(container.querySelector(".transcript-find-navigation [role=alert]")).toBeNull()
    expect(container.querySelector(".transcript-find-navigation [role=status]")?.textContent).toBe(
      "1 / 3",
    )
    expect(currentOccurrence()).not.toBeNull()
    expect(vi.mocked(readSessionTranscript).mock.calls.length).toBe(reads)
    expect(writeText).not.toHaveBeenCalled()
    expect(openContentLink).not.toHaveBeenCalled()

    await searchFor(query)
    await click(t(lang, "clearSearch"))
    expect(input.value).toBe("")
    expect(container.querySelector(".transcript-find-navigation [role=alert]")).toBeNull()
    expect(container.querySelector(".transcript-find-navigation [role=status]")?.textContent).toBe(
      "0 / 0",
    )
    expect(container.querySelectorAll("mark")).toHaveLength(0)
    await click(t(lang, "close"))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  },
)

it("preserves reader actions after an offscreen Markdown failure", async () => {
  const source = "> ".repeat(8000) + "UNIQUE_FALLBACK_NEEDLE"
  const entries = transcript.entries.map((entry, index) =>
    index === 120 ? { ...entry, text: source, dialogueText: source } : entry,
  )
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...transcript, entries })
  await click("Reread file")
  expect(container.querySelector('[role="dialog"]')).not.toBeNull()
  expect(container.querySelector('[data-virtual-index="120"]')).toBeNull()
  await searchFor("UNIQUE_FALLBACK_NEEDLE")
  expect(currentOccurrence()?.textContent).toBe("UNIQUE_FALLBACK_NEEDLE")
  expect(container.querySelector('[data-virtual-index="120"] .markdown-source')?.textContent).toBe(
    source,
  )
  const failedEntry = container.querySelector<HTMLElement>('[data-virtual-index="120"]')!
  const copyText = failedEntry.querySelector<HTMLButtonElement>('[aria-label="Copy text"]')!
  const copyMarkdown = failedEntry.querySelector<HTMLButtonElement>('[aria-label="Copy Markdown"]')!
  await act(async () => copyText.click())
  expect(writeText).toHaveBeenLastCalledWith(source)
  await act(async () => copyMarkdown.click())
  expect(writeText).toHaveBeenLastCalledWith(source)
  await click("Source")
  expect(container.querySelector('[data-virtual-index="120"] .markdown-source')?.textContent).toBe(
    source,
  )
  await click("Formatted")
  expect(currentOccurrence()?.textContent).toBe("UNIQUE_FALLBACK_NEEDLE")
  await click("Close")
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  expect(container.querySelector("button")?.textContent).toBe("Open transcript")
})

it.each(["existing varied", "mixed Markdown"] as const)(
  "reuses formatted bodies on a real Refresh with %s history",
  async (workload) => {
    // Existing beforeEach mounts once; start the measured isolated reader only now.
    act(() => root.unmount())
    container.replaceChildren()
    root = createRoot(container)
    session.filePath = `/tmp/parse-cost-${++sessionNumber}.jsonl`
    const entries = Array.from({ length: 300 }, (_, index) => {
      const entry = transcript.entries[index % transcript.entries.length]
      const body =
        workload === "existing varied"
          ? entry.text
          : `## Entry ${index}\n\n${"Synthetic prose with **emphasis**, Unicode Ж𝄞, and ordinary words. ".repeat(42)}\n\n` +
            "- first item\n- second item\n\n| Key | Value |\n| --- | --- |\n| sample | 42 |\n\n```ts\nconst value = 42\n```\n"
      const text = `${body}\n\nretained-marker-${index}-end`
      return { ...entry, id: `parse-cost-${index}`, text, dialogueText: text }
    })
    const initial: SessionTranscript = { ...transcript, session: { ...session }, entries }
    vi.mocked(readSessionTranscript).mockResolvedValueOnce(initial)
    const lexer = vi.spyOn(marked, "lexer")
    await act(async () => root.render(<Harness />))
    await flushFrames()
    const initialCalls = lexer.mock.calls.length
    await searchFor("retained-marker-140-end")
    expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
    expect(currentOccurrence()?.textContent).toBe("retained-marker-140-end")
    expect(lexer.mock.calls.length).toBe(initialCalls)
    const appended: SessionTranscript = {
      ...initial,
      updatedAt: initial.updatedAt + 1,
      entries: [
        ...initial.entries.map((entry) => ({ ...entry })),
        {
          ...initial.entries[0],
          id: "parse-cost-appended",
          text: "Synthetic appended tail",
          dialogueText: "Synthetic appended tail",
        },
      ],
    }
    const observations: Array<{ phase: string; calls: number }> = []
    for (const [phase, snapshot] of [
      ["appended", appended],
      ["unchanged", { ...appended, entries: appended.entries.map((entry) => ({ ...entry })) }],
    ] as const) {
      let resolveRead!: (value: SessionTranscript) => void
      vi.mocked(readSessionTranscript).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveRead = resolve
        }),
      )
      const beforeCalls = lexer.mock.calls.length
      await click("Reread file")
      expect(container.querySelector(".transcript-state .mini-loader")).not.toBeNull()
      expect(container.querySelectorAll("article[data-virtual-index]")).toHaveLength(0)
      expect(lexer.mock.calls.length).toBe(beforeCalls)
      await act(async () => resolveRead(snapshot))
      await flushFrames()
      observations.push({ phase, calls: lexer.mock.calls.length - beforeCalls })
      expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe(
        "retained-marker-140-end",
      )
      expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
      expect(currentOccurrence()?.textContent).toBe("retained-marker-140-end")
    }
    // Bounded reuse changes parser work, not the complete loaded-text search contract.
    expect(initialCalls).toBe(initial.entries.length)
    expect(observations.map((item) => item.calls)).toEqual([1, 0])
    await searchFor("")
    await click("Latest message")
    expect(container.textContent).toContain("Synthetic appended tail")
    expect(openContentLink).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
  },
)

it("invalidates reuse for selected text and session changes while keeping Source separate", async () => {
  const lexer = vi.spyOn(marked, "lexer")
  const changedProjection: SessionTranscript = {
    ...transcript,
    entries: transcript.entries.map((entry, index) =>
      index === 140 ? { ...entry, dialogueText: "**dialogue-only-marker**" } : { ...entry },
    ),
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(changedProjection)
  await click("Reread file")
  expect(lexer).not.toHaveBeenCalled()
  await click("Dialogue only")
  expect(lexer).toHaveBeenCalledTimes(1)
  await searchFor("dialogue-only-marker")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  expect(currentOccurrence()?.closest("strong")).not.toBeNull()
  await click("Source")
  expect(lexer).toHaveBeenCalledTimes(1)
  expect(currentOccurrence()?.closest(".markdown-source")).not.toBeNull()
  expect(currentOccurrence()?.closest("strong")).toBeNull()
  await click("Formatted")
  expect(lexer).toHaveBeenCalledTimes(1)
  expect(currentOccurrence()?.closest("strong")).not.toBeNull()

  const edited: SessionTranscript = {
    ...changedProjection,
    entries: changedProjection.entries.map((entry, index) =>
      index === 140
        ? { ...entry, text: "**edited-marker**", dialogueText: "**edited-marker**" }
        : { ...entry },
    ),
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(edited)
  await click("Reread file")
  expect(lexer).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  expect(currentOccurrence()).toBeNull()
  await searchFor("edited-marker")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  expect(currentOccurrence()?.textContent).toBe("edited-marker")

  const other = { ...edited, session: { ...session, filePath: `${session.filePath}.other` } }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(other)
  lexer.mockClear()
  await click("Open other transcript")
  expect(lexer).toHaveBeenCalledTimes(180)
  await searchFor("edited-marker")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  await click("Close")
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(edited)
  lexer.mockClear()
  await click("Open transcript")
  expect(lexer).toHaveBeenCalledTimes(180)
  expect(openContentLink).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
})

it("keeps duplicate shared documents as separate searchable and copyable entries", async () => {
  const source = "**shared-marker** body"
  const value: SessionTranscript = {
    ...transcript,
    entries: ["first", "second"].map((id) => ({
      ...transcript.entries[0],
      id,
      text: source,
      dialogueText: source,
    })),
  }
  const lexer = vi.spyOn(marked, "lexer")
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(value)
  await click("Reread file")
  expect(lexer).toHaveBeenCalledTimes(1)
  await searchFor("shared-marker")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 2")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("0")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("0")
  const firstCopy = currentOccurrence()!
    .closest("article")!
    .querySelector<HTMLButtonElement>('[aria-label="Copy text"]')!
  expect(firstCopy).not.toBeNull()
  await act(async () => firstCopy.click())
  expect(writeText).toHaveBeenLastCalledWith("shared-marker body")
  await click("Next match")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("2 / 2")
  expect(currentOccurrence()?.closest("article")?.dataset.virtualIndex).toBe("1")
  expect(currentOccurrence()?.dataset.matchIndex).toBe("1")
  const secondCopy = currentOccurrence()!
    .closest("article")!
    .querySelector<HTMLButtonElement>('[aria-label="Copy text"]')!
  expect(secondCopy).not.toBe(firstCopy)
  await act(async () => secondCopy.click())
  expect(writeText).toHaveBeenCalledTimes(2)
  expect(writeText).toHaveBeenLastCalledWith("shared-marker body")
  expect(lexer).toHaveBeenCalledTimes(1)
  expect(openContentLink).not.toHaveBeenCalled()
})

it("reuses a retained snapshot only after Retry succeeds without displaying it during failure", async () => {
  const lexer = vi.spyOn(marked, "lexer")
  await searchFor("Message 140")
  let rejectRead!: (error: Error) => void
  vi.mocked(readSessionTranscript).mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectRead = reject
    }),
  )
  await click("Reread file")
  expect(container.querySelector(".transcript-state .mini-loader")).not.toBeNull()
  expect(container.querySelectorAll("article[data-virtual-index]")).toHaveLength(0)
  await act(async () => rejectRead(new Error("Synthetic read failure")))
  await flushFrames()
  const error = container.querySelector<HTMLElement>(".transcript-state.is-error")!
  expect(error.textContent).toContain("Synthetic read failure")
  expect(container.querySelectorAll("article[data-virtual-index]")).toHaveLength(0)
  expect(lexer).not.toHaveBeenCalled()
  let resolveRead!: (value: SessionTranscript) => void
  vi.mocked(readSessionTranscript).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveRead = resolve
    }),
  )
  await act(async () => error.querySelector<HTMLButtonElement>("button")!.click())
  expect(container.querySelector(".transcript-state .mini-loader")).not.toBeNull()
  expect(container.querySelectorAll("article[data-virtual-index]")).toHaveLength(0)
  await act(async () =>
    resolveRead({ ...transcript, entries: transcript.entries.map((entry) => ({ ...entry })) }),
  )
  await flushFrames()
  expect(container.querySelector(".transcript-state.is-error")).toBeNull()
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("1 / 1")
  expect(currentOccurrence()?.textContent).toBe("Message 140")
  expect(lexer).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
  expect(openContentLink).not.toHaveBeenCalled()
})

it("shows saved schedule metadata without launching or copying, and removes stale metadata on reread", async () => {
  transcript.savedSchedule = { count: 2, earliestDueAt: Date.UTC(2026, 11, 3, 10, 30) }
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const status = Array.from(container.querySelectorAll('[role="status"]')).find((node) =>
    node.textContent?.includes("OMP scheduled prompts"),
  )
  expect(status?.textContent).toContain("OMP scheduled prompts in saved history: 2")
  expect(status?.textContent).toContain("OMP may send them after resuming the session")
  expect(status?.textContent).toContain("not delivery status")
  expect(writeText).not.toHaveBeenCalled()
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    savedSchedule: undefined,
  })
  await click("Open transcript")
  expect(container.textContent).not.toContain("OMP scheduled prompts in saved history")
  expect(writeText).not.toHaveBeenCalled()
})

it("distinguishes an interrupted saved reply from an ordinary reply without changing source text", async () => {
  transcript = {
    ...transcript,
    updatedAt: 2,
    entries: [
      {
        ...transcript.entries[0],
        answerOutcome: "interrupted",
        text: "Visible partial output",
        dialogueText: "Visible partial output",
      },
      {
        ...transcript.entries[1],
        text: "Ordinary saved output",
        dialogueText: "Ordinary saved output",
      },
    ],
  }
  vi.mocked(readSessionTranscript).mockResolvedValue(transcript)
  await click("Reread file")
  expect(container.querySelectorAll(".saved-answer-outcome")).toHaveLength(1)
  const badge = container.querySelector(".saved-answer-outcome")!
  expect(badge.textContent).toBe("Reply interrupted")
  expect(badge.getAttribute("role")).toBe("note")
  expect(badge.getAttribute("aria-label")).toBe("Reply interrupted")
  const row = badge.closest("article")!
  expect(row.textContent).toContain("Visible partial output")
  expect(row.textContent).not.toContain("Ordinary saved output")
  await click("Source")
  expect(container.querySelector(".saved-answer-outcome")?.textContent).toBe("Reply interrupted")
})

it("returns to one explicitly bookmarked message after remount without storing its text", async () => {
  const eligible = {
    ...transcript.entries[85],
    id: "actual-source-85",
    bookmarkable: true,
    text: "Synthetic private bookmark text",
    dialogueText: "Synthetic private bookmark text",
  }
  const older = { ...transcript.entries[84], bookmarkable: true }
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: transcript.entries.map((entry, index) =>
      index === 85 ? eligible : index === 84 ? older : entry,
    ),
  })
  await click("Open transcript")
  await scrollTo(85 * 92)
  const bookmarkButton = (row: number) =>
    container.querySelector<HTMLButtonElement>(
      `article[data-virtual-index="${row}"] .transcript-bookmark-button`,
    )!
  await act(async () => bookmarkButton(84).click())
  await act(async () => bookmarkButton(85).click())
  expect(bookmarkButton(84).getAttribute("aria-pressed")).toBe("false")
  expect(bookmarkButton(85).getAttribute("aria-pressed")).toBe("true")
  const stored = localStorage.getItem("omp-desktop:transcript-bookmarks-v1")!
  expect(stored).toContain("actual-source-85")
  expect(stored).not.toContain("entry-84")
  expect(stored).not.toContain("Synthetic private bookmark text")
  await act(async () => root.render(null))
  await act(async () => root.render(<Harness />))
  await flushFrames()
  await scrollTo(0)
  expect(readingRow().dataset.virtualIndex).toBe("0")
  await click("Go to bookmark")
  expect(readingRow().textContent).toContain("Synthetic private bookmark text")
  await click("Remove bookmark")
  expect(localStorage.getItem("omp-desktop:transcript-bookmarks-v1")).not.toContain(
    "actual-source-85",
  )
})

it.each(["en", "ru", "zh"] as const)(
  "preserves two independent pinned messages and the old reading bookmark after remount (%s)",
  async (lang) => {
    localStorage.removeItem(referenceMarksKey)
    const old = JSON.stringify([makeReferenceMark(session, "entry-0")], null, 2)
    localStorage.setItem("omp-desktop:transcript-bookmarks-v1", old)
    const complete = {
      ...transcript,
      sourceIdentityVerified: true,
      entries: transcript.entries.map((entry, index) =>
        index === 84 || index === 85 ? { ...entry, bookmarkable: true } : entry,
      ),
    }
    vi.mocked(readSessionTranscript).mockResolvedValue(complete)
    await act(async () => root.render(null))
    await act(async () => root.render(<Harness lang={lang} />))
    await flushFrames()
    await scrollTo(85 * 92)
    const pin = (index: number) =>
      container.querySelector<HTMLButtonElement>(
        `article[data-virtual-index="${index}"] .transcript-reference-pin`,
      )!
    expect(container.querySelector(".transcript-reference-bar")).toBeNull()
    await act(async () => pin(84).click())
    await act(async () => pin(85).click())
    expect(pin(84).getAttribute("aria-pressed")).toBe("true")
    expect(pin(85).getAttribute("aria-pressed")).toBe("true")
    const raw = localStorage.getItem(referenceMarksKey)
    expect(raw).toBe(
      JSON.stringify([
        makeReferenceMark(session, "entry-84"),
        makeReferenceMark(session, "entry-85"),
      ]),
    )
    expect(localStorage.getItem("omp-desktop:transcript-bookmarks-v1")).toBe(old)

    await act(async () => root.render(null))
    await act(async () => root.render(<Harness lang={lang} />))
    await flushFrames()
    await scrollTo(0)
    const bar = () => container.querySelector<HTMLElement>(".transcript-reference-bar")!
    const select = () => bar().querySelector<HTMLSelectElement>("select")!
    const go = () => bar().querySelector<HTMLButtonElement>("button")!
    const remove = () => bar().querySelector<HTMLButtonElement>(".icon-button")!
    const choose = async (id: string) => {
      await act(async () => {
        select().value = referenceMarkKey(makeReferenceMark(session, id)!)
        select().dispatchEvent(new Event("change", { bubbles: true }))
      })
    }
    expect(select().options.length).toBe(3)
    expect(go().disabled).toBe(true)
    await choose("entry-84")
    const reads = vi.mocked(readSessionTranscript).mock.calls.length
    await searchFor("Message 5")
    await act(async () => go().click())
    await flushFrames()
    expect(readingRow().dataset.virtualIndex).toBe("84")
    expect(container.querySelector<HTMLInputElement>("input[type=search]")!.value).toBe("")
    expect(vi.mocked(readSessionTranscript).mock.calls.length).toBe(reads)
    await choose("entry-85")
    await act(async () => go().click())
    await flushFrames()
    expect(readingRow().dataset.virtualIndex).toBe("85")
    expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
    await act(async () => remove().click())
    expect(localStorage.getItem(referenceMarksKey)).toBe(
      JSON.stringify([makeReferenceMark(session, "entry-84")]),
    )
    expect(localStorage.getItem("omp-desktop:transcript-bookmarks-v1")).toBe(old)
    localStorage.removeItem(referenceMarksKey)
  },
)

it("retires a focused pin activation on either membership transition without remounting another row", async () => {
  const legacy = JSON.stringify([makeReferenceMark(session, "entry-0")], null, 2)
  localStorage.setItem("omp-desktop:transcript-bookmarks-v1", legacy)
  localStorage.setItem(referenceMarksKey, JSON.stringify([makeReferenceMark(session, "entry-2")]))
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    sourceIdentityVerified: true,
    entries: transcript.entries.slice(0, 3).map((entry) => ({ ...entry, bookmarkable: true })),
  })
  await act(async () => root.render(null))
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const pin = (index: number) =>
    container.querySelector<HTMLButtonElement>(
      `article[data-virtual-index="${index}"] .transcript-reference-pin`,
    )!
  const other = pin(2)
  const unpinned = pin(1)
  unpinned.focus()
  await act(async () => unpinned.click())
  const pinned = pin(1)
  expect(unpinned.isConnected).toBe(false)
  expect(pinned.getAttribute("aria-pressed")).toBe("true")
  expect(document.activeElement).toBe(pinned)
  expect(pin(2)).toBe(other)
  const afterAdd = localStorage.getItem(referenceMarksKey)
  await act(async () => unpinned.click())
  expect(localStorage.getItem(referenceMarksKey)).toBe(afterAdd)
  await act(async () => pinned.click())
  const fresh = pin(1)
  expect(pinned.isConnected).toBe(false)
  expect(fresh.getAttribute("aria-pressed")).toBe("false")
  expect(document.activeElement).toBe(fresh)
  expect(pin(2)).toBe(other)
  const afterRemove = localStorage.getItem(referenceMarksKey)
  await act(async () => pinned.click())
  expect(localStorage.getItem(referenceMarksKey)).toBe(afterRemove)
  other.focus()
  await act(async () => fresh.click())
  expect(document.activeElement).toBe(other)
  expect(pin(2)).toBe(other)
  expect(localStorage.getItem("omp-desktop:transcript-bookmarks-v1")).toBe(legacy)
  localStorage.removeItem(referenceMarksKey)
})

it.each(["ru", "en", "zh"] as const)(
  "manages a removed session's only pin before the cap without opening its history (%s)",
  async (lang) => {
    const orphan = makeReferenceMark({ ...session, filePath: "/tmp/private-old.jsonl" }, "old-id")!
    const raw = JSON.stringify([orphan], null, 2)
    localStorage.setItem(referenceMarksKey, raw)
    await act(async () => root.render(null))
    await act(async () => root.render(<Harness lang={lang} />))
    await flushFrames()
    const reads = vi.mocked(readSessionTranscript).mock.calls.length
    const bar = () => container.querySelector<HTMLElement>(".transcript-reference-bar")!
    const open = t(lang, "transcriptReferenceAll")
    expect(bar().querySelector("select")).toBeNull()
    expect(bar().outerHTML).not.toContain(orphan.path)
    await click(open)
    expect(document.activeElement).toBe(bar().querySelector("select"))
    expect(bar().textContent).not.toContain(t(lang, "transcriptReferenceDeviceLimit"))
    expect(bar().querySelector<HTMLButtonElement>(".icon-button")!.disabled).toBe(true)
    await click(t(lang, "cancel"))
    expect(document.activeElement).toBe(bar().querySelector("button"))
    expect(bar().outerHTML).not.toContain(orphan.path)
    expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
    await click(open)
    const select = bar().querySelector("select")!
    await act(async () => {
      select.value = referenceMarkKey(orphan)
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
    await click(t(lang, "transcriptReferenceRemove"))
    expect(readSessionTranscript).toHaveBeenCalledTimes(reads)
    expect(localStorage.getItem(referenceMarksKey)).toBe("[]")
    expect(bar()).toBeNull()
    expect(document.activeElement).toBe(container.querySelector(".transcript-scroll"))
    localStorage.removeItem(referenceMarksKey)
  },
)

it("keeps other files out of the local chooser and removes only the explicitly selected pin", async () => {
  const here = makeReferenceMark(session, "entry-1")!
  const other = makeReferenceMark({ ...session, filePath: "/tmp/elsewhere.jsonl" }, here.entryId)!
  localStorage.setItem(referenceMarksKey, JSON.stringify([here, other]))
  await act(async () => root.render(null))
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const bar = container.querySelector<HTMLElement>(".transcript-reference-bar")!
  expect(bar.outerHTML).not.toContain(other.path)
  expect(bar.querySelector("select")!.options[1].value).toBe(referenceMarkKey(here))
  const open = t("en", "transcriptReferenceAll")
  await click(open)
  const select = container.querySelector<HTMLSelectElement>(".transcript-reference-bar select")!
  expect(Array.from(select.options, (option) => option.value)).toEqual([
    "",
    referenceMarkKey(here),
    referenceMarkKey(other),
  ])
  await act(async () => {
    select.value = referenceMarkKey(other)
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await click(t("en", "transcriptReferenceRemove"))
  expect(localStorage.getItem(referenceMarksKey)).toBe(JSON.stringify([here]))
  expect(container.querySelector(".transcript-reference-bar")!.textContent).not.toContain(open)
  localStorage.removeItem(referenceMarksKey)
})

it("retires the cap origin on manager open and close, returns focus to the fresh star without adding", async () => {
  const all = Array.from({ length: 128 }, (_, i) =>
    makeReferenceMark({ ...session, filePath: `/tmp/removed-${i}.jsonl` }, "source")!,
  )
  const raw = JSON.stringify(all)
  localStorage.setItem(referenceMarksKey, raw)
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    sourceIdentityVerified: true,
    entries: transcript.entries.slice(0, 2).map((entry) => ({ ...entry, bookmarkable: true })),
  })
  await act(async () => root.render(null))
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const pin = (index: number) =>
    container.querySelector<HTMLButtonElement>(
      `article[data-virtual-index="${index}"] .transcript-reference-pin`,
    )!
  const other = pin(0)
  const original = pin(1)
  original.focus()
  await act(async () => original.click())
  expect(original.isConnected).toBe(false)
  expect(other.isConnected).toBe(false)
  expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
  const during = pin(1)
  const otherDuring = pin(0)
  const select = container.querySelector<HTMLSelectElement>(".transcript-reference-bar select")!
  expect(document.activeElement).toBe(select)
  await act(async () => {
    select.value = referenceMarkKey(all[10])
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await click(t("en", "transcriptReferenceRemove"))
  const after = pin(1)
  expect(during.isConnected).toBe(false)
  expect(after.getAttribute("aria-pressed")).toBe("false")
  expect(document.activeElement).toBe(after)
  expect(otherDuring.isConnected).toBe(false)
  expect(pin(0).getAttribute("aria-pressed")).toBe("false")
  expect(container.querySelector(".transcript-reference-bar select")).toBeNull()
  expect(container.querySelector(".transcript-reference-bar button")!.textContent).toBe(
    t("en", "transcriptReferenceAll"),
  )
  const remaining = JSON.stringify(all.filter((_, n) => n !== 10))
  expect(localStorage.getItem(referenceMarksKey)).toBe(remaining)
  await act(async () => {
    original.click()
    other.click()
  })
  expect(localStorage.getItem(referenceMarksKey)).toBe(remaining)
  await act(async () => after.click())
  expect(pin(1).getAttribute("aria-pressed")).toBe("true")
  expect(JSON.parse(localStorage.getItem(referenceMarksKey)!).length).toBe(128)
  localStorage.removeItem(referenceMarksKey)
})

it("retires pinned-message actions on a partial or replaced snapshot and preserves exact local metadata until explicit removal", async () => {
  const old = makeReferenceMark(session, "entry-1")!
  localStorage.setItem(referenceMarksKey, JSON.stringify([old]))
  const complete = {
    ...transcript,
    sourceIdentityVerified: true,
    entries: [{ ...transcript.entries[1], bookmarkable: true }],
  }
  vi.mocked(readSessionTranscript).mockResolvedValue(complete)
  await act(async () => root.render(null))
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const pin = container.querySelector<HTMLButtonElement>(".transcript-reference-pin")!
  expect(pin.getAttribute("aria-pressed")).toBe("true")
  vi.mocked(readSessionTranscript).mockResolvedValue({ ...complete, truncated: true })
  await click("Open transcript")
  expect(pin.isConnected).toBe(false)
  expect(container.querySelector(".transcript-reference-pin")).toBeNull()
  const choose = async () => {
    const select = container.querySelector<HTMLSelectElement>(".transcript-reference-bar select")!
    await act(async () => {
      select.value = referenceMarkKey(old)
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }
  await choose()
  expect(
    container.querySelector<HTMLButtonElement>(".transcript-reference-bar button")!.disabled,
  ).toBe(true)
  expect(container.textContent).toContain(t("en", "transcriptReferenceUnavailable"))
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...complete,
    session: { ...session, id: "replacement" },
  })
  await click("Open transcript")
  await choose()
  expect(
    container.querySelector<HTMLButtonElement>(".transcript-reference-bar button")!.disabled,
  ).toBe(true)
  expect(localStorage.getItem(referenceMarksKey)).toBe(JSON.stringify([old]))
  await click(t("en", "transcriptReferenceRemove"))
  expect(localStorage.getItem(referenceMarksKey)).toBe("[]")
  expect(container.querySelector(".transcript-reference-bar")).toBeNull()
  localStorage.removeItem(referenceMarksKey)
})

it("does not jump to a replaced or partially loaded same-path transcript", async () => {
  const eligible = { ...transcript.entries[1], bookmarkable: true }
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [transcript.entries[0], eligible],
  })
  await click("Open transcript")
  await click("Bookmark message")
  const gotoButton = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Go to bookmark",
    )!
  expect(gotoButton().disabled).toBe(false)
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: [{ ...eligible, bookmarkable: false }],
    truncated: true,
  })
  await click("Open transcript")
  expect(gotoButton().disabled).toBe(true)
  expect(container.textContent).toContain("Only part of the history is loaded")
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    session: { ...session, id: "replacement" },
    entries: [eligible],
  })
  await click("Open transcript")
  expect(gotoButton().disabled).toBe(true)
  expect(container.textContent).toContain("different version of this session")
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    session: { ...session, cwd: "/tmp/different-project", projectKey: "different-project" },
    entries: [eligible],
  })
  await click("Open transcript")
  expect(gotoButton().disabled).toBe(true)
  expect(container.textContent).toContain("different version of this session")
})

it("clears the resume selection when a refreshed transcript has a different identity at the same path", async () => {
  await act(async () => root.render(<Harness withResumeModel />))
  const select = () =>
    container.querySelector<HTMLSelectElement>(".transcript-resume-model select")!
  const confirm = () =>
    container.querySelector<HTMLButtonElement>(".transcript-resume-model button")!
  await act(async () => {
    select().value = "fixture/chat"
    select().dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(confirm().disabled).toBe(false)
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    session: { ...session, id: "replacement", createdAt: "2026-02-01" },
  })
  await click("Open transcript")
  expect(select().value).toBe("")
  expect(confirm().disabled).toBe(true)
})

it("jumps to the verified bookmark and does not offer a terminal launch from that reader", async () => {
  await act(async () => root.render(<Harness withResumeModel />))
  vi.mocked(readSessionTranscript).mockResolvedValue({
    ...transcript,
    entries: transcript.entries.map((entry, index) =>
      index === 85 ? { ...entry, bookmarkable: true } : entry,
    ),
  })
  await click("Open project bookmark")
  expect(readingRow().dataset.virtualIndex).toBe("85")
  expect(container.querySelector(".transcript-reread-button")).toBeNull()
  expect(container.querySelector(".transcript-resume-model")).toBeNull()
  await scrollTo(0)
  expect(readingRow().dataset.virtualIndex).toBe("0")
  await click("Open transcript")
  expect(container.querySelector(".transcript-reread-button")).not.toBeNull()
  expect(container.querySelector(".transcript-resume-model")).not.toBeNull()
})

it("opens only explicitly and navigates independent history parts without retaining stale content", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  vi.mocked(readTranscriptPage)
    .mockResolvedValueOnce({
      index: 4,
      total: 25,
      snapshot: "synthetic-token",
      unreadableRecords: 0,
      skippedLongRecord: false,
      dialogue: [
        {
          role: "user",
          text: "Question from the omitted middle",
        },
      ],
    })
    .mockResolvedValueOnce({
      index: 5,
      total: 25,
      snapshot: "synthetic-token",
      unreadableRecords: 0,
      skippedLongRecord: true,
      dialogue: [],
    })
    .mockRejectedValueOnce(new Error("Snapshot changed"))
  await click("Open transcript")
  expect(readTranscriptPage).not.toHaveBeenCalled()
  await click("Browse in parts")
  expect(readTranscriptPage).toHaveBeenNthCalledWith(1, overview, null)
  expect(container.textContent).toContain("Question from the omitted middle")
  expect(container.textContent).toContain("Part 5 of 25")
  expect(container.querySelector(".transcript-page-panel input[type=search]")).not.toBeNull()
  expect(container.querySelector(".transcript-reread-button")).toBeNull()
  await click("Later")
  expect(readTranscriptPage).toHaveBeenNthCalledWith(2, overview, {
    index: 5,
    snapshot: "synthetic-token",
  })
  expect(container.textContent).not.toContain("Question from the omitted middle")
  expect(container.textContent).toContain("Part of a long record was skipped")
  await click("Later")
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("refresh the overview")
  expect(container.textContent).not.toContain("Part 6 of 25")
  await act(async () =>
    container
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  expect(document.activeElement?.textContent).toBe("Browse in parts")
  expect(container.querySelector("input[type=search]")).not.toBeNull()
  await flushFrames()
  const before = readingRow().dataset.virtualIndex
  await scrollTo(3000)
  expect(readingRow().dataset.virtualIndex).not.toBe(before)
})

it("jumps directly to a numbered part with the current snapshot, never reading intermediate parts", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  const read = vi.mocked(readTranscriptPage)
  read.mockImplementation(async (_transcript, next) => ({
    index: next?.index ?? 4,
    total: 60,
    snapshot: "unchanged-fixture",
    unreadableRecords: 0,
    skippedLongRecord: false,
    dialogue: [{ role: "user", text: "Marker " + ((next?.index ?? 4) + 1) }],
  }))

  await click("Open transcript")
  await click("Browse in parts")
  expect(container.textContent).toContain("Part 5 of 60")
  const input = Array.from(container.querySelectorAll("input")).find(
    (field) => field.labels?.[0]?.textContent?.trim() === "Part number",
  )
  expect(input, "jump to a distant part by number").toBeDefined()
  const go = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Go to part",
  )!
  expect(go).toBeDefined()
  const edit = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input!.dispatchEvent(new Event("input", { bubbles: true }))
    })
  for (const invalid of ["", "0", "61", "-1", "3.5", "2e1", "9007199254740993", "5"]) {
    edit(invalid)
    await act(async () => go.click())
    expect(read).toHaveBeenCalledTimes(1)
  }
  edit("45")
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => go.click())
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith(overview, { index: 44, snapshot: "unchanged-fixture" })
  expect(container.textContent).toContain("Part 45 of 60")
  expect(container.textContent).toContain("Marker 45")
  expect(container.textContent).not.toContain("Marker 5")
  await click("Earlier")
  expect(read).toHaveBeenLastCalledWith(overview, { index: 43, snapshot: "unchanged-fixture" })
  read.mockRejectedValueOnce(new Error("Snapshot changed"))
  edit("1")
  await act(async () => go.click())
  expect(read).toHaveBeenCalledTimes(4)
  expect(read).toHaveBeenLastCalledWith(overview, { index: 0, snapshot: "unchanged-fixture" })
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("refresh the overview")
  expect(container.textContent).not.toContain("Marker 44")
  expect(container.textContent).not.toContain("Part 1 of 60")
  expect(writeText).not.toHaveBeenCalled()
})

it("finds remembered literal text in the omitted middle through explicit bounded part batches", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  const read = vi.mocked(readTranscriptPage)
  read.mockImplementation(async (_transcript, next) => {
    const index = next?.index ?? 4
    return {
      index,
      total: 60,
      snapshot: "verified-fixture",
      unreadableRecords: 0,
      skippedLongRecord: index === 8,
      dialogue: [
        {
          role: "assistant",
          text: index === 35 ? "Review NEEDLE [КЛЮЧ]. <literal>" : `Marker ${index + 1}`,
        },
      ],
    }
  })
  await click("Open transcript")
  await click("Browse in parts")
  expect(container.textContent).toContain("Part 5 of 60")
  const field = container.querySelector<HTMLInputElement>(
    '.transcript-page-panel input[type="search"]',
  )
  expect(field, "find remembered dialogue beyond the retained beginning and end").not.toBeNull()
  field!.focus()
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "needle [ключ].",
    )
    field!.dispatchEvent(new Event("input", { bubbles: true }))
  })
  expect(read).toHaveBeenCalledTimes(1)
  await click("Find in this part")
  expect(read).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain("No match in checked parts")
  for (let batch = 0; batch < 7; batch++) {
    await click("Search next 4 parts")
    expect(read).toHaveBeenCalledTimes(1 + 4 * (batch + 1))
    expect(container.textContent).toContain("Part 5 of 60")
    expect(container.textContent).toContain("No match in checked parts")
  }
  await click("Search next 4 parts")
  expect(read).toHaveBeenCalledTimes(32)
  expect(read.mock.calls.map(([, cursor]) => cursor?.index ?? 4)).toEqual(
    Array.from({ length: 32 }, (_, index) => index + 4),
  )
  expect(
    read.mock.calls
      .slice(1)
      .every(
        ([history, cursor]) => history === overview && cursor?.snapshot === "verified-fixture",
      ),
  ).toBe(true)
  expect(container.textContent).toContain("Part 36 of 60")
  expect(container.textContent).toContain("First match in part 36")
  expect(container.textContent).toContain("NEEDLE [КЛЮЧ].")
  expect(container.textContent).toContain("Some checked records were skipped or unreadable")
  expect(container.querySelector("literal")).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("searches the loaded part locally, reveals a literal offscreen match and leaves later reads explicit", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  const read = vi.mocked(readTranscriptPage)
  read.mockResolvedValueOnce({
    index: 4,
    total: 60,
    snapshot: "verified-fixture",
    unreadableRecords: 0,
    skippedLongRecord: false,
    dialogue: Array.from({ length: 60 }, (_, row) => ({
      role: "assistant" as const,
      text: row === 50 ? "<keep> LITERAL [мир]." : `Message ${row}`,
    })),
  })
  await click("Open transcript")
  await click("Browse in parts")
  const field = container.querySelector<HTMLInputElement>(
    '.transcript-page-panel input[type="search"]',
  )!
  const modal = container.querySelector<HTMLElement>(".transcript-page-panel")!
  act(() =>
    modal.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
    ),
  )
  expect(document.activeElement).toBe(field)
  for (const invalid of ["", "x", "  ", "x".repeat(101)]) {
    await searchFor(invalid)
    await click("Find in this part")
    await click("Search next 4 parts")
    expect(read).toHaveBeenCalledTimes(1)
  }
  await searchFor("literal [МИР].")
  await click("Find in this part")
  expect(read).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain("First match in part 5")
  expect(container.querySelector(".transcript-part-search-result mark")?.textContent).toBe(
    "LITERAL [мир].",
  )
  expect(
    container.querySelector('article[data-virtual-index="50"] mark[data-part-search-match]')
      ?.textContent,
  ).toBe("LITERAL [мир].")
  expect(container.querySelector("keep")).toBeNull()
  await searchFor("other text")
  expect(container.querySelector(".transcript-part-search-result")).toBeNull()
  expect(container.querySelector("mark[data-part-search-match]")).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

it.each(["snapshot", "index", "total", "rejected"] as const)(
  "fails closed without claiming checked coverage when the adjacent page is %s",
  async (change) => {
    const overview = { ...transcript, truncated: true }
    vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
    const read = vi.mocked(readTranscriptPage)
    const page = {
      index: 4,
      total: 60,
      snapshot: "verified-fixture",
      unreadableRecords: 0,
      skippedLongRecord: false,
      dialogue: [{ role: "assistant" as const, text: "Reading place" }],
    }
    read.mockResolvedValueOnce(page)
    if (change === "rejected") read.mockRejectedValueOnce(new Error("Snapshot changed"))
    else
      read.mockResolvedValueOnce({
        ...page,
        index: change === "index" ? 6 : 5,
        total: change === "total" ? 61 : 60,
        snapshot: change === "snapshot" ? "other" : page.snapshot,
        dialogue: [{ role: "user", text: "Needle from a different snapshot" }],
      })
    await click("Open transcript")
    await click("Browse in parts")
    await searchFor("Needle")
    await click("Search next 4 parts")
    expect(read).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("refresh the overview")
    expect(container.textContent).not.toContain("Reading place")
    expect(container.textContent).not.toContain("Needle from a different snapshot")
    expect(container.querySelector(".transcript-part-search-result")).toBeNull()
    await click("Search next 4 parts")
    expect(read).toHaveBeenCalledTimes(2)
  },
)

it("excludes overlapping actions during a part scan and stops issuing reads immediately on leaving", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  const read = vi.mocked(readTranscriptPage)
  const page = {
    index: 4,
    total: 60,
    snapshot: "verified-fixture",
    unreadableRecords: 0,
    skippedLongRecord: false,
    dialogue: [{ role: "assistant" as const, text: "Reading place" }],
  }
  read.mockResolvedValueOnce(page)
  let finish!: (value: typeof page) => void
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await click("Open transcript")
  await click("Browse in parts")
  await searchFor("needle")
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (x) => x.textContent === label,
    )!
  const next = button("Search next 4 parts")
  act(() => {
    next.click()
    next.click()
    button("Later").click()
    button("Earlier").click()
    button("Find in this part").click()
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(container.textContent).toContain("Checking later parts")
  expect(container.textContent).toContain("Reading place")
  await click("Back to history overview")
  expect(container.querySelector(".transcript-page-panel")).toBeNull()
  await act(async () =>
    finish({ ...page, index: 5, dialogue: [{ role: "assistant", text: "Late needle" }] }),
  )
  expect(read).toHaveBeenCalledTimes(2)
  expect(container.textContent).not.toContain("Late needle")
  read.mockResolvedValueOnce({ ...page, snapshot: "new-fixture" })
  await click("Browse in parts")
  expect(read).toHaveBeenLastCalledWith(overview, null)
  expect(
    container.querySelector<HTMLInputElement>('.transcript-page-panel input[type="search"]')?.value,
  ).toBe("")
  expect(container.querySelector(".transcript-part-search-result")).toBeNull()
})

it("checks only remaining parts at the end and preserves an explicit numbered jump", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  const read = vi.mocked(readTranscriptPage)
  read.mockImplementation(async (_transcript, cursor) => ({
    index: cursor?.index ?? 57,
    total: 60,
    snapshot: "verified-fixture",
    unreadableRecords: 0,
    skippedLongRecord: false,
    dialogue: [{ role: "user", text: `Marker ${cursor?.index ?? 57}` }],
  }))
  await click("Open transcript")
  await click("Browse in parts")
  await searchFor("absent")
  await click("Search next 2 parts")
  expect(read.mock.calls.map(([, cursor]) => cursor?.index ?? 57)).toEqual([57, 58, 59])
  expect(container.textContent).toContain("Part 58 of 60")
  expect(container.textContent).toContain("No later parts remain")
  const next = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (x) => x.textContent === "Search next 4 parts",
  )!
  expect(next.getAttribute("aria-disabled")).toBe("true")
  await click("Search next 4 parts")
  expect(read).toHaveBeenCalledTimes(3)
  const field = container.querySelector<HTMLInputElement>(".transcript-part-jump input")!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "31")
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await click("Go to part")
  expect(read).toHaveBeenCalledTimes(4)
  expect(read).toHaveBeenLastCalledWith(overview, { index: 30, snapshot: "verified-fixture" })
  expect(container.textContent).toContain("Part 31 of 60")
  expect(container.querySelector(".transcript-part-search-result")).toBeNull()
  expect(
    container.querySelector<HTMLInputElement>('.transcript-page-panel input[type="search"]')?.value,
  ).toBe("absent")
  expect(writeText).not.toHaveBeenCalled()
})

it("starts a new checked range after a hit and leaves the overview search independent", async () => {
  const overview = { ...transcript, truncated: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(overview)
  const read = vi.mocked(readTranscriptPage)
  read.mockImplementation(async (_transcript, cursor) => {
    const index = cursor?.index ?? 4
    return {
      index,
      total: 14,
      snapshot: "verified-fixture",
      unreadableRecords: 0,
      skippedLongRecord: false,
      dialogue: [
        { role: "assistant", text: index === 4 || index === 11 ? "Needle present" : "Other" },
      ],
    }
  })
  await click("Open transcript")
  await searchFor("original overview query")
  await click("Browse in parts")
  expect(
    container.querySelector<HTMLInputElement>('.transcript-page-panel input[type="search"]')?.value,
  ).toBe("")
  await searchFor("needle")
  await click("Find in this part")
  expect(container.textContent).toContain("First match in part 5")
  await click("Search next 4 parts")
  expect(container.textContent).toContain("Checked parts: 6–9.")
  expect(container.textContent).not.toContain("Checked parts: 5–9.")
  expect(container.textContent).toContain("No match in checked parts")
  await click("Search next 4 parts")
  expect(container.textContent).toContain("First match in part 12")
  expect(container.textContent).toContain("Checked parts: 6–12.")
  expect(read.mock.calls.map(([, cursor]) => cursor?.index ?? 4)).toEqual([
    4, 5, 6, 7, 8, 9, 10, 11,
  ])
  await click("Search next 2 parts")
  expect(container.textContent).toContain("Checked parts: 13–14.")
  expect(container.textContent).toContain("No match in checked parts")
  await click("Back to history overview")
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe(
    "original overview query",
  )
})

function excerptCheckbox(index: number) {
  return container.querySelector<HTMLInputElement>(
    `article[data-virtual-index="${index}"] input[type="checkbox"]`,
  )
}

it("copies only checked messages in transcript order, including beyond the mounted rows", async () => {
  await click("Select messages")
  expect(container.textContent).toContain("Messages selected: 0")
  expect(container.querySelector('[aria-label="Copy selected (Markdown)"]')).toBeNull()
  expect(container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')).toBeNull()
  await scrollTo(65 * 102)
  const later = excerptCheckbox(65)!
  expect(later.getAttribute("aria-label")).toBe("Select message 66: Assistant")
  await act(async () => later.click())
  await scrollTo(0)
  expect(excerptCheckbox(65)).toBeNull()
  await act(async () => excerptCheckbox(0)!.click())
  expect(container.textContent).toContain("Messages selected: 2")
  expect(writeText).not.toHaveBeenCalled()
  await click("Copy selected (Markdown)")
  const copied = vi.mocked(writeText).mock.calls.at(-1)![0]
  expect(copied.indexOf("  selected\ntext  ")).toBeGreaterThan(-1)
  expect(copied.indexOf("  selected\ntext  ")).toBeLessThan(copied.indexOf("Message 65"))
  expect(copied).not.toMatch(/Message 64|Message 66|Message 179/)
  expect(readSessionTranscript).toHaveBeenCalledTimes(1)
  await act(async () => excerptCheckbox(0)!.click())
  await click("Copy selected (Markdown)")
  expect(vi.mocked(writeText).mock.calls.at(-1)![0]).not.toContain("  selected\ntext  ")
  await click("Select messages")
  expect(container.querySelector('[aria-label="Copy selected (Markdown)"]')).toBeNull()
  expect(container.querySelector('[aria-label="Copy loaded dialogue (Markdown)"]')).not.toBeNull()
})

it("resets selection on reread, even when the new snapshot contains the same row ids", async () => {
  await click("Select messages")
  await act(async () => excerptCheckbox(0)!.click())
  let complete!: (snapshot: SessionTranscript) => void
  vi.mocked(readSessionTranscript).mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve
    }),
  )
  await click("Reread file")
  expect(container.querySelector('[aria-label="Copy selected (Markdown)"]')).toBeNull()
  const changed: SessionTranscript = {
    ...transcript,
    entries: transcript.entries.map((entry) => ({ ...entry })),
  }
  await act(async () => complete(changed))
  await flushFrames()
  await click("Select messages")
  expect(excerptCheckbox(0)?.checked).toBe(false)
  expect(container.textContent).toContain("Messages selected: 0")
  expect(writeText).not.toHaveBeenCalled()
})

it("does not offer excerpt selection for non-dialogue text in the service view", async () => {
  await click("Dialogue + service")
  await click("Select messages")
  await scrollTo(120 * 102)
  expect(container.querySelector('article[data-virtual-index="120"]')).not.toBeNull()
  expect(excerptCheckbox(120)).toBeNull()
  expect(excerptCheckbox(121)).not.toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

async function openHistoryReadReport() {
  const panel = container.querySelector<HTMLElement>(".history-read-report")!
  expect(panel).not.toBeNull()
  const trigger = panel.querySelector<HTMLButtonElement>(".history-read-report-trigger")!
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
  expect(panel.querySelector(".history-read-report-content button")).toBeNull()
  expect(document.getElementById(trigger.getAttribute("aria-controls")!)?.hidden).toBe(true)
  trigger.focus()
  await act(async () => trigger.click())
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(document.getElementById(trigger.getAttribute("aria-controls")!)?.hidden).toBe(false)
  return panel
}

it("previews and copies only safe loaded-history facts, not raw fields or filtered dialogue", async () => {
  const marker = "PRIVATE_NOT_FOR_REPORT"
  const entry = {
    id: marker,
    role: marker,
    timestamp: marker,
    text: marker,
    dialogueText: marker,
    category: "dialogue" as const,
    model: marker,
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...transcript,
    session: {
      ...session,
      projectKey: marker,
      title: marker,
      id: marker,
      cwd: marker,
      model: marker,
    },
    entries: [entry, { ...entry, category: "service", id: marker + "-service" }],
    malformedRecords: 2,
    truncated: true,
    incompleteLastRecord: true,
  })
  await click("Open transcript")
  await searchFor(marker + "-search")
  const panel = await openHistoryReadReport()
  const preview = panel.querySelector("pre")!.textContent!
  expect(preview).toContain("Entries in snapshot: 2")
  expect(preview).toContain("Malformed records skipped: 2")
  expect(preview).toContain("Read size limit reached: Yes")
  expect(preview).toContain("Incomplete or unreadable ending detected: Yes")
  expect(preview).not.toContain(marker)
  expect(preview).not.toContain(session.filePath)
  expect(writeText).not.toHaveBeenCalled()
  await click("Copy history read report")
  expect(writeText).toHaveBeenCalledExactlyOnceWith(preview)
})

it("copies a history failure without the error text or invented loaded counts", async () => {
  const marker = "PRIVATE_FAILURE_CONTEXT_0123"
  vi.mocked(readSessionTranscript).mockRejectedValueOnce(new Error(marker))
  await click("Open transcript")
  expect(container.textContent).toContain(marker)
  const panel = await openHistoryReadReport()
  const preview = panel.querySelector("pre")!.textContent!
  expect(preview).toContain("Could not read the file")
  expect(preview).not.toContain(marker)
  expect(preview).not.toContain("Entries in snapshot")
  expect(writeText).not.toHaveBeenCalled()
  await click("Copy history read report")
  expect(writeText).toHaveBeenCalledExactlyOnceWith(preview)
})

it("withdraws the previous copy control while a refresh is pending and resets the preview", async () => {
  const panel = await openHistoryReadReport()
  expect(panel.querySelector("button")).not.toBeNull()
  let resolve!: (value: SessionTranscript) => void
  vi.mocked(readSessionTranscript).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await click("Open transcript")
  expect(container.querySelector(".history-read-report")).toBeNull()
  await act(async () =>
    resolve({ ...transcript, entries: [], truncated: false, malformedRecords: 0 }),
  )
  const refreshed = await openHistoryReadReport()
  expect(refreshed.querySelector("pre")!.textContent).toContain("Entries in snapshot: 0")
  expect(writeText).not.toHaveBeenCalled()
})

it("closes only the share preview on Escape and returns keyboard focus to its button", async () => {
  const panel = await openHistoryReadReport()
  const copy = panel.querySelector<HTMLButtonElement>(".history-read-report-content button")!
  copy.focus()
  act(() => copy.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
  expect(panel.querySelector(".history-read-report-content button")).toBeNull()
  expect(document.activeElement).toBe(panel.querySelector(".history-read-report-trigger"))
  expect(container.querySelector(".transcript-panel")).not.toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("dismisses the preview when focus moves on without stealing focus", async () => {
  const panel = await openHistoryReadReport()
  const copy = panel.querySelector<HTMLButtonElement>(".history-read-report-content button")!
  const search = container.querySelector<HTMLInputElement>("input[type=search]")!
  act(() => copy.focus())
  expect(panel.querySelector(".history-read-report-content button")).not.toBeNull()
  act(() => search.focus())
  expect(panel.querySelector(".history-read-report-content button")).toBeNull()
  expect(document.activeElement).toBe(search)
})

it("dismisses the preview on outside pointer without changing the open transcript", async () => {
  const panel = await openHistoryReadReport()
  const search = container.querySelector<HTMLInputElement>("input[type=search]")!
  act(() => search.dispatchEvent(new Event("pointerdown", { bubbles: true })))
  expect(panel.querySelector(".history-read-report-content button")).toBeNull()
  expect(container.querySelector(".transcript-panel")).not.toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("does not dismiss a selectable preview when blur has no outside focus target", async () => {
  const panel = await openHistoryReadReport()
  const trigger = panel.querySelector<HTMLButtonElement>(".history-read-report-trigger")!
  const preview = panel.querySelector<HTMLElement>("pre")!
  act(() => {
    trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }))
    preview.dispatchEvent(new Event("pointerdown", { bubbles: true }))
  })
  expect(panel.querySelector(".history-read-report-content button")).not.toBeNull()
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
})

it("focuses the share button before hiding previously focused raw details", async () => {
  const details = container.querySelector<HTMLDetailsElement>(".session-details")!
  act(() => details.querySelector("summary")!.click())
  expect(details.open).toBe(true)
  const rawCopy = details.querySelector<HTMLButtonElement>("button")!
  act(() => rawCopy.focus())
  expect(document.activeElement).toBe(rawCopy)
  const trigger = container.querySelector<HTMLButtonElement>(".history-read-report-trigger")!
  await act(async () => trigger.click())
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(writeText).not.toHaveBeenCalled()
})

it("shows only the projected end-of-snapshot OMP exit without starting a session", async () => {
  transcript = {
    ...transcript,
    recordedExit: { kind: "signal", recordedAt: "2026-12-04T06:05:00Z" },
  }
  vi.mocked(readSessionTranscript).mockImplementation(async () => transcript)
  await click("Open transcript")
  const status = container.querySelector(".transcript-recorded-exit")
  expect(status?.textContent).toContain("In the final OMP record")
  expect(status?.textContent).toContain("the process stopped on a signal.")
  expect(vi.mocked(writeText)).not.toHaveBeenCalled()
  expect(vi.mocked(openContentLink)).not.toHaveBeenCalled()

  transcript = { ...transcript, recordedExit: undefined }
  await click("Open transcript")
  expect(container.querySelector(".transcript-recorded-exit")).toBeNull()
})

it("opens only the selected journal without losing the underlying transcript or Escape focus", async () => {
  vi.mocked(readRecordedFileChanges).mockResolvedValueOnce({
    files: [{ path: "/tmp/fixture/проверка.txt", changes: 2, lastChangeAt: 1760000000000 }],
    omittedPaths: 1,
    skippedRecords: 1,
    revision: "a".repeat(64),
  })
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Session files"]')!
  expect(trigger).toBeTruthy()
  expect(readRecordedFileChanges).not.toHaveBeenCalled()
  await act(async () => trigger.click())
  const panel = container.querySelector<HTMLElement>(".recorded-files-panel")!
  expect(document.activeElement).toBe(panel)
  const files = panel.querySelector<HTMLElement>('[aria-label="Recorded files list"]')!
  expect(files.tabIndex).toBe(0)
  await act(async () => files.focus())
  expect(document.activeElement).toBe(files)
  expect(panel.textContent).toContain("/tmp/fixture/проверка.txt")
  expect(panel.textContent).toContain("Recorded changes: 2")
  expect(panel.textContent).toContain("Earlier paths not shown: 1")
  expect(panel.textContent).toContain("Some records were skipped: 1.")
  expect(readRecordedFileChanges).toHaveBeenCalledExactlyOnceWith(transcript.session)
  expect(container.querySelector(".transcript-panel")?.parentElement?.hasAttribute("inert")).toBe(
    true,
  )
  await act(async () =>
    files.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  expect(container.querySelector(".recorded-files-panel")).toBeNull()
  expect(container.querySelector(".transcript-panel")).not.toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(writeText).not.toHaveBeenCalled()
  expect(openContentLink).not.toHaveBeenCalled()
})

it("discards a late journal result when the reader moves to another snapshot", async () => {
  let complete!: (value: Awaited<ReturnType<typeof readRecordedFileChanges>>) => void
  vi.mocked(readRecordedFileChanges).mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve
    }),
  )
  await click("Session files")
  expect(container.querySelector(".recorded-files-panel")).not.toBeNull()
  const other = {
    ...transcript.session,
    id: "another-fixture",
    filePath: `${session.filePath}.other`,
    title: "Another fixture",
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({ ...transcript, session: other })
  await click("Open other transcript")
  expect(container.querySelector(".recorded-files-panel")).toBeNull()
  expect(container.querySelector("#transcript-title")?.textContent).toBe("Another fixture")
  await act(async () =>
    complete({
      files: [{ path: "/tmp/previous-archive.ts", changes: 1, lastChangeAt: 1760000000000 }],
      omittedPaths: 0,
      skippedRecords: 0,
      revision: "a".repeat(64),
    }),
  )
  expect(container.textContent).not.toContain("previous-archive.ts")
  expect(container.querySelector(".recorded-files-panel")).toBeNull()
})

it("loads recorded edits only on explicit selection and ignores the prior path's late text", async () => {
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const revision = "f".repeat(64)
  const firstPath = "/tmp/private-a"
  const secondPath = "/tmp/private-b"
  vi.mocked(readRecordedFileChanges).mockResolvedValueOnce({
    files: [firstPath, secondPath].map((path) => ({
      path,
      changes: 1,
      lastChangeAt: 1760000000000,
    })),
    omittedPaths: 0,
    skippedRecords: 0,
    revision,
  })
  let resolveFirst!: (
    result: NonNullable<Awaited<ReturnType<typeof readRecordedFileEdits>>>,
  ) => void
  vi.mocked(readRecordedFileEdits)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve
      }),
    )
    .mockResolvedValueOnce(null)
  await click("Session files")
  expect(readRecordedFileEdits).not.toHaveBeenCalled()
  await click("View edits: " + firstPath)
  expect(readRecordedFileEdits).toHaveBeenLastCalledWith(transcript.session, firstPath, revision)
  await click("View edits: " + secondPath)
  expect(readRecordedFileEdits).toHaveBeenLastCalledWith(transcript.session, secondPath, revision)
  await act(async () =>
    resolveFirst({
      omittedWrites: 0,
      writes: [
        {
          at: 1760000000000,
          preview: {
            kind: "inline",
            omittedHunks: 0,
            hunks: [
              {
                originalLine: 1,
                removedLines: 0,
                insertedLines: 1,
                insertedText: "<img src=never-loaded> Not from selected path",
                shortened: false,
              },
            ],
          },
        },
      ],
    }),
  )
  const panel = container.querySelector(".recorded-files-panel")!
  expect(panel.textContent).toContain("Edits unavailable")
  expect(panel.textContent).not.toContain("Not from selected path")
  expect(panel.querySelector(".recorded-edits-preview img")).toBeNull()
})

it("shows inline edit text literally and distinguishes separately stored payloads", async () => {
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const path = "/tmp/literal-edit"
  vi.mocked(readRecordedFileChanges).mockResolvedValueOnce({
    files: [{ path, changes: 2, lastChangeAt: 1760000000000 }],
    omittedPaths: 0,
    skippedRecords: 0,
    revision: "a".repeat(64),
  })
  vi.mocked(readRecordedFileEdits).mockResolvedValueOnce({
    omittedWrites: 0,
    writes: [
      {
        at: 1760000000000,
        preview: {
          kind: "inline",
          omittedHunks: 0,
          hunks: [
            {
              originalLine: 3,
              removedLines: 1,
              insertedLines: 1,
              insertedText: "<img src=never-loaded> saved text",
              shortened: false,
            },
          ],
        },
      },
      { at: 1750000000000, preview: { kind: "external" } },
    ],
  })
  await click("Session files")
  await click("View edits: " + path)
  const preview = container.querySelector(".recorded-edits-preview")!
  expect(preview.textContent).toContain("Position before edit: 3")
  expect(preview.textContent).toContain("lines removed: 1")
  expect(preview.querySelector("pre")?.textContent).toBe("<img src=never-loaded> saved text")
  expect(preview.querySelector("img")).toBeNull()
  expect(preview.textContent).toContain("The text is stored separately")
})

it("reads side answers separately and restores the correct trigger on Escape", async () => {
  await act(async () => root.render(<Harness />))
  await flushFrames()
  const first = {
    question: "First side question",
    answer: "<img src=lost onerror=synthetic> Literal answer",
    status: "complete" as const,
    updatedAt: 1760000000000,
    textShortened: false,
  }
  vi.mocked(readSavedSideQuestions).mockResolvedValueOnce({
    topics: [
      {
        id: "topic-1",
        first,
        followUps: [
          {
            ...first,
            question: "A follow-up",
            answer: "Saved fragment",
            status: "running",
            textShortened: true,
          },
        ],
        omittedFollowUps: 7,
      },
    ],
    omittedTopics: 2,
    skippedTopics: 1,
  })
  const trigger = container.querySelector<HTMLButtonElement>(
    '[aria-label="Side questions (/btw)"]',
  )!
  await act(async () => trigger.click())
  const panel = container.querySelector<HTMLElement>(".saved-side-questions-panel")!
  expect(document.activeElement).toBe(panel)
  expect(container.querySelector(".transcript-panel")?.closest("[inert]")).not.toBeNull()
  expect(readSavedSideQuestions).toHaveBeenLastCalledWith(transcript.session)
  const topic = panel.querySelector(".side-question-topic")!
  const heading = topic.querySelector<HTMLButtonElement>(".side-question-toggle")!
  expect(heading.getAttribute("aria-expanded")).toBe("false")
  expect(heading.textContent).toContain("First side question")
  expect(heading.textContent).toContain("Follow-ups: 8")
  await act(async () => heading.click())
  expect(heading.getAttribute("aria-expanded")).toBe("true")
  expect(topic.querySelector("img")).toBeNull()
  expect(topic.textContent).toContain("<img src=lost onerror=synthetic> Literal answer")
  expect(topic.textContent).toContain("Saved before completion")
  expect(topic.textContent).toContain("Only part of the text is shown.")
  expect(panel.textContent).toContain("Records not read: 1.")
  expect(panel.textContent).toContain("Earlier topics not shown: 2.")
  await act(async () => {
    heading.focus()
    heading.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  })
  expect(container.querySelector(".saved-side-questions-panel")).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

it("distinguishes no readable side history from a saved empty directory", async () => {
  await act(async () => root.render(<Harness />))
  await flushFrames()
  vi.mocked(readSavedSideQuestions)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ topics: [], omittedTopics: 0, skippedTopics: 0 })
  await click("Side questions (/btw)")
  const panel = () => container.querySelector<HTMLElement>(".saved-side-questions-panel")!
  expect(panel().textContent).toContain("Saved history is missing or unavailable.")
  await act(async () =>
    panel().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  await click("Side questions (/btw)")
  expect(panel().textContent).toContain("No questions in the saved history.")
})

it("keeps keyboard selection and restricts search and actions to the requested saved branch", async () => {
  const ordinary = {
    ...transcript,
    session: { ...transcript.session, source: "omp" },
    entries: transcript.entries.slice(0, 3),
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(ordinary)
  await click("Reread file")
  expect(container.querySelector(".transcript-panel")?.textContent).toContain("Message 1")

  let resolve!: (value: SessionTranscript) => void
  vi.mocked(readScopedSessionTranscript).mockReturnValueOnce(
    new Promise((done) => (resolve = done)),
  )
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === "Saved branch",
  )!
  act(() => button.focus())
  await click("Saved branch")
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute("aria-pressed")).toBe("true")
  expect(container.querySelector(".transcript-panel")?.textContent).not.toContain("Message 1")
  expect(container.querySelector(".transcript-reread-button")).toBeNull()
  expect(container.querySelector(".transcript-copy-action")).toBeNull()
  await act(async () => resolve({ ...ordinary, entries: [ordinary.entries[2]] }))
  await flushFrames()
  expect(document.activeElement).toBe(button)
  expect(container.querySelector(".transcript-panel")?.textContent).toContain("Message 2")
  await searchFor("Message 1")
  expect(container.querySelector('[aria-label="Matches"]')?.textContent).toBe("0 / 0")
  await click("Source")
  expect(container.querySelector(".transcript-panel")?.textContent).not.toContain("Message 1")
  expect(container.querySelector(".transcript-copy-action")).toBeNull()

  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(null)
  await click("Reread file")
  expect(container.querySelector(".transcript-panel")?.textContent).toContain(
    "Could not verify the saved branch",
  )
  expect(container.querySelector(".transcript-reread-button")).toBeNull()
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(ordinary)
  await click("Dialogue only")
  expect(container.querySelector(".transcript-panel")?.textContent).toContain("Message 1")
})

const delegatedReviewer = {
  agentId: "Reviewer",
  sessionId: "019c625b-b900-7000-8000-000000000002",
  createdAt: "2026-02-20T10:20:30.000Z",
  revision: "a".repeat(64),
}
const delegatedScout = { ...delegatedReviewer, agentId: "Scout", revision: "b".repeat(64) }
const delegatedList = {
  agents: [delegatedReviewer, delegatedScout],
  skipped: 1,
  unchecked: 2,
  omitted: 3,
  directoryLimited: true,
  artifactsAbsent: false,
}
const delegatedDialogue = {
  messages: [
    { role: "user" as const, text: "  проверь\t世界\n", shortened: false },
    { role: "assistant" as const, text: "<img src=private>  Review 😀\n", shortened: true },
  ],
  earlierBytesOmitted: true,
  omittedMessages: 4,
  skippedLongRecords: 1,
  unreadableRecords: 2,
  incompleteLastRecord: true,
}

async function ordinaryDelegatedParent(lang: Lang = "en") {
  transcript = { ...transcript, session: { ...transcript.session, source: "omp" } }
  vi.mocked(readSessionTranscript).mockResolvedValue(transcript)
  await act(async () => root.render(<Harness lang={lang} />))
  await flushFrames()
  await click("Open transcript")
  const trigger = container.querySelector<HTMLButtonElement>(
    `[aria-label="${t(lang, "delegatedHistoryTitle")}"]`,
  )!
  expect(trigger).toBeTruthy()
  return trigger
}

it.each(["en", "ru", "zh"] as const)(
  "lists saved direct agents only on explicit action and displays one selected dialogue (%s)",
  async (lang) => {
    const trigger = await ordinaryDelegatedParent(lang)
    const scroll = container.querySelector<HTMLElement>(".transcript-scroll")!
    await scrollTo(300)
    const before = scroll.scrollTop
    vi.mocked(listSavedDelegatedAgents).mockResolvedValueOnce(delegatedList)
    vi.mocked(readSavedDelegatedDialogue).mockResolvedValueOnce(delegatedDialogue)
    expect(listSavedDelegatedAgents).not.toHaveBeenCalled()
    expect(readSavedDelegatedDialogue).not.toHaveBeenCalled()
    await act(async () => trigger.click())
    const panel = container.querySelector<HTMLElement>(".delegated-history-panel")!
    expect(document.activeElement).toBe(panel)
    expect(container.querySelector(".transcript-panel")?.closest("[inert]")).not.toBeNull()
    expect(listSavedDelegatedAgents).toHaveBeenCalledExactlyOnceWith(transcript.session)
    expect(readSavedDelegatedDialogue).not.toHaveBeenCalled()
    expect(panel.textContent).toContain(t(lang, "delegatedHistoryDirectoryLimited"))
    expect(panel.textContent).toContain(t(lang, "delegatedHistorySkipped").replace("{count}", "1"))
    expect(panel.textContent).toContain(
      t(lang, "delegatedHistoryUnchecked").replace("{count}", "2"),
    )
    expect(panel.textContent).toContain(t(lang, "delegatedHistoryOmitted").replace("{count}", "3"))
    const reviewer = panel.querySelector<HTMLButtonElement>(
      `[aria-label="${t(lang, "delegatedHistoryRead").replace("{agent}", "Reviewer")}"]`,
    )!
    expect(reviewer).toBeTruthy()
    await act(async () => {
      reviewer.focus()
      const repeat = new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
      })
      expect(reviewer.dispatchEvent(repeat)).toBe(false)
      reviewer.click()
    })
    expect(readSavedDelegatedDialogue).toHaveBeenCalledExactlyOnceWith(
      transcript.session,
      delegatedReviewer,
    )
    expect(document.activeElement?.textContent).toBe("Reviewer")
    const text = panel.querySelectorAll(".delegated-history-message .side-question-text")
    expect(text[0].textContent).toBe("  проверь\t世界\n")
    expect(text[1].textContent).toBe("<img src=private>  Review 😀\n")
    expect(panel.querySelector("img")).toBeNull()
    expect(panel.textContent).toContain(t(lang, "delegatedHistoryEarlierBytes"))
    expect(panel.textContent).toContain(
      t(lang, "delegatedHistoryOmittedMessages").replace("{count}", "4"),
    )
    expect(panel.textContent).toContain(t(lang, "delegatedHistoryMessageShortened"))
    expect(panel.textContent).toContain(t(lang, "delegatedHistoryIncomplete"))
    const back = panel.querySelector<HTMLButtonElement>(".delegated-history-toolbar button")!
    await act(async () => {
      back.focus()
      back.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    const restored = panel.querySelector<HTMLButtonElement>(
      `[aria-label="${t(lang, "delegatedHistoryRead").replace("{agent}", "Reviewer")}"]`,
    )!
    expect(document.activeElement).toBe(restored)
    expect(readSavedDelegatedDialogue).toHaveBeenCalledTimes(1)
    expect(listSavedDelegatedAgents).toHaveBeenCalledTimes(1)
    await act(async () =>
      restored.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(container.querySelector(".delegated-history-panel")).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(scroll.scrollTop).toBe(before)
    expect(writeText).not.toHaveBeenCalled()
    expect(openContentLink).not.toHaveBeenCalled()
  },
)

it.each(["en", "ru", "zh"] as const)(
  "restores the sixteenth subagent's list scroll and visible focus after Back and a resized Escape (%s)",
  async (lang) => {
    const trigger = await ordinaryDelegatedParent(lang)
    const parentScroll = await scrollTo(300)
    const parentTop = parentScroll.scrollTop
    const agents = Array.from({ length: 16 }, (_, index) => ({
      ...delegatedReviewer,
      agentId: `Agent${index + 1}`,
      revision: index.toString(16).repeat(64),
    }))
    const last = agents[15]
    vi.mocked(listSavedDelegatedAgents).mockResolvedValueOnce({ ...delegatedList, agents })
    vi.mocked(readSavedDelegatedDialogue).mockResolvedValue(delegatedDialogue)
    const listSelector = ".delegated-history-panel [role=region]"
    const rowSelector = `[aria-label="${t(lang, "delegatedHistoryRead").replace("{agent}", last.agentId)}"]`
    let listHeight = 260
    const listTop = 100
    const rowOffset = 1070
    const rowHeight = 80
    const originalGeometry = vi
      .mocked(HTMLElement.prototype.getBoundingClientRect)
      .getMockImplementation()!
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.matches(listSelector)) return new DOMRect(0, listTop, 500, listHeight)
      if (this.matches(rowSelector)) {
        const scroll = this.closest<HTMLElement>(listSelector)!
        return new DOMRect(0, listTop + rowOffset - scroll.scrollTop, 500, rowHeight)
      }
      return originalGeometry.call(this)
    })
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches(listSelector) ? listHeight : 480
    })
    await act(async () => trigger.click())
    const list = () => container.querySelector<HTMLElement>(listSelector)!
    const row = () => container.querySelector<HTMLButtonElement>(rowSelector)!
    const assertVisible = () => {
      expect(document.activeElement).toBe(row())
      expect(row().getBoundingClientRect().top).toBeGreaterThanOrEqual(listTop)
      expect(row().getBoundingClientRect().bottom).toBeLessThanOrEqual(listTop + listHeight)
      expect(parentScroll.scrollTop).toBe(parentTop)
    }
    list().scrollTop = 900
    await act(async () => {
      row().focus()
      row().click()
    })
    // jsdom does not clamp the reused scrollport when its content shrinks.
    container.querySelector<HTMLElement>(".delegated-history-detail")!.scrollTop = 0
    await click(t(lang, "delegatedHistoryBack"))
    expect(list().scrollTop).toBe(900)
    assertVisible()
    await act(async () => row().click())
    container.querySelector<HTMLElement>(".delegated-history-detail")!.scrollTop = 0
    listHeight = 160
    const heading = container.querySelector<HTMLElement>(".delegated-history-detail h3")!
    await act(async () =>
      heading.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(list().scrollTop).toBe(990)
    assertVisible()
    expect(listSavedDelegatedAgents).toHaveBeenCalledTimes(1)
    expect(readSavedDelegatedDialogue).toHaveBeenCalledTimes(2)
    expect(readSavedDelegatedDialogue).toHaveBeenNthCalledWith(1, transcript.session, last)
    expect(readSavedDelegatedDialogue).toHaveBeenNthCalledWith(2, transcript.session, last)
    await act(async () =>
      row().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(document.activeElement).toBe(trigger)
    expect(parentScroll.scrollTop).toBe(parentTop)
  },
)

it("discards a late child result after Back and a different explicit selection", async () => {
  const trigger = await ordinaryDelegatedParent()
  let complete!: (value: Awaited<ReturnType<typeof readSavedDelegatedDialogue>>) => void
  vi.mocked(listSavedDelegatedAgents).mockResolvedValueOnce(delegatedList)
  vi.mocked(readSavedDelegatedDialogue)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve
      }),
    )
    .mockResolvedValueOnce({
      ...delegatedDialogue,
      messages: [{ role: "assistant", text: "SCOUT_ONLY", shortened: false }],
    })
  await act(async () => trigger.click())
  await click("Read saved dialogue of Reviewer")
  const panel = container.querySelector<HTMLElement>(".delegated-history-panel")!
  expect(panel.textContent).toContain("Reading saved dialogue")
  await click("Back to subagents")
  await click("Read saved dialogue of Scout")
  expect(panel.textContent).toContain("SCOUT_ONLY")
  await act(async () =>
    complete({
      ...delegatedDialogue,
      messages: [{ role: "assistant", text: "LATE_REVIEWER", shortened: false }],
    }),
  )
  expect(panel.textContent).not.toContain("LATE_REVIEWER")
  expect(readSavedDelegatedDialogue).toHaveBeenCalledTimes(2)
  expect(listSavedDelegatedAgents).toHaveBeenCalledTimes(1)
})

it("discards late list data when the parent snapshot changes", async () => {
  const trigger = await ordinaryDelegatedParent()
  let complete!: (value: Awaited<ReturnType<typeof listSavedDelegatedAgents>>) => void
  vi.mocked(listSavedDelegatedAgents).mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve
    }),
  )
  await act(async () => trigger.click())
  const other = {
    ...transcript.session,
    id: "another-fixture",
    filePath: `${session.filePath}.other`,
    title: "Another fixture",
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({ ...transcript, session: other })
  await click("Open other transcript")
  expect(container.querySelector(".delegated-history-panel")).toBeNull()
  await act(async () => complete(delegatedList))
  expect(container.querySelector(".delegated-history-panel")).toBeNull()
  expect(container.querySelector("#transcript-title")?.textContent).toBe("Another fixture")
  expect(readSavedDelegatedDialogue).not.toHaveBeenCalled()
})

it("discards a late child result after the same parent path is replaced by another identity", async () => {
  const trigger = await ordinaryDelegatedParent()
  let complete!: (value: Awaited<ReturnType<typeof readSavedDelegatedDialogue>>) => void
  vi.mocked(listSavedDelegatedAgents).mockResolvedValueOnce(delegatedList)
  vi.mocked(readSavedDelegatedDialogue).mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve
    }),
  )
  await act(async () => trigger.click())
  await click("Read saved dialogue of Reviewer")
  const other = {
    ...transcript.session,
    id: "different-session-same-path",
    title: "Replacement parent",
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({ ...transcript, session: other })
  await click("Open other transcript")
  expect(container.querySelector(".delegated-history-panel")).toBeNull()
  await act(async () =>
    complete({
      ...delegatedDialogue,
      messages: [{ role: "assistant", text: "STALE_CHILD_CANARY", shortened: false }],
    }),
  )
  expect(container.textContent).not.toContain("STALE_CHILD_CANARY")
  expect(container.querySelector("#transcript-title")?.textContent).toBe("Replacement parent")
  expect(readSavedDelegatedDialogue).toHaveBeenCalledTimes(1)
})

it("distinguishes an absent artifact directory, an unavailable list, and a changed child without automatic rereads", async () => {
  const trigger = await ordinaryDelegatedParent()
  vi.mocked(listSavedDelegatedAgents)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      agents: [],
      skipped: 0,
      unchecked: 0,
      omitted: 0,
      directoryLimited: false,
      artifactsAbsent: true,
    })
    .mockResolvedValueOnce(delegatedList)
  vi.mocked(readSavedDelegatedDialogue).mockResolvedValueOnce(null)
  await act(async () => trigger.click())
  const panel = container.querySelector<HTMLElement>(".delegated-history-panel")!
  expect(panel.textContent).toContain("could not be verified or read")
  await click("Refresh list")
  expect(panel.textContent).toContain("There is no saved artifacts folder")
  await click("Refresh list")
  await click("Read saved dialogue of Reviewer")
  expect(panel.textContent).toContain("The dialogue changed or is unavailable")
  expect(readSavedDelegatedDialogue).toHaveBeenCalledTimes(1)
  expect(listSavedDelegatedAgents).toHaveBeenCalledTimes(3)
  await click("Back to subagents")
  expect(listSavedDelegatedAgents).toHaveBeenCalledTimes(3)
})

it("does not offer delegated history for a non-OMP transcript", () => {
  expect(container.querySelector('[aria-label="Saved subagents"]')).toBeNull()
  expect(listSavedDelegatedAgents).not.toHaveBeenCalled()
})
