import { expect, test } from "vitest"
import {
  createOtherProjectHistorySearchContext,
  isOtherProjectHistoryFuzzyQuery,
  matchesOtherProjectHistory,
  OtherProjectHistorySearchContext,
  OtherProjectHistorySearchRunner,
  OTHER_PROJECT_HISTORY_CONTEXT_LIMITS,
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

type RetainedContextState = {
  scope: unknown
  eligible: unknown[]
  folds: Map<string, string>
  units: number
}

function retained(context: OtherProjectHistorySearchContext): RetainedContextState {
  // The actual cache and row-reference storage must be cleared, not just
  // hidden behind a retired React memo reference.
  return context as unknown as RetainedContextState
}

function expectReleased(context: OtherProjectHistorySearchContext) {
  const state = retained(context)
  expect(state.scope).toBeNull()
  expect(state.eligible).toHaveLength(0)
  expect(state.folds.size).toBe(0)
  expect(state.units).toBe(0)
}

test("active fuzzy cache preserves literal ranks, repeated IDs and eligibility across locales", () => {
  const a = { ...workspace("a"), path: "C:/Work/App", name: "Café project" }
  const b = { ...workspace("b"), path: "C:/Work/APP", name: "中国项目" }
  const target = {
    ...saved("a", "C:/Store/Café.jsonl"),
    cwd: a.path,
    title: "СВОДКА exact-id",
    id: "exact-id",
    model: "provider/model",
  }
  const neighbor = { ...target, filePath: "C:/Store/Cafe\u0301.jsonl" }
  const otherCase = {
    ...target,
    filePath: "C:/Store/café.jsonl",
    id: "EXACT-ID",
    cwd: b.path,
    projectKey: b.key,
  }
  const crossField = {
    ...target,
    id: "cross",
    filePath: "C:/Store/cross.jsonl",
    title: "prefix",
    model: "suffix",
  }
  const newer = Array.from({ length: 10 }, (_, i) => ({
    ...target,
    id: "new-" + i,
    filePath: "C:/Store/new-" + i + ".jsonl",
  }))
  const duplicate = { ...target, filePath: "C:/Store/ambiguous.jsonl" }
  const sessions = [
    ...newer,
    otherCase,
    neighbor,
    target,
    crossField,
    duplicate,
    { ...duplicate, filePath: "c:\\Store\\ambiguous.jsonl", projectKey: "hidden" },
    { ...target, projectKey: "hidden", filePath: "hidden.jsonl", title: "private" },
    { ...target, projectKey: "current", filePath: "current.jsonl", title: "private" },
    { ...target, filePath: "empty.jsonl", hasMessages: false },
    { ...target, filePath: "wrong-cwd.jsonl", cwd: b.path },
    { ...target, filePath: "undated.jsonl", createdAt: "" },
  ]
  const workspaces = [a, b, workspace("current")]
  for (const lang of ["en", "ru", "zh"] as const) {
    for (const platform of ["windows", "linux"]) {
      const context = createOtherProjectHistorySearchContext(
        sessions,
        workspaces,
        "current",
        lang,
        platform,
      )!
      for (const query of [
        "exact-id",
        "EXACT-ID",
        "сводка",
        "CAFE\u0301 project",
        "中国项目",
        "provider/model",
        "prefix suffix",
        "private",
        "store\\new",
        "ambiguous",
        "C:/Store/Café.jsonl",
        "C:/Store/Cafe\u0301.jsonl",
        "C:/Store/café.jsonl",
        "C:/Work/App",
        "C:/Work/APP",
        "",
        "missing",
        "x".repeat(4097),
      ]) {
        const original = listOtherProjectHistory(
          sessions,
          workspaces,
          "current",
          query,
          lang,
          platform,
        )
        const cached = listOtherProjectHistory(
          sessions,
          workspaces,
          "current",
          query,
          lang,
          platform,
          context,
        )
        expect(cached).toEqual(original)
        cached.rows.forEach((row, i) => {
          expect(row.session).toBe(original.rows[i].session)
          expect(row.workspace).toBe(original.rows[i].workspace)
        })
      }
      expectReleased(context)
    }
  }
})

test("rebuilds changed snapshots and context scope, and clears retained metadata on non-fuzzy routes", () => {
  const a = workspace("a")
  const old = saved("a", "/store/old.jsonl")
  const sessions = [old]
  const workspaces = [a]
  const context = new OtherProjectHistorySearchContext()
  const lookup = (
    query: string,
    rows = sessions,
    projects = workspaces,
    current = "current",
    lang: "en" | "ru" = "en",
    platform = "linux",
  ) => listOtherProjectHistory(rows, projects, current, query, lang, platform, context)
  expect(lookup("missing").rows).toEqual([])
  expect(retained(context).folds.size).toBeGreaterThan(0)
  expect([...retained(context).folds.keys()]).not.toContain("missing")
  expect(lookup("missing again").rows).toEqual([])
  const changed = { ...old, title: "Changed title", createdAt: "2026-12-02T10:00:00Z" }
  expect(lookup("changed", [changed]).rows[0].session).toBe(changed)
  expect(lookup("same", sessions, [a, { ...a }]).rows).toEqual([])
  expect(lookup("same", sessions, workspaces, "a").rows).toEqual([])
  expect(lookup("same", sessions, workspaces, "current", "ru", "windows").rows[0].session).toBe(old)
  for (const query of ["", "  ", "/store/old.jsonl", "x".repeat(4097)]) {
    lookup("missing")
    expect(retained(context).folds.size).toBeGreaterThan(0)
    lookup(query)
    expectReleased(context)
  }
  lookup("same")
  context.clear()
  context.clear()
  expectReleased(context)
  expect(lookup("same").rows[0].session).toBe(old)
  expect(retained(context).eligible).toHaveLength(1)
  expect(isOtherProjectHistoryFuzzyQuery("C:/Store/a.jsonl", "windows")).toBe(false)
  expect(isOtherProjectHistoryFuzzyQuery("café", "windows")).toBe(true)
})

test("cache limits fall back to complete uncached matching rather than truncating results", () => {
  const a = workspace("a")
  const workspaces = [a]
  const context = new OtherProjectHistorySearchContext()
  const large = Array.from({ length: 3500 }, (_, i) => ({
    ...saved("a", "/store/" + i + ".jsonl"),
    id: "id-" + i,
    title: "L".repeat(950) + i,
    model: "M".repeat(950) + i,
  }))
  const look = (rows: SessionSummary[], query: string, projects = workspaces) => {
    const expected = listOtherProjectHistory(rows, projects, "current", query, "ru", "linux")
    const actual = listOtherProjectHistory(rows, projects, "current", query, "ru", "linux", context)
    expect(actual).toEqual(expected)
    return actual
  }
  look(large, "not found")
  expect(retained(context).units).toBeGreaterThan(3_990_000)
  expect(retained(context).units).toBeLessThanOrEqual(OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.units)
  expect(look(large, "m".repeat(950) + "3499").rows[0].session).toBe(large.at(-1))
  const many = Array.from({ length: 17_000 }, (_, i) => ({
    ...saved("a", "/store/" + i + ".jsonl"),
    id: "id-" + i,
    title: "title-" + i,
    model: "model-" + i,
  }))
  look(many, "not found")
  expect(retained(context).folds.size).toBe(OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.entries)
  expect(look(many, "model-16999").rows[0].session).toBe(many.at(-1))
  const tooMany = Array.from(
    { length: OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.sessions + 1 },
    (_, i) => saved("a", "/store/" + i + ".jsonl"),
  )
  expect(look(tooMany, "same title").more).toBe(true)
  expectReleased(context)
  expect(
    createOtherProjectHistorySearchContext(tooMany, workspaces, "current", "ru", "linux"),
  ).toBeNull()
  const tooManyProjects = Array.from(
    { length: OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.workspaces + 1 },
    (_, i) => workspace("w" + i),
  )
  look(large, "same title", tooManyProjects)
  expectReleased(context)
})

test("source runner retains only committed results and allows an index only for committed active scope", () => {
  const a = workspace("a")
  const sessions = Array.from({ length: 12 }, (_, i) => saved("a", "/store/" + i + ".jsonl"))
  const workspaces = [a]
  const runner = new OtherProjectHistorySearchRunner(sessions, workspaces, "current", "en", "linux")
  const state = runner as unknown as {
    scope: unknown
    committedActive: boolean
    context: OtherProjectHistorySearchContext | null
    last: { query: string; result: ReturnType<typeof listOtherProjectHistory> } | null
  }
  const lookup = (
    query: string,
    active: boolean,
    rows = sessions,
    projects = workspaces,
    current = "current",
    lang: "en" | "ru" = "en",
    platform = "linux",
  ) => runner.lookup(rows, projects, current, query, lang, platform, active)
  const commit = (
    query: string,
    active: boolean,
    rows = sessions,
    projects = workspaces,
    current = "current",
    lang: "en" | "ru" = "en",
    platform = "linux",
  ) => {
    const result = lookup(query, active, rows, projects, current, lang, platform)
    runner.rememberCommitted(rows, projects, current, query, lang, platform, active, result)
    return result
  }

  const first = lookup("same", true)
  expect(first.rows).toHaveLength(8)
  expect(state.context).toBeNull()
  expect(state.last).toBeNull()
  runner.rememberCommitted(sessions, workspaces, "current", "same", "en", "linux", true, first)
  const indexed = commit("same title", true)
  const context = state.context!
  expect(retained(context).eligible).toHaveLength(12)
  expect(lookup("same title", false)).toBe(indexed)
  expect(commit("same title", false)).toBe(indexed)
  expectReleased(context)
  expect(state.context).toBeNull()
  expect(state.committedActive).toBe(false)

  // A speculative active render while closed cannot allocate an index or
  // displace the committed result, even if it reads a different query.
  expect(lookup("new missing", true).rows).toEqual([])
  expect(state.context).toBeNull()
  expect(state.last?.result).toBe(indexed)
  expect(lookup("same title", true)).toBe(indexed)
  expect(commit("same title", true)).toBe(indexed)
  expect(state.context).toBeNull()

  const second = commit("another miss", true)
  expect(second.rows).toEqual([])
  const previousContext = state.context!
  expect(lookup("same", false)).toEqual(first)
  const changed = [{ ...sessions[0], title: "Changed title" }]
  expect(lookup("changed", true, changed).rows[0].session).toBe(changed[0])
  expect(state.last?.result).toBe(second)
  expect(state.context).toBe(previousContext)
  expect(commit("changed", true, changed).rows[0].session).toBe(changed[0])
  expectReleased(previousContext)
  expect(state.context).toBeNull()
  expect(lookup("same title", true, changed).rows).toEqual([])
  expect(lookup("same", true, changed).rows[0].session).toBe(changed[0])
  expect(commit("same", true, sessions, workspaces, "a").rows).toEqual([])
  expect(commit("same", true, sessions, workspaces, "current", "ru", "windows")).toEqual(first)
  expect(commit("x".repeat(4097), false)).toEqual({ rows: [], more: false })
  expect(state.last).toBeNull()
  expect(state.context).toBeNull()
  expect(state.committedActive).toBe(false)
  expect(commit("same", true)).toEqual(first)
  expect(commit("same title", true).rows).toHaveLength(8)
  const finalContext = state.context!
  const finalResult = state.last!.result
  runner.clear()
  expectReleased(finalContext)
  expect(state.scope).toBeNull()
  expect(state.last).toBeNull()
  expect(state.context).toBeNull()
  expect(state.committedActive).toBe(false)
  // StrictMode effect replay may remember the already committed result again.
  runner.rememberCommitted(
    sessions,
    workspaces,
    "current",
    "same title",
    "en",
    "linux",
    true,
    finalResult,
  )
  expect(lookup("same title", true)).toBe(finalResult)
  expect(state.context).toBeNull()
})
