/** @vitest-environment jsdom */
import { act, useLayoutEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { readSessionTranscript, readScopedSessionTranscript } from "./api"
import { useTranscript, type TranscriptState } from "./useTranscript"
import type { SessionTranscript } from "./types"

vi.mock("./api", () => ({
  readSessionTranscript: vi.fn(),
  readScopedSessionTranscript: vi.fn(),
  backendErrorCode: (error: unknown) =>
    error && typeof error === "object" && "code" in error ? error.code : null,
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

function bookTrans() {
  const full = transcript("/a.jsonl")
  full.entries = [
    {
      id: "exact-mark",
      text: "marked",
      dialogueText: "marked",
      kind: "message",
      role: "user",
      category: "dialogue",
      timestamp: "2026-01-01",
      bookmarkable: true,
    },
  ]
  const bookmark = {
    path: full.session.filePath,
    sessionId: full.session.id,
    cwd: full.session.cwd,
    createdAt: full.session.createdAt,
    entryId: "exact-mark",
  }
  return { full, bookmark }
}

it("validates the marked entry once, reads only on click and refreshes without a repeated jump", async () => {
  const { full, bookmark } = bookTrans()
  vi.mocked(readSessionTranscript).mockResolvedValue(full)
  expect(readSessionTranscript).not.toHaveBeenCalled()
  await act(async () => state.loadTranscriptBookmark(full.session, bookmark))
  expect(readSessionTranscript).toHaveBeenCalledExactlyOnceWith(full.session.filePath)
  expect(state.transcriptBookmarkEntryId).toBe("exact-mark")
  expect(state.transcriptBookmarkReader).toBe(true)
  expect(state.transcriptMode).toBe("all")
  await act(async () => state.refreshTranscript())
  expect(state.transcriptBookmarkEntryId).toBeNull()
  expect(state.transcriptBookmarkReader).toBe(true)
  expect(state.transcript).toBe(full)
  await act(async () => state.loadTranscript(full.session))
  expect(state.transcriptBookmarkReader).toBe(false)
})

it.each(["replaced", "partial", "duplicate", "absent", "pending-line", "broken-record"] as const)(
  "does not display an unverified bookmarked session (%s)",
  async (reason) => {
    const { full, bookmark } = bookTrans()
    const result = {
      ...full,
      session: reason === "replaced" ? { ...full.session, createdAt: "different" } : full.session,
      entries:
        reason === "duplicate"
          ? [...full.entries, ...full.entries]
          : reason === "absent"
            ? []
            : full.entries,
      truncated: reason === "partial",
      incompleteLastRecord: reason === "pending-line",
      malformedRecords: reason === "broken-record" ? 1 : 0,
    }
    vi.mocked(readSessionTranscript).mockResolvedValue(result)
    await act(async () => state.loadTranscriptBookmark(full.session, bookmark))
    expect(state.transcript).toBeNull()
    expect(state.transcriptError).toBeTruthy()
    expect(state.transcriptBookmarkReader).toBe(true)
    expect(state.transcriptBookmarkEntryId).toBeNull()
    await act(async () => state.refreshTranscript())
    expect(state.transcript).toBeNull()
  },
)

it("never opens after a pending bookmark reader is closed", async () => {
  const { full, bookmark } = bookTrans()
  const pending = pendingRead()
  let loading!: Promise<void>
  act(() => {
    loading = state.loadTranscriptBookmark(full.session, bookmark)
  })
  act(() => state.closeTranscript())
  await act(async () => {
    pending.resolve(full)
    await loading
  })
  expect(state.transcriptSession).toBeNull()
  expect(state.transcriptBookmarkEntryId).toBeNull()
  expect(state.transcriptBookmarkReader).toBe(false)
})

it("does not display a cross-project read of a replaced file and can retry the same choice", async () => {
  const saved = transcript("/shared.jsonl")
  const replacement = transcript("/shared.jsonl")
  replacement.session.id = "different-id"
  replacement.session.title = "Wrong history"
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(replacement)
  await act(async () => state.loadTranscript(saved.session, true))
  expect(state.otherProjectRead).toBe(true)
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toContain("Could not verify the selected session")
  expect(container.textContent).not.toContain("Wrong history")

  vi.mocked(readSessionTranscript).mockResolvedValueOnce(saved)
  await act(async () => state.loadTranscript(saved.session, true))
  expect(state.otherProjectRead).toBe(true)
  expect(state.transcript).toEqual(saved)

  act(() => state.closeTranscript())
  expect(state.otherProjectRead).toBe(false)
})

it("opens scoped hits in raw dialogue mode and suppresses a replaced session, including on refresh", async () => {
  const expected = transcript("/a.jsonl")
  const replaced = {
    ...expected,
    session: { ...expected.session, id: "different-id", cwd: "/other", projectKey: "other" },
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(replaced)
  await act(async () =>
    state.loadDialogueMatch(expected.session, "literal phrase", {
      byteOffset: "42",
      rowSha256: "a".repeat(64),
    }),
  )
  expect(state.transcript).toBeNull()
  expect(state.transcriptSession?.id).toBe(expected.session.id)
  expect(state.transcriptError).toContain("The session changed")
  expect(state.transcriptMode).toBe("dialogue")
  expect(state.transcriptSearch).toBe("literal phrase")
  expect(state.transcriptInitialSourceMode).toBe(true)
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(replaced)
  await act(async () => state.refreshTranscript(expected.session))
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toContain("The session changed")
  act(() => state.closeTranscript())
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(expected)
  await act(async () => state.loadTranscript(expected.session))
  expect(state.transcript).toEqual(expected)
  expect(state.transcriptInitialSourceMode).toBe(false)
})

it("does not reopen or refresh a project hit at a different occurrence when its record changed", async () => {
  const snapshot = transcript("/one.jsonl")
  snapshot.entries = [
    {
      id: "repeat",
      timestamp: "",
      role: "user",
      category: "dialogue",
      text: "needle early",
      dialogueText: "needle early",
    },
    {
      id: "repeat",
      timestamp: "",
      role: "assistant",
      category: "dialogue",
      text: "needle latest",
      dialogueText: "needle latest",
    },
  ]
  const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({ ...snapshot, matchedEntryIndex: 1 })
  await act(async () => state.loadDialogueMatch(snapshot.session, "needle", anchor))
  expect(readSessionTranscript).toHaveBeenLastCalledWith("/one.jsonl", anchor)
  expect(state.transcriptDialogueTarget).toEqual({ index: 1, query: "needle" })
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(snapshot)
  await act(async () => state.refreshTranscript(snapshot.session))
  expect(readSessionTranscript).toHaveBeenLastCalledWith("/one.jsonl", anchor)
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toContain("matched message is no longer")
  expect(state.transcriptDialogueTarget).toBeNull()
})

it("asks to search again only when a scoped anchor became stale", async () => {
  const snapshot = transcript("/one.jsonl")
  const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
  vi.mocked(readSessionTranscript).mockRejectedValueOnce({ code: "project_dialogue_match_stale" })
  await act(async () =>
    state.loadDialogueMatch(snapshot.session, "needle", anchor, snapshot.session.cwd),
  )
  expect(state.transcriptError).toContain("search again")
  expect(state.transcriptMatchMissing).toBe(true)
  expect(state.transcript).toBeNull()

  vi.mocked(readSessionTranscript).mockRejectedValueOnce(new Error("Temporary read failure"))
  await act(async () =>
    state.loadDialogueMatch(snapshot.session, "needle", anchor, snapshot.session.cwd),
  )
  expect(state.transcriptError).toContain("Temporary read failure")
  expect(state.transcriptMatchMissing).toBe(false)
})

it("retains the selected project scope when refreshing after a new phrase", async () => {
  const snapshot = transcript("/one.jsonl")
  const workspace = snapshot.session.cwd
  const expectedScope = {
    workspacePath: workspace,
    sessionId: snapshot.session.id,
    cwd: snapshot.session.cwd,
    createdAt: snapshot.session.createdAt,
  }
  const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(snapshot)
  await act(async () => state.loadDialogueMatch(snapshot.session, "first", anchor, workspace))
  expect(readSessionTranscript).toHaveBeenLastCalledWith("/one.jsonl", anchor, expectedScope)
  expect(state.transcriptSearchWorkspacePath).toBe(workspace)
  act(() => state.setSearch("second"))
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...snapshot,
    session: { ...snapshot.session, createdAt: "replaced" },
  })
  await act(async () => state.refreshTranscript(snapshot.session))
  expect(readSessionTranscript).toHaveBeenLastCalledWith("/one.jsonl", undefined, expectedScope)
  expect(state.transcriptError).toContain("The session changed")
  expect(state.transcript).toBeNull()
  act(() => state.closeTranscript())
  expect(state.transcriptSearchWorkspacePath).toBeNull()
})

function branchedSnapshot(path: string): SessionTranscript {
  const full = transcript(path)
  return {
    ...full,
    session: { ...full.session, source: "omp" },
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

it("only enables the saved branch for a verified legacy-compaction capability", async () => {
  const full = {
    ...branchedSnapshot("/legacy.jsonl"),
    malformedRecords: 1,
    sourceIdentityVerified: false,
    legacySavedBranchReadable: true,
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))
  expect(state.transcriptSavedBranchAllowed).toBe(true)
  expect(state.transcript).toBe(full)
  expect(state.visibleEntries.map((e) => e.id)).toEqual(["shared", "archived", "current"])
  expect(readScopedSessionTranscript).not.toHaveBeenCalled()

  const branch = { ...savedBranch(full), legacySavedBranchReadable: undefined }
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(branch)
  await act(async () => state.setMode("savedBranch"))
  expect(readScopedSessionTranscript).toHaveBeenCalledExactlyOnceWith(full.session, "savedBranch")
  expect(state.visibleEntries.map((e) => e.id)).toEqual(["shared", "current"])
  expect(state.transcript?.malformedRecords).toBe(1)
  expect(state.transcript?.sourceIdentityVerified).toBe(false)
  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(null)
  await act(async () => state.refreshTranscript())
  expect(state.transcriptMode).toBe("savedBranch")
  expect(state.visibleEntries).toEqual([])
  expect(readSessionTranscript).toHaveBeenCalledTimes(1)

  vi.mocked(readScopedSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.setMode("all"))
  expect(readScopedSessionTranscript).toHaveBeenLastCalledWith(full.session, "ordinary")
  expect(state.visibleEntries.map((e) => e.id)).toEqual(["shared", "archived", "current"])
  expect(state.transcriptSavedBranchAllowed).toBe(true)
  expect(state.transcript?.malformedRecords).toBe(1)
})

it.each([
  { legacySavedBranchReadable: false },
  { legacySavedBranchReadable: undefined },
  { legacySavedBranchReadable: "true" as unknown as boolean },
  { truncated: true },
  { incompleteLastRecord: true },
  { entries: [] },
])("withholds the legacy branch when any normal gate fails: %o", async (patch) => {
  const full = {
    ...branchedSnapshot("/legacy.jsonl"),
    malformedRecords: 1,
    legacySavedBranchReadable: true,
    ...patch,
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(full)
  await act(async () => state.loadTranscript(full.session))
  expect(state.transcriptSavedBranchAllowed).toBe(false)
  await act(async () => state.setMode("savedBranch"))
  expect(readScopedSessionTranscript).not.toHaveBeenCalled()
})

it.each([{ source: "codex" }, { createdAt: "" }])(
  "withholds legacy branch for unsupported source or missing identity: %o",
  async (patch) => {
    const full = branchedSnapshot("/legacy.jsonl")
    const legacy = {
      ...full,
      session: { ...full.session, ...patch },
      malformedRecords: 1,
      legacySavedBranchReadable: true,
    }
    vi.mocked(readSessionTranscript).mockResolvedValueOnce(legacy)
    await act(async () => state.loadTranscript(legacy.session))
    expect(state.transcriptSavedBranchAllowed).toBe(false)
    expect(readScopedSessionTranscript).not.toHaveBeenCalled()
  },
)

it("never authorizes shortcut or bookmark actions with the legacy branch capability", async () => {
  const { full, bookmark } = bookTrans()
  const legacy = {
    ...full,
    session: { ...full.session, source: "omp" },
    malformedRecords: 1,
    sourceIdentityVerified: false,
    legacySavedBranchReadable: true,
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(legacy)
  await act(async () => state.loadTranscriptBookmark(legacy.session, bookmark))
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toBeTruthy()
  expect(state.transcriptSavedBranchAllowed).toBe(false)
  expect(state.transcriptBookmarkEntryId).toBeNull()
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(legacy)
  await act(async () => state.loadProjectShortcut(legacy.session))
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toBeTruthy()
  expect(state.transcriptSavedBranchAllowed).toBe(false)
  expect(readScopedSessionTranscript).not.toHaveBeenCalled()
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

it("keeps the shortcut bound to the same complete history when refreshed", async () => {
  const clean = {
    ...transcript("/work.jsonl"),
    sourceIdentityVerified: true,
    entries: [
      {
        id: "message-a",
        role: "user",
        category: "dialogue" as const,
        text: "Original history",
        dialogueText: "Original history",
        timestamp: "2026-01-01",
      },
    ],
  }
  const different = {
    ...clean,
    session: { ...clean.session, id: "another-session" },
    entries: [{ ...clean.entries[0], text: "Replaced history" }],
  }
  vi.mocked(readSessionTranscript).mockResolvedValueOnce(clean).mockResolvedValueOnce(different)
  await act(async () => state.loadProjectShortcut(clean.session))
  expect(container.textContent).toContain("Original history")
  expect(state.transcriptSavedBranchAllowed).toBe(false)
  await act(async () => state.refreshTranscript())
  expect(state.transcriptError).toContain("same complete history")
  expect(container.textContent).not.toMatch(/Original history|Replaced history/)

  vi.mocked(readSessionTranscript).mockResolvedValueOnce(different)
  await act(async () => state.loadTranscript(different.session))
  expect(container.textContent).toContain("Replaced history")
  expect(state.transcriptFromShortcut).toBe(false)
})

it.each([
  { sourceIdentityVerified: false },
  { sourceIdentityVerified: undefined },
  { truncated: true },
  { malformedRecords: 1 },
  { incompleteLastRecord: true },
])("rejects an unverified or incomplete shortcut snapshot: %o", async (patch) => {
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

it("uses a restricted verified shortcut for next steps, including refresh, without accepting partial or other-project snapshots", async () => {
  const clean = { ...transcript("/next.jsonl"), sourceIdentityVerified: true }
  clean.session.source = "omp"
  vi.mocked(readSessionTranscript)
    .mockResolvedValueOnce(clean)
    .mockResolvedValueOnce({ ...clean, truncated: true })
    .mockResolvedValueOnce({ ...clean, session: { ...clean.session, projectKey: "other" } })
  await act(async () => state.loadProjectShortcut(clean.session, true))
  expect(state.transcript).toBe(clean)
  expect(state.transcriptFromShortcut).toBe(true)
  expect(state.otherProjectRead).toBe(true)
  expect(state.transcriptSavedBranchAllowed).toBe(false)
  const expected = {
    id: clean.session.id,
    cwd: clean.session.cwd,
    createdAt: clean.session.createdAt,
  }
  expect(readSessionTranscript).toHaveBeenLastCalledWith(clean.session.filePath, expected)
  await act(async () => state.refreshTranscript())
  expect(readSessionTranscript).toHaveBeenLastCalledWith(clean.session.filePath, expected)
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toContain("next step is retained")
  await act(async () => state.loadProjectShortcut(clean.session, true))
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).not.toBeNull()
})

it("does not accept a header-only restricted next-step history when saved metadata was stale", async () => {
  const clean = { ...transcript("/next.jsonl"), sourceIdentityVerified: true }
  clean.session.source = "omp"
  vi.mocked(readSessionTranscript).mockResolvedValueOnce({
    ...clean,
    session: { ...clean.session, hasMessages: false },
  })
  await act(async () => state.loadProjectShortcut(clean.session, true))
  expect(state.transcript).toBeNull()
  expect(state.transcriptError).toContain("next step is retained")
})
