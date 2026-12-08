import { expect, it } from "vitest"
import {
  matchingProjectSession,
  readProjectSessionShortcut,
  writeProjectSessionShortcut,
} from "./projectSessionShortcutStore"
import type { SessionSummary } from "./types"

const first: SessionSummary = {
  id: "shared-id",
  title: "Work in progress",
  pinnedTitle: null,
  cwd: "/synthetic/a",
  projectKey: "a",
  filePath: "/synthetic/sessions/a.jsonl",
  parentSessionPath: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: 23,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}

function fixture() {
  const values = new Map<string, string>()
  return {
    values,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  }
}

it("keeps a single explicit shortcut per exact project, including path spelling", () => {
  const { storage, values } = fixture()
  const a = readProjectSessionShortcut(storage, first.cwd)
  const b = readProjectSessionShortcut(storage, first.cwd + " ")
  expect(writeProjectSessionShortcut(storage, first.cwd, b, first)).toBe("unavailable")
  expect(values.size).toBe(0)
  expect(writeProjectSessionShortcut(storage, first.cwd, a, first)).toBe("saved")
  expect(readProjectSessionShortcut(storage, first.cwd + " ").kind).toBe("empty")
  const saved = readProjectSessionShortcut(storage, first.cwd)
  expect(saved).toMatchObject({
    kind: "stored",
    identity: { filePath: first.filePath, id: first.id },
  })
  expect([...values.values()][0]).not.toMatch(/Work in progress|updatedAt|model/)
  expect(writeProjectSessionShortcut(storage, first.cwd, saved, null)).toBe("saved")
  expect(readProjectSessionShortcut(storage, first.cwd).kind).toBe("empty")
})

it("matches only one known exact history, but permits title and time-of-update changes", () => {
  const moved = { ...first, filePath: "/somewhere/other.jsonl" }
  const replacement = { ...first, createdAt: "2026-10-01" }
  const changedTitle = { ...first, title: "New title", updatedAt: first.updatedAt + 1 }
  expect(matchingProjectSession([moved, changedTitle], first)).toBe(changedTitle)
  expect(matchingProjectSession([moved], first)).toBeNull()
  expect(matchingProjectSession([replacement], first)).toBeNull()
  expect(matchingProjectSession([first, { ...first }], first)).toBeNull()
  expect(matchingProjectSession([{ ...first, hasMessages: false }], first)).toBeNull()
  expect(matchingProjectSession([{ ...first, cwd: "/synthetic/b" }], first)).toBeNull()
})

it("refuses a stale write, malformed storage and clearing after someone changes the entry", () => {
  const { storage, values } = fixture()
  const empty = readProjectSessionShortcut(storage, first.cwd)
  expect(writeProjectSessionShortcut(storage, first.cwd, empty, first)).toBe("saved")
  expect(writeProjectSessionShortcut(storage, first.cwd, empty, null)).toBe("changed")
  const short = readProjectSessionShortcut(storage, first.cwd)
  const key = [...values.keys()][0]
  values.set(key, "{bad json")
  expect(writeProjectSessionShortcut(storage, first.cwd, short, null)).toBe("changed")
  const malformed = readProjectSessionShortcut(storage, first.cwd)
  expect(malformed.kind).toBe("invalid")
  expect(writeProjectSessionShortcut(storage, first.cwd, malformed, first)).toBe("unavailable")
  expect(values.get(key)).toBe("{bad json")
  values.set(key, "a newer write")
  expect(writeProjectSessionShortcut(storage, first.cwd, malformed, null)).toBe("changed")
  expect(values.get(key)).toBe("a newer write")
  const current = readProjectSessionShortcut(storage, first.cwd)
  expect(writeProjectSessionShortcut(storage, first.cwd + " ", current, null)).toBe("unavailable")
  expect(writeProjectSessionShortcut(storage, first.cwd, current, null)).toBe("saved")
  expect(readProjectSessionShortcut(storage, first.cwd).kind).toBe("empty")
})

it("treats a blocked or oversized write as unavailable without mutating state", () => {
  const { storage, values } = fixture()
  const empty = readProjectSessionShortcut(storage, first.cwd)
  expect(
    writeProjectSessionShortcut(storage, first.cwd, empty, {
      ...first,
      filePath: "a".repeat(34_000),
    }),
  ).toBe("unavailable")
  const denied = {
    ...storage,
    setItem: () => {
      throw new Error("blocked")
    },
  }
  expect(writeProjectSessionShortcut(denied, first.cwd, empty, first)).toBe("unavailable")
  expect(values.size).toBe(0)
})

it("does not save or resolve Desktop imports that can reuse an identical identity", () => {
  const { storage, values } = fixture()
  for (const imported of [
    { ...first, id: "imported-codex-abc-copy-1", filePath: "/synthetic/moved.jsonl" },
    { ...first, filePath: "D:\\Synthetic\\imported-omp-abc-copy-1.jsonl" },
  ]) {
    expect(matchingProjectSession([imported], imported)).toBeNull()
    const before = readProjectSessionShortcut(storage, first.cwd)
    expect(writeProjectSessionShortcut(storage, first.cwd, before, imported)).toBe("unavailable")
  }
  expect(values.size).toBe(0)
})
