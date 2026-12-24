import { expect, test } from "vitest"
import {
  matchesOtherProjectHistory,
  listOtherProjectHistory,
  OTHER_PROJECT_HISTORY_QUERY_LIMIT,
} from "./otherProjectHistoryModel"
import type { SessionSummary, WorkspaceSummary } from "./types"

function saved(project: string, filePath: string, updatedAt = 0): SessionSummary {
  return {
    id: "shared-import-id",
    title: "Same title",
    pinnedTitle: null,
    cwd: `/projects/${project}`,
    projectKey: project,
    filePath,
    parentSessionPath: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }
}

function workspace(key: string): WorkspaceSummary {
  return {
    key,
    path: `/projects/${key}`,
    name: "Same name",
    sessionCount: 1,
    lastActive: 0,
    pinned: false,
  }
}

test("uses recent saved sessions from visible other projects, not empty or ambiguous files", () => {
  const left = saved("left", "/store/left.jsonl", 40)
  const right = saved("right", "/store/right.jsonl", 30)
  const ambiguous = saved("right", "/store/ambiguous.jsonl")
  const rows = listOtherProjectHistory(
    [
      saved("hidden", "/store/hidden.jsonl", 60),
      saved("current", "/store/current.jsonl", 50),
      left,
      right,
      { ...saved("left", "/store/empty.jsonl"), hasMessages: false },
      { ...saved("left", "/store/key-collision.jsonl"), cwd: "/projects/elsewhere" },
      ambiguous,
      { ...ambiguous, projectKey: "hidden" },
    ],
    [workspace("right"), workspace("left"), workspace("current")],
    "current",
    "",
    "en",
    "linux",
  ).rows
  expect(rows.map(({ session, workspace }) => [session.filePath, workspace.path])).toEqual([
    ["/store/left.jsonl", "/projects/left"],
    ["/store/right.jsonl", "/projects/right"],
  ])
})

test("keeps the snapshot order and caps the displayed list", () => {
  const sessions = Array.from({ length: 10 }, (_, index) =>
    saved("other", `${index}.jsonl`, 10 - index),
  )
  expect(
    listOtherProjectHistory(sessions, [workspace("other")], "current", "", "en", "linux").rows.map(
      ({ session }) => session,
    ),
  ).toEqual(sessions.slice(0, 8))
})

test("allows appended messages or a renamed title, but rejects substituted history", () => {
  const original = saved("left", "/store/left.jsonl")
  expect(
    matchesOtherProjectHistory(original, { ...original, updatedAt: 100, title: "New title" }),
  ).toBe(true)
  for (const patch of [
    { filePath: "/store/other.jsonl" },
    { id: "other-id" },
    { projectKey: "right" },
    { cwd: "/projects/right" },
    { createdAt: "2026-12-01T10:05:00Z" },
  ]) {
    expect(matchesOtherProjectHistory(original, { ...original, ...patch })).toBe(false)
  }
  expect(
    matchesOtherProjectHistory({ ...original, createdAt: "" }, { ...original, createdAt: "" }),
  ).toBe(false)
})

test("filters the complete discovered metadata snapshot before applying the eight-row cap", () => {
  const title = "Café — СВОДКА"
  const firstEight = Array.from({ length: 8 }, (_, index) =>
    saved("other", `${index}.jsonl`, 10 - index),
  )
  const older = { ...saved("other", "older.jsonl"), title }
  const hidden = { ...saved("hidden", "hidden.jsonl"), title }
  const current = { ...saved("current", "current.jsonl"), title }
  const ambiguous = { ...saved("other", "ambiguous.jsonl"), title }
  const sessions = [
    hidden,
    current,
    ...firstEight,
    ambiguous,
    { ...ambiguous, projectKey: "hidden" },
    older,
  ]
  const workspaces = [workspace("current"), workspace("other")]
  expect(listOtherProjectHistory(sessions, workspaces, "current", "", "ru", "linux").more).toBe(
    true,
  )
  expect(
    listOtherProjectHistory(
      sessions,
      workspaces,
      "current",
      "  CAFE\u0301 — сводка ",
      "ru",
      "linux",
    ),
  ).toEqual({
    rows: [{ session: older, workspace: workspace("other") }],
    more: false,
  })
  expect(
    listOtherProjectHistory(sessions, workspaces, "current", "older.jsonl", "ru", "linux"),
  ).toEqual({
    rows: [{ session: older, workspace: workspace("other") }],
    more: false,
  })
  expect(
    listOtherProjectHistory(
      [...firstEight, older, { ...older, filePath: "ninth.jsonl", title: "Same title 9" }],
      workspaces,
      "current",
      "same TITLE",
      "ru",
      "linux",
    ).more,
  ).toBe(true)
})

test("prioritizes exact case-sensitive IDs before the cap, preserving separate explicit rows", () => {
  const title = "same exact-id"
  const first = { ...saved("other", "/store/first.jsonl"), id: "exact-id", title }
  const second = { ...saved("another", "/store/second.jsonl"), id: "exact-id", title }
  const newer = Array.from({ length: 20 }, (_, i) => ({
    ...saved("other", "/store/new-" + i + ".jsonl", 20 - i),
    id: "new-" + i,
    title,
  }))
  const otherCase = { ...saved("other", "/store/different.jsonl"), id: "EXACT-ID", title }
  const result = listOtherProjectHistory(
    [...newer, otherCase, first, second],
    [workspace("other"), workspace("another")],
    "current",
    "exact-id",
    "en",
    "linux",
  )
  expect(result.rows.map(({ session }) => session)).toEqual([first, second, ...newer.slice(0, 6)])
  expect(result.more).toBe(true)
  expect(
    listOtherProjectHistory(
      [...newer, first, second, otherCase],
      [workspace("other"), workspace("another")],
      "current",
      "EXACT-ID",
      "en",
      "linux",
    ).rows[0].session,
  ).toBe(otherCase)
  expect(
    listOtherProjectHistory(
      [first],
      [workspace("other")],
      "current",
      "x".repeat(OTHER_PROJECT_HISTORY_QUERY_LIMIT + 1),
      "en",
      "linux",
    ),
  ).toEqual({ rows: [], more: false })
})

test("absolute copied Windows file/folder paths match literal components, not Unicode, case or child prefixes", () => {
  const a = { ...workspace("a"), path: "C:/Work/App" }
  const b = { ...workspace("b"), path: "C:/Work/App/child" }
  const c = { ...workspace("c"), path: "C:/Work/APP" }
  const file = (w: WorkspaceSummary, name: string) => ({
    ...saved(w.key, "C:/Store/" + name + ".jsonl"),
    cwd: w.path,
    id: name,
  })
  const exact = file(a, "Café"),
    nfcNeighbor = file(a, "Cafe\u0301"),
    lower = file(c, "café"),
    child = file(b, "Child")
  const candidates = [child, lower, nfcNeighbor, exact]
  const lookup = (query: string) =>
    listOtherProjectHistory(candidates, [a, b, c], "current", query, "en", "windows").rows.map(
      ({ session }) => session,
    )
  expect(lookup('"c:\\Store\\Café.jsonl"')).toEqual([exact])
  expect(lookup("C:/Store/Cafe\u0301.jsonl")).toEqual([nfcNeighbor])
  expect(lookup("C:/Store/café.jsonl")).toEqual([lower])
  expect(lookup("C:/STORE/Café.jsonl")).toEqual([])
  expect(lookup("c:\\Work\\App\\")).toEqual([nfcNeighbor, exact])
  expect(lookup("C:/Work/APP")).toEqual([lower])
  expect(lookup("C:/Work/App/child")).toEqual([child])
  expect(lookup("C:/Work/Ap")).toEqual([])
  expect(lookup("C:/Store/Café")).toEqual([])
  // Two spellings of the same copied Windows path are not independent histories.
  const alias = { ...exact, filePath: "c:\\Store\\Café.jsonl" }
  expect(
    listOtherProjectHistory(
      [exact, alias, nfcNeighbor],
      [a, b, c],
      "current",
      "C:/Store/Café.jsonl",
      "en",
      "windows",
    ).rows,
  ).toEqual([])
  expect(
    listOtherProjectHistory(
      [exact, alias, nfcNeighbor],
      [a, b, c],
      "current",
      "C:/Store/Cafe\u0301.jsonl",
      "en",
      "windows",
    ).rows.map(({ session }) => session),
  ).toEqual([nfcNeighbor])
})

test("absolute POSIX path matching preserves literal backslashes, trailing spaces, case and canonical spelling", () => {
  const a = workspace("other")
  const candidates = [
    saved("other", "/store/literal\\part.jsonl"),
    saved("other", "/store/literal/part.jsonl"),
    saved("other", "/store/report.jsonl "),
    saved("other", "/store/report.jsonl"),
    saved("other", "/store/CAFÉ.jsonl"),
    saved("other", "/store/CAFE\u0301.jsonl"),
  ]
  const lookup = (query: string) =>
    listOtherProjectHistory(candidates, [a], "current", query, "ru", "linux").rows.map(
      ({ session }) => session,
    )
  for (const candidate of candidates) expect(lookup(candidate.filePath)).toEqual([candidate])
  expect(lookup('  "/store/report.jsonl "  ')).toEqual([candidates[2]])
  expect(lookup("/store/café.jsonl")).toEqual([])
  expect(lookup("/store/report.jsonl  ")).toEqual([])
  expect(lookup("/projects/other/")).toEqual(candidates)
  expect(lookup("/projects/othe")).toEqual([])
})

test("metadata discovery includes recorded model and project path without widening to hidden or ambiguous projects", () => {
  const a = { ...workspace("other"), name: "Café project" }
  const target = { ...saved("other", "/store/old.jsonl"), model: "provider/Recorded.Model" }
  const hidden = { ...saved("hidden", "/store/hidden.jsonl"), model: target.model }
  const current = { ...saved("current", "/store/current.jsonl"), model: target.model }
  const duplicate = { ...target, id: "different" }
  const look = (
    query: string,
    sessions = [target, hidden, current],
    projects = [a, workspace("current")],
  ) =>
    listOtherProjectHistory(sessions, projects, "current", query, "ru", "linux").rows.map(
      ({ session }) => session,
    )
  expect(look("provider/recorded.model")).toEqual([target])
  expect(look("CAFE\u0301 project")).toEqual([target])
  expect(look("projects/other")).toEqual([target])
  expect(look("/store/old.jsonl", [target, duplicate])).toEqual([])
  expect(look("/store/old.jsonl", [target], [a, { ...a, path: "/projects/replacement" }])).toEqual(
    [],
  )
})
