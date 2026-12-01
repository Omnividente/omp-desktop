/** @vitest-environment jsdom */
import { act, useLayoutEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { readSessionTranscript } from "./api"
import { useTranscript, type TranscriptState } from "./useTranscript"
import type { SessionTranscript } from "./types"

vi.mock("./api", () => ({
  readSessionTranscript: vi.fn(),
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

it("opens only explicitly verified shortcut history, preserving the bound target on file reread", async () => {
  const clean = {
    ...transcript("/work.jsonl"),
    sourceIdentityVerified: true,
    entries: [
      {
        id: "message-a",
        role: "user",
        category: "dialogue" as const,
        text: "TARGET_A",
        dialogueText: "TARGET_A",
        timestamp: "2026-01-01",
      },
    ],
  }
  const different = {
    ...clean,
    session: { ...clean.session, id: "different-id", title: "SUBSTITUTED_HISTORY" },
    entries: [{ ...clean.entries[0], text: "SOURCE_B_TEXT", dialogueText: "SOURCE_B_TEXT" }],
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(clean).mockResolvedValueOnce(different)
  await act(async () => state.loadProjectShortcut(clean.session))
  expect(state.transcriptFromShortcut).toBe(true)
  expect(container.textContent).toContain("TARGET_A")
  await act(async () => state.refreshTranscript())
  expect(readSessionTranscript).toHaveBeenNthCalledWith(2, "/work.jsonl")
  expect(state.transcript).toBeNull()
  expect(state.transcriptSession).toBe(clean.session)
  expect(state.transcriptError).toContain("same complete history")
  expect(container.textContent).not.toMatch(/SOURCE_B_TEXT|SUBSTITUTED_HISTORY|TARGET_A/)

  vi.mocked(readSessionTranscript).mockResolvedValueOnce(different)
  await act(async () => state.loadTranscript(clean.session))
  expect(state.transcriptFromShortcut).toBe(false)
  expect(container.textContent).toContain("SOURCE_B_TEXT")
})

it.each([
  { sourceIdentityVerified: false },
  { sourceIdentityVerified: undefined },
  { truncated: true },
  { malformedRecords: 1 },
  { incompleteLastRecord: true },
])("rejects unverified or incomplete shortcut snapshots: %o", async (patch) => {
  const clean = { ...transcript("/work.jsonl"), sourceIdentityVerified: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({ ...clean, ...patch })
  await act(async () => state.loadProjectShortcut(clean.session))
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toContain("same complete history")
})

it.each([
  { filePath: "/aliases/same.jsonl" },
  { cwd: "/different/project" },
  { createdAt: "different-date" },
])("rejects a loaded shortcut identity mismatch: %o", async (patch) => {
  const clean = { ...transcript("/work.jsonl"), sourceIdentityVerified: true }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...clean,
    session: { ...clean.session, ...patch },
  })
  await act(async () => state.loadProjectShortcut(clean.session))
  expect(state.transcript).toBeNull()
  expect(state.transcriptSession).toBe(clean.session)
  expect(state.transcriptError).toContain("same complete history")
})

it("does not read imported histories through the project shortcut", async () => {
  const imported = transcript("/imported-omp-abcdef-copy-1.jsonl")
  await act(async () => state.loadProjectShortcut(imported.session))
  expect(readSessionTranscript).not.toHaveBeenCalled()
  expect(state.transcriptError).toContain("same complete history")
})
