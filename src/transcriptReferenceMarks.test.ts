import { describe, expect, it, vi } from "vitest"
import {
  makeReferenceMark,
  readReferenceMarks,
  referenceEntries,
  referenceMarkDeviceLimit,
  referenceMarkKey,
  referenceMarksKey,
  referenceMarkSessionLimit,
  referenceTarget,
  setReferenceMark,
  type ReferenceMark,
} from "./transcriptReferenceMarks"
import { readTranscriptBookmarks, writeTranscriptBookmark } from "./transcriptBookmarks"
import type { SessionSummary, SessionTranscript, TranscriptEntry } from "./types"

const legacyKey = "omp-desktop:transcript-bookmarks-v1"
const session: SessionSummary = {
  id: "session",
  title: "Repeated title",
  pinnedTitle: null,
  cwd: "/tmp/fixture",
  projectKey: "fixture",
  filePath: "/tmp/history.jsonl",
  parentSessionPath: null,
  createdAt: "2026-12-24T00:00:00Z",
  updatedAt: 1,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}
const mark = (id: string, value = session) => makeReferenceMark(value, id)!
function fixture(initial: [string, string][] = []) {
  const values = new Map(initial)
  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void values.set(key, value)),
  }
}

describe("separate local reference marks", () => {
  it("preserves exact legacy bytes on reads and reference writes, and old writers never touch pins", () => {
    const old = JSON.stringify(
      [{ ...mark("reading"), unknown: "keep raw bytes on new pin" }],
      null,
      2,
    )
    const storage = fixture([[legacyKey, old]])
    expect(readReferenceMarks(storage)).toEqual({ ok: true, marks: [] })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(setReferenceMark(mark("a"), true, storage)).toEqual({ ok: true, marks: [mark("a")] })
    expect(setReferenceMark(mark("b"), true, storage)).toEqual({
      ok: true,
      marks: [mark("a"), mark("b")],
    })
    expect(storage.values.get(legacyKey)).toBe(old)
    const refs = storage.values.get(referenceMarksKey)
    expect(refs).toBe(JSON.stringify([mark("a"), mark("b")]))
    expect(readTranscriptBookmarks(storage)).toEqual([mark("reading")])
    // Use the actual unchanged v1 code as the downgrade writer, even creating an overlap.
    expect(writeTranscriptBookmark(session, "b", storage)).toEqual([mark("b")])
    expect(storage.values.get(referenceMarksKey)).toBe(refs)
    expect(setReferenceMark(mark("b"), false, storage)).toEqual({ ok: true, marks: [mark("a")] })
    expect(readTranscriptBookmarks(storage)).toEqual([mark("b")])
  })

  it("uses the complete literal tuple; duplicate add/remove is an idempotent no-write", () => {
    const other = { ...session, filePath: "/tmp/History.jsonl" }
    const changed = { ...session, createdAt: "replacement", cwd: "/tmp/new", id: "replacement" }
    const unicode = { ...session, filePath: "/tmp/é.jsonl" }
    const distinct = { ...session, filePath: "/tmp/e\u0301.jsonl" }
    const all = [
      mark("same"),
      mark("same", other),
      mark("same", changed),
      mark("same", unicode),
      mark("same", distinct),
    ]
    const storage = fixture()
    for (const item of all) expect(setReferenceMark(item, true, storage).ok).toBe(true)
    expect(new Set(all.map(referenceMarkKey)).size).toBe(5)
    expect(readReferenceMarks(storage)).toEqual({ ok: true, marks: all })
    storage.setItem.mockClear()
    expect(setReferenceMark(all[0], true, storage).ok).toBe(true)
    expect(setReferenceMark(mark("absent"), false, storage).ok).toBe(true)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(setReferenceMark(all[2], false, storage)).toEqual({
      ok: true,
      marks: all.filter((_, n) => n !== 2),
    })
  })

  it("refuses ninth pin and 129th device pin without eviction; explicit exact removal makes room", () => {
    const eight = Array.from({ length: referenceMarkSessionLimit }, (_, n) => mark(`r-${n}`))
    const storage = fixture([[referenceMarksKey, JSON.stringify(eight)]])
    expect(setReferenceMark(mark("overflow"), true, storage)).toEqual({
      ok: false,
      reason: "sessionLimit",
    })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(setReferenceMark(eight[1], false, storage).ok).toBe(true)
    expect(setReferenceMark(mark("overflow"), true, storage).ok).toBe(true)
    const all = Array.from({ length: referenceMarkDeviceLimit }, (_, n) =>
      mark("r", { ...session, filePath: `/tmp/orphan-${n}.jsonl` }),
    )
    storage.values.set(referenceMarksKey, JSON.stringify(all))
    storage.setItem.mockClear()
    expect(setReferenceMark(mark("fresh"), true, storage)).toEqual({
      ok: false,
      reason: "deviceLimit",
    })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(setReferenceMark(all[10], false, storage).ok).toBe(true)
    expect(setReferenceMark(mark("fresh"), true, storage).ok).toBe(true)
    expect(readReferenceMarks(storage)).toEqual({
      ok: true,
      marks: [...all.filter((_, n) => n !== 10), mark("fresh")],
    })
  })

  it("bounds serialized size even below record count and does not evict", () => {
    const storage = fixture()
    let last: ReferenceMark[] = []
    let refused = false
    for (let n = 0; n < referenceMarkDeviceLimit; n++) {
      const item = mark("r", {
        ...session,
        filePath: `/${n}/${"\u0001".repeat(4090)}`,
        cwd: `/${"\u0002".repeat(4090)}`,
      })
      const before = storage.values.get(referenceMarksKey)
      const next = setReferenceMark(item, true, storage)
      if (!next.ok) {
        expect(next.reason).toBe("deviceLimit")
        expect(storage.values.get(referenceMarksKey)).toBe(before)
        refused = true
        break
      }
      last = next.marks
    }
    expect(refused).toBe(true)
    expect(last.length).toBeLessThan(referenceMarkDeviceLimit)
    expect(readReferenceMarks(storage)).toEqual({ ok: true, marks: last })
  })

  it.each([
    "{",
    "null",
    "",
    JSON.stringify([mark("a"), mark("a")]),
    JSON.stringify([{ ...mark("a"), privateText: "unexpected" }]),
    JSON.stringify([{ ...mark("a"), entryId: "a/b" }]),
    JSON.stringify(Array.from({ length: 9 }, (_, i) => mark(`r-${i}`))),
    JSON.stringify(
      Array.from({ length: 129 }, (_, i) => mark("r", { ...session, filePath: `/${i}` })),
    ),
    " ".repeat(1_500_001),
  ])("fails closed on malformed or unsupported storage without changing any bytes", (raw) => {
    const storage = fixture([
      [referenceMarksKey, raw],
      [legacyKey, "legacy raw"],
    ])
    expect(readReferenceMarks(storage)).toEqual({ ok: false, reason: "invalid" })
    expect(setReferenceMark(mark("new"), true, storage)).toEqual({ ok: false, reason: "invalid" })
    expect(setReferenceMark(mark("a"), false, storage)).toEqual({ ok: false, reason: "invalid" })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.values.get(referenceMarksKey)).toBe(raw)
    expect(storage.values.get(legacyKey)).toBe("legacy raw")
  })

  it("reports storage failure and never overwrites other data", () => {
    const raw = JSON.stringify([mark("a")])
    const storage = fixture([[referenceMarksKey, raw]])
    storage.setItem.mockImplementation(() => {
      throw Error("quota")
    })
    expect(setReferenceMark(mark("b"), true, storage)).toEqual({ ok: false, reason: "storage" })
    expect(storage.values.get(referenceMarksKey)).toBe(raw)
    storage.getItem.mockImplementation(() => {
      throw Error("unavailable")
    })
    expect(readReferenceMarks(storage)).toEqual({ ok: false, reason: "storage" })
    expect(setReferenceMark(mark("a"), false, storage)).toEqual({ ok: false, reason: "storage" })
    expect(storage.setItem).toHaveBeenCalledTimes(1)
  })
})

const entry: TranscriptEntry = {
  id: "a",
  timestamp: "2026-12-24T00:00:00Z",
  role: "user",
  category: "dialogue",
  text: "private loaded text",
  dialogueText: "private loaded text",
  bookmarkable: true,
}
const transcript: SessionTranscript = {
  session,
  entries: [entry],
  sourceIdentityVerified: true,
  updatedAt: 1,
  truncated: false,
  incompleteLastRecord: false,
  malformedRecords: 0,
}

it("allows only exact uniquely verified loaded dialogue targets and rejects replacements", () => {
  const entries = referenceEntries(transcript, session)
  expect(referenceTarget(mark("a"), session, entries)).toBe(entry)
  expect(
    referenceTarget(mark("a", { ...session, id: "replacement" }), session, entries),
  ).toBeUndefined()
  for (const invalid of [
    { ...transcript, sourceIdentityVerified: false },
    { ...transcript, truncated: true },
    { ...transcript, incompleteLastRecord: true },
    { ...transcript, malformedRecords: 1 },
    { ...transcript, session: { ...session, projectKey: "different" } },
    { ...transcript, session: { ...session, cwd: "/tmp/else" } },
    { ...transcript, session: { ...session, createdAt: "different" } },
    { ...transcript, entries: [entry, { ...entry, category: "service" as const }] },
    { ...transcript, entries: [{ ...entry, bookmarkable: false }] },
    { ...transcript, entries: [{ ...entry, dialogueText: null }] },
    { ...transcript, entries: [{ ...entry, id: "unverified/invalid" }] },
  ])
    expect(referenceEntries(invalid, session).size).toBe(0)
})
