import { describe, expect, it, vi } from "vitest"
import {
  bindWorkTabStamps,
  clearSavedWorkTabs,
  collectSavedWorkTabs,
  readSavedWorkTabs,
  removeSavedWorkTab,
  savedWorkTabAction,
  saveWorkTabs,
  SAVED_WORK_TABS_LIMIT,
} from "./savedWorkTabs"
import type { SavedWorkTab, TerminalTab } from "./types"

const first: SavedWorkTab = {
  id: "shared-id",
  filePath: "/sessions/a/shared-id.jsonl",
  cwd: "/work/a",
  createdAt: "2026-11-30T10:00:00.000Z",
  fileStamp: "unix:2:3:4",
}
const other: SavedWorkTab = {
  ...first,
  filePath: "/sessions/b/shared-id.jsonl",
  cwd: "/work/b",
  fileStamp: "unix:2:3:5",
}

function memoryStorage(initial: string | null = null) {
  let raw = initial
  return {
    getItem: vi.fn(() => raw),
    setItem: vi.fn((_: string, value: string) => {
      raw = value
    }),
    removeItem: vi.fn(() => {
      raw = null
    }),
  }
}

function tab(saved: SavedWorkTab, overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "terminal",
    label: "title is not stored",
    pinnedTitle: null,
    cwd: saved.cwd,
    processId: 42,
    sessionId: saved.id,
    sessionPath: saved.filePath,
    savedSessionIdentity: {
      id: saved.id,
      filePath: saved.filePath,
      cwd: saved.cwd,
      createdAt: saved.createdAt,
    },
    status: "running",
    activity: "idle",
    exitCode: null,
    success: null,
    kind: "agent",
    switching: false,
    switchRecovery: null,
    primaryProviderPinned: false,
    primaryProviderPinPending: false,
    ...overrides,
  }
}

describe("saved work tab snapshot", () => {
  it("focuses just one stable matching terminal and never guesses from a reused path or ID", () => {
    const exact = tab(first, { id: "exact" })
    const unrelated = tab(other, { id: "unrelated" })
    expect(savedWorkTabAction(first, [unrelated])).toEqual({ kind: "resume" })
    expect(savedWorkTabAction(first, [unrelated, exact])).toEqual({
      kind: "focus",
      terminalId: "exact",
    })
    expect(savedWorkTabAction(first, [tab(first, { status: "exited" })])).toEqual({
      kind: "resume",
    })
    const differentHistory = tab({ ...first, createdAt: "different creation" })
    for (const tabs of [
      [differentHistory],
      [tab(first, { switching: true })],
      [tab(first, { kind: "utility" })],
      [exact, tab(first, { id: "ambiguous" })],
    ]) {
      expect(savedWorkTabAction(first, tabs)).toEqual({ kind: "blocked" })
    }
  })

  it("keeps visual order and does not merge the same ID in two projects", () => {
    expect(
      collectSavedWorkTabs([
        tab(other),
        tab(first, { kind: "utility" }),
        tab(first, { sessionPath: "/moved" }),
        tab(first, { switching: true }),
        tab(first, { status: "exited" }),
        tab(first, { savedSessionIdentity: undefined }),
        tab(first),
        tab(other),
      ]),
    ).toEqual(
      [other, first].map(({ id, filePath, cwd, createdAt }) => ({
        id,
        filePath,
        cwd,
        createdAt,
        terminalId: "terminal",
      })),
    )
  })

  it("requires the complete native stamp response and strips terminal ids", () => {
    const requests = collectSavedWorkTabs([tab(other), tab(first)])
    expect(bindWorkTabStamps(requests, [other.fileStamp, first.fileStamp])).toEqual([other, first])
    expect(bindWorkTabStamps(requests, [first.fileStamp])).toBeNull()
    expect(bindWorkTabStamps(requests, [other.fileStamp, null])).toBeNull()
  })

  it("round-trips only exact history identities across independent reads", () => {
    const storage = memoryStorage()
    expect(readSavedWorkTabs(storage)).toEqual({ status: "ready", tabs: [] })
    const withExtra = { ...first, draft: "not saved" }
    expect(saveWorkTabs([other, withExtra], storage)).toBe("saved")
    expect(storage.setItem).toHaveBeenCalledOnce()
    expect(storage.setItem.mock.calls[0]?.[1]).not.toContain("draft")
    expect(readSavedWorkTabs(storage)).toEqual({ status: "ready", tabs: [other, first] })
    expect(clearSavedWorkTabs(storage)).toBe("cleared")
    expect(readSavedWorkTabs(storage)).toEqual({ status: "ready", tabs: [] })
  })

  it("never partially writes, clears or replaces an invalid record", () => {
    const storage = memoryStorage()
    expect(saveWorkTabs([first], storage)).toBe("saved")
    expect(saveWorkTabs([first, first], storage)).toBe("invalid")
    expect(
      saveWorkTabs(
        Array.from({ length: SAVED_WORK_TABS_LIMIT + 1 }, (_, index) => ({
          ...first,
          filePath: `/session/${index}.jsonl`,
        })),
        storage,
      ),
    ).toBe("invalid")
    expect(saveWorkTabs([], storage)).toBe("invalid")
    expect(readSavedWorkTabs(storage)).toEqual({ status: "ready", tabs: [first] })
    expect(storage.setItem).toHaveBeenCalledOnce()

    for (const raw of ['[{"id":', "[null]", '{"version":2}', "[]", "x".repeat(128_001)]) {
      const corrupted = memoryStorage(raw)
      expect(readSavedWorkTabs(corrupted)).toEqual({ status: "invalid", tabs: [] })
      expect(saveWorkTabs([other], corrupted)).toBe("invalid")
      expect(corrupted.setItem).not.toHaveBeenCalled()
      expect(corrupted.removeItem).not.toHaveBeenCalled()
    }
  })

  it("does not claim persistence when storage refuses or discards writes", () => {
    expect(readSavedWorkTabs(null)).toEqual({ status: "unavailable", tabs: [] })
    const full = memoryStorage()
    full.setItem.mockImplementation(() => {
      throw new Error("quota")
    })
    expect(saveWorkTabs([first], full)).toBe("unavailable")
    const sink = memoryStorage()
    sink.setItem.mockImplementation(() => {})
    expect(saveWorkTabs([first], sink)).toBe("unavailable")
  })
})

describe("remove one saved work tab", () => {
  it("keeps the rest of the latest list in the same order", () => {
    const third = { ...other, filePath: "/sessions/b/another.jsonl" }
    const storage = memoryStorage(JSON.stringify([other, first, third]))
    expect(removeSavedWorkTab(first, storage)).toBe("removed")
    expect(readSavedWorkTabs(storage)).toEqual({ status: "ready", tabs: [other, third] })
    expect(storage.removeItem).not.toHaveBeenCalled()
  })

  it("does not remove a replacement at the same path or write a damaged list", () => {
    const replacement = { ...first, fileStamp: "unix:2:7:8" }
    const storage = memoryStorage(JSON.stringify([replacement, other]))
    expect(removeSavedWorkTab(first, storage)).toBe("stale")
    expect(storage.setItem).not.toHaveBeenCalled()
    const damaged = memoryStorage("{")
    expect(removeSavedWorkTab(first, damaged)).toBe("invalid")
    expect(damaged.setItem).not.toHaveBeenCalled()
    expect(damaged.removeItem).not.toHaveBeenCalled()
  })

  it("clears the storage key after removing its only remaining row", () => {
    const storage = memoryStorage(JSON.stringify([first]))
    expect(removeSavedWorkTab(first, storage)).toBe("removed")
    expect(storage.removeItem).toHaveBeenCalledOnce()
    expect(readSavedWorkTabs(storage)).toEqual({ status: "ready", tabs: [] })
  })
})
