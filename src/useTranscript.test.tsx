/** @vitest-environment jsdom */
import { act, useLayoutEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { readScopedSessionTranscript, readSessionTranscript } from "./api"
import { useTranscript, type TranscriptState } from "./useTranscript"
import type { SessionTranscript } from "./types"

vi.mock("./api", () => ({
  readSessionTranscript: vi.fn(),
  readScopedSessionTranscript: vi.fn(),
  errorMessage: (error: unknown) => String(error),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let state: TranscriptState
let root: Root
let container: HTMLDivElement
function Harness() {
  const current = useTranscript("en")
  useLayoutEffect(() => {
    state = current
  }, [current])
  return current.transcriptSession ? (
    <section role="dialog">
      <h1>{current.transcriptSession.title}</h1>
      <span>{current.transcriptMode}</span>
      {current.visibleEntries.map((entry) => (
        <p key={entry.id}>{entry.text}</p>
      ))}
    </section>
  ) : null
}
function transcript(path: string): SessionTranscript {
  return {
    session: {
      id: path,
      title: path,
      filePath: path,
      cwd: "/project",
      projectKey: "project",
      pinnedTitle: null,
      parentSessionPath: null,
      createdAt: "2026-01-01",
      updatedAt: 1,
      model: null,
      thinkingLevel: null,
      configuredThinkingLevel: null,
      source: "test",
      hasMessages: true,
      primaryProviderPinned: false,
    },
    entries: [],
    updatedAt: 1,
    truncated: false,
    malformedRecords: 0,
    incompleteLastRecord: false,
  }
}
function pendingRead() {
  let resolve!: (value: SessionTranscript) => void
  let reject!: (error: Error) => void
  const promise = new Promise<SessionTranscript>((done, fail) => {
    resolve = done
    reject = fail
  })
  vi.mocked(readSessionTranscript).mockReturnValueOnce(promise)
  return { resolve, reject }
}
beforeEach(() => {
  vi.resetAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(<Harness />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it("does not reopen a reader closed while a direct-path read was pending", async () => {
  const read = pendingRead()
  let loading!: Promise<void>
  act(() => {
    loading = state.loadTranscriptPath("/a.jsonl")
  })
  act(() => state.closeTranscript())
  await act(async () => {
    read.resolve(transcript("/a.jsonl"))
    await loading
  })
  expect(container.querySelector('[role="dialog"]')).toBeNull()
})

it("keeps the newer reader open and reports only current direct-read errors", async () => {
  const obsolete = pendingRead()
  const errors = vi.fn()
  let first!: Promise<void>
  act(() => {
    first = state.loadTranscriptPath("/old.jsonl").catch(errors)
  })
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(transcript("/new.jsonl"))
  await act(async () => state.loadTranscriptPath("/new.jsonl"))
  await act(async () => {
    obsolete.reject(new Error("obsolete"))
    await first
  })
  expect(container.querySelector("h1")?.textContent).toBe("/new.jsonl")
  expect(errors).not.toHaveBeenCalled()
  const failure = new Error("unreadable")
  vi.mocked(readSessionTranscript).mockRejectedValueOnce(failure)
  await act(async () => state.loadTranscriptPath("/missing.jsonl").catch(errors))
  expect(errors).toHaveBeenCalledWith(failure)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
})

it("honors a sidebar open of the same path rather than the preceding pending direct read", async () => {
  const obsolete = pendingRead()
  let first!: Promise<void>
  act(() => {
    first = state.loadTranscriptPath("/a.jsonl")
  })
  const full = transcript("/a.jsonl")
  full.entries = [
    {
      id: "tool",
      timestamp: "2026-01-01",
      role: "tool",
      category: "service",
      text: "Service output",
      dialogueText: null,
    },
  ]
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))
  await act(async () => {
    obsolete.resolve(transcript("obsolete"))
    await first
  })
  expect(container.querySelector("h1")?.textContent).toBe("/a.jsonl")
  expect(container.textContent).toContain("Service output")
})

function branchedSnapshot(path: string): SessionTranscript {
  return {
    ...transcript(path),
    entries: ["shared", "archived", "current"].map((id) => ({
      id,
      timestamp: "2026-01-01",
      role: "user",
      category: "dialogue",
      text: id,
      dialogueText: id,
    })),
  }
}

function savedBranch(full: SessionTranscript): SessionTranscript {
  return { ...full, entries: full.entries.filter((entry) => entry.id !== "archived") }
}

it("reads the narrow branch only on demand and never broadens on refresh", async () => {
  const full = branchedSnapshot("/a.jsonl")
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))
  expect(readScopedSessionTranscript).not.toHaveBeenCalled()
  expect(state.visibleEntries.map((e) => e.id)).toEqual(["shared", "archived", "current"])
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(savedBranch(full))
  await act(async () => state.setMode("savedBranch"))
  expect(readScopedSessionTranscript).toHaveBeenCalledExactlyOnceWith(full.session, "savedBranch")
  expect(state.visibleEntries.map((e) => e.id)).toEqual(["shared", "current"])
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(null)
  await act(async () => state.refreshTranscript())
  expect(state.transcriptMode).toBe("savedBranch")
  expect(state.visibleEntries).toEqual([])
  expect(readSessionTranscript).toHaveBeenCalledTimes(1)
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.setMode("all"))
  expect(readScopedSessionTranscript).toHaveBeenLastCalledWith(full.session, "ordinary")
  expect(state.visibleEntries.map((e) => e.id)).toEqual(["shared", "archived", "current"])
})

it("aborts a saved-branch result for a replacement at the same path", async () => {
  const full = branchedSnapshot("/a.jsonl")
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce({
    ...savedBranch(full),
    session: { ...full.session, cwd: "/different-project" },
  })
  await act(async () => state.setMode("savedBranch"))
  expect(state.transcript).toBeNull()
  expect(state.visibleEntries).toEqual([])
  expect(state.transcriptError).toContain("different session")
})

it("does not restore ordinary history or runtime actions against a replaced file", async () => {
  const full = branchedSnapshot("/a.jsonl")
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))
  vi.mocked(readScopedSessionTranscript).mockRejectedValueOnce(new Error("Cannot verify identity"))
  await act(async () => state.setMode("savedBranch"))
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce({
    ...full,
    session: { ...full.session, createdAt: "2026-01-02" },
  })
  await act(async () => state.setMode("all"))
  expect(state.transcriptMode).toBe("savedBranch")
  expect(state.visibleEntries).toEqual([])
  expect(state.transcriptError).toContain("different session")
})

it.each([
  "normal mode",
  "close",
  "same path re-open",
  "different session",
  "refresh",
  "explicit branch retry",
] as const)("does not apply an obsolete branch response after %s", async (supersession) => {
  const full = branchedSnapshot("/a.jsonl")
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))

  let resolve!: (value: SessionTranscript) => void
  vi.mocked(readScopedSessionTranscript).mockReturnValueOnce(
    new Promise((done) => (resolve = done)),
  )
  act(() => state.setMode("savedBranch"))
  expect(state.transcriptLoading).toBe(true)
  expect(state.visibleEntries).toEqual([])

  const other = branchedSnapshot("/other.jsonl")
  if (supersession === "normal mode") {
    vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(full)
    await act(async () => state.setMode("all"))
  } else if (supersession === "close") {
    act(() => state.closeTranscript())
  } else if (supersession === "refresh" || supersession === "explicit branch retry") {
    vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(null)
    await act(async () => {
      if (supersession === "refresh") state.refreshTranscript()
      else state.setMode("savedBranch")
    })
  } else {
    const replacement = supersession === "same path re-open" ? full : other
    vi.mocked(readSessionTranscript).mockResolvedValueOnce(replacement)
    await act(async () => state.loadTranscript(replacement.session))
  }

  const current = state.transcript
  await act(async () => resolve(savedBranch(full)))
  expect(state.transcript).toBe(current)
  expect(state.transcriptLoading).toBe(false)
  expect(state.transcriptError).toBeNull()
})
