import { expect, test, vi } from "vitest"
import {
  projectFileJournalBatch,
  projectFileJournalQuery,
  PROJECT_FILE_JOURNAL_SESSIONS,
  searchProjectFileJournals,
  selectProjectFileJournals,
} from "./projectFileJournalSearchModel"
import type { RecordedFileChanges } from "./api"
import type { SessionSummary } from "./types"

const timestamp = "2026-12-03T10:00:00.000Z"
let next = 0
const row = (label: string, patch: Partial<SessionSummary> = {}): SessionSummary => {
  const id = "345678ab-ff02-7000-aabb-" + String(++next).padStart(12, "0")
  return {
    id,
    title: "Test " + label,
    pinnedTitle: null,
    cwd: "/projects/p",
    projectKey: "p",
    filePath: "/sessions/" + timestamp.replaceAll(/[:.]/g, "-") + "_" + id + ".jsonl",
    parentSessionPath: null,
    createdAt: timestamp,
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
    ...patch,
  }
}

function snapshot(paths: string[], partial = false): RecordedFileChanges {
  return {
    files: paths.map((path) => ({ path, changes: 2, lastChangeAt: 10 })),
    omittedPaths: partial ? 1 : 0,
    skippedRecords: 0,
    revision: "a".repeat(64),
  }
}

test("only includes current project native unique histories in newest-first order, in batches of eight", () => {
  const candidates = Array.from({ length: 10 }, (_, i) => row(String(i)))
  const duplicate = row("duplicate")
  const selected = selectProjectFileJournals(
    [
      row("other", { projectKey: "other" }),
      row("same key, wrong path", { cwd: "/projects/other" }),
      row("codex", { source: "codex" }),
      row("imported", { filePath: "/sessions/synthetic-copy.jsonl" }),
      row("no id evidence", { createdAt: "" }),
      duplicate,
      { ...duplicate, projectKey: "other", cwd: "/projects/other" },
      ...candidates,
    ],
    "p",
    "/projects/p",
    "linux",
  )
  expect(selected).toEqual(candidates)
  expect(projectFileJournalBatch(selected)).toEqual({
    candidates: candidates.slice(0, PROJECT_FILE_JOURNAL_SESSIONS),
    limited: true,
  })
  expect(projectFileJournalBatch(selected, PROJECT_FILE_JOURNAL_SESSIONS)).toEqual({
    candidates: candidates.slice(PROJECT_FILE_JOURNAL_SESSIONS),
    limited: false,
  })
})

test("validates a relative exact query without filesystem interpretation", () => {
  expect(projectFileJournalQuery(" src/item.ts ", "linux")).toBe(" src/item.ts ")
  expect(projectFileJournalQuery("src\\item.ts", "windows")).toBe("src/item.ts")
  expect(projectFileJournalQuery("literal\\name", "linux")).toBe("literal\\name")
  for (const q of [
    "../item.ts",
    "src/./item.ts",
    "/item.ts",
    "src//item.ts",
    "item.ts/",
    "\u202efile",
  ]) {
    expect(projectFileJournalQuery(q, "linux")).toBeNull()
  }
  expect(projectFileJournalQuery("C:\\item.ts", "windows")).toBeNull()
})

test("accepts only exact filenames or project-relative paths; states unavailable and partial counts", async () => {
  const a = row("a"),
    b = row("b"),
    c = row("c")
  const selection = projectFileJournalBatch(
    selectProjectFileJournals([a, b, c], "p", "/projects/p", "linux"),
  )
  const read = vi.fn(async (session: SessionSummary) => {
    if (session === b) return null
    if (session === c) throw new Error("Unusable")
    return snapshot(
      [
        "/projects/p/src/item.ts",
        "/projects/p/docs/item.ts",
        "/projects/p/not-item.ts",
        "/projects/p-other/item.ts",
        "/projects/p/../item.ts",
        "/projects/p/src/Item.ts",
        "/projects/p/src/deep/src/item.ts",
      ],
      true,
    )
  })
  const relative = await searchProjectFileJournals(
    selection,
    "src/item.ts",
    "linux",
    () => true,
    read,
  )
  expect(relative).toEqual({
    checked: 3,
    limited: false,
    unavailable: 2,
    partial: 1,
    omittedMatches: 0,
    matches: [
      {
        revision: "a".repeat(64),
        session: a,
        file: { path: "/projects/p/src/item.ts", changes: 2, lastChangeAt: 10 },
        relativePath: "src/item.ts",
      },
    ],
  })
  const basename = await searchProjectFileJournals(selection, "item.ts", "linux", () => true, read)
  expect(
    (basename && basename !== "busy" ? basename.matches : []).map((x) => x.relativePath),
  ).toEqual(["src/item.ts", "docs/item.ts", "src/deep/src/item.ts"])
})

test("Windows slash differences are accepted but spelling, other folders and absolute query are not", async () => {
  const sel = projectFileJournalBatch(
    selectProjectFileJournals(
      [row("win", { cwd: "D:\\projects\\p" })],
      "p",
      "D:\\projects\\p",
      "windows",
    ),
  )
  const read = vi.fn(async () =>
    snapshot([
      "D:/projects/p/src/item.ts",
      "d:/projects/p/src/item.ts",
      "D:/projects/pp/src/item.ts",
      "D:/projects/p/src/item.ts:stream",
    ]),
  )
  const result = await searchProjectFileJournals(sel, "src/item.ts", "windows", () => true, read)
  expect(result && result !== "busy" && result.matches).toHaveLength(1)
  await expect(
    searchProjectFileJournals(sel, "D:/projects/p/src/item.ts", "windows", () => true, read),
  ).resolves.toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

test("does not queue after context invalidation or overlap a native read across views", async () => {
  const sel = projectFileJournalBatch(
    selectProjectFileJournals([row("a"), row("b")], "p", "/projects/p", "linux"),
  )
  let current = true
  let release!: () => void
  const read = vi.fn(
    () =>
      new Promise<null>((done) => {
        release = () => done(null)
      }),
  )
  const first = searchProjectFileJournals(sel, "x", "linux", () => current, read)
  current = false
  await expect(searchProjectFileJournals(sel, "y", "linux", () => true, read)).resolves.toBe("busy")
  release()
  await expect(first).resolves.toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  await expect(
    searchProjectFileJournals(
      sel,
      "y",
      "linux",
      () => true,
      async () => null,
    ),
  ).resolves.toMatchObject({ checked: 2 })
})
