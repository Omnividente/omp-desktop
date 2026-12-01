import { expect, test } from "vitest"
import { matchesOtherProjectHistory, recentOtherProjectHistory } from "./otherProjectHistoryModel"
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
  const rows = recentOtherProjectHistory(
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
  )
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
    recentOtherProjectHistory(sessions, [workspace("other")], "current").map(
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
