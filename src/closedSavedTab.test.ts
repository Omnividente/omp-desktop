import { describe, expect, it } from "vitest"
import {
  closedSavedTab,
  recordClosedTab,
  resolveClosedSavedTab,
  resolveClosedSavedTabs,
  savedSessionIdentity,
} from "./closedSavedTab"
import type { SessionSummary, TerminalTab } from "./types"

const saved: SessionSummary = {
  id: "same-generated-id",
  title: "Review",
  pinnedTitle: null,
  cwd: "/project A",
  projectKey: "/project A",
  filePath: "/sessions/project A/original.jsonl",
  parentSessionPath: null,
  createdAt: "2026-11-29T20:00:00.000Z",
  updatedAt: 1,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}
const copied = { ...saved, cwd: "/project B", filePath: "/sessions/project B/copy.jsonl" }
const tab: TerminalTab = {
  id: "terminal",
  label: "Review",
  cwd: saved.cwd,
  processId: 1,
  pinnedTitle: null,
  sessionId: saved.id,
  sessionPath: saved.filePath,
  savedSessionIdentity: savedSessionIdentity(saved),
  status: "exited",
  activity: "idle",
  exitCode: 0,
  success: true,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}

describe("last closed saved tab identity", () => {
  it("uses the exact saved file, not a same-ID copy, and retains no dialogue or tab state", () => {
    expect(closedSavedTab(tab)).toEqual({
      id: saved.id,
      filePath: saved.filePath,
      cwd: saved.cwd,
      createdAt: saved.createdAt,
    })
    expect(closedSavedTab({ ...tab, sessionPath: copied.filePath })).toBeNull()
  })

  it("does not treat an unsaved terminal or a utility as a saved conversation", () => {
    expect(closedSavedTab({ ...tab, sessionId: null, sessionPath: null })).toBeNull()
    expect(closedSavedTab({ ...tab, kind: "utility" })).toBeNull()
    expect(savedSessionIdentity({ ...saved, createdAt: "" })).toBeUndefined()
  })

  it("picks up a rename or append without substituting a copied, replaced or moved file", () => {
    const target = closedSavedTab(tab)!
    const updated = { ...saved, title: "Latest title", updatedAt: 300 }
    expect(resolveClosedSavedTab(target, [copied, updated])).toBe(updated)
    expect(resolveClosedSavedTab(target, [copied])).toBeNull()
    expect(resolveClosedSavedTab(target, [{ ...saved, createdAt: "changed" }])).toBeNull()
    expect(resolveClosedSavedTab(target, [{ ...saved, id: "different" }])).toBeNull()
    expect(resolveClosedSavedTab(target, [{ ...saved, cwd: copied.cwd }])).toBeNull()
  })
})

describe("batch resolution of exact saved work identities", () => {
  it("matches the existing first-match resolver for copies, same-path collisions and repeated requests", () => {
    const target = savedSessionIdentity(saved)!
    const copy = savedSessionIdentity(copied)!
    const wrongCase = { ...target, filePath: target.filePath.toUpperCase() }
    const changedId = { ...target, id: "another" }
    const changedCwd = { ...target, cwd: target.cwd + "/" }
    const changedTime = { ...target, createdAt: "different creation" }
    const composed = { ...target, filePath: "/sessions/\u00e9.jsonl" }
    const decomposed = { ...composed, filePath: "/sessions/e\u0301.jsonl" }
    const first = { ...saved, title: "First exact" }
    const next = { ...saved, title: "Later exact" }
    const other = { ...saved, ...decomposed }
    const catalog = [
      { ...saved, ...changedTime },
      copied,
      { ...saved, ...changedCwd },
      first,
      { ...saved, ...changedId },
      next,
      other,
    ]
    const targets = [
      target,
      { ...target },
      target,
      copy,
      changedId,
      changedCwd,
      changedTime,
      wrongCase,
      composed,
      decomposed,
    ]
    for (const sessions of [catalog, [...catalog].reverse(), [], [next], [copied]]) {
      const resolved = resolveClosedSavedTabs(targets, sessions)
      for (const identity of targets) {
        expect(resolved.get(identity) ?? null).toBe(resolveClosedSavedTab(identity, sessions))
      }
    }
    const resolved = resolveClosedSavedTabs(targets, catalog)
    expect(resolved.get(target)).toBe(first)
    expect(resolved.get(copy)).toBe(copied)
    expect(resolved.has(wrongCase)).toBe(false)
    expect(resolved.has(composed)).toBe(false)
    expect(resolved.get(decomposed)).toBe(other)
  })

  it("only visits the catalogue once for requested rows, stopping at the last match", () => {
    const filler = Array.from({ length: 60 }, (_, i) => ({
      ...saved,
      filePath: "/sessions/filler/" + i,
    }))
    const catalog = [...filler.slice(0, 40), saved, copied, ...filler.slice(40)]
    const target = savedSessionIdentity(saved)!
    const copy = savedSessionIdentity(copied)!
    const requests = [target, copy, { ...target }, { ...copy }]
    let visited = 0
    const observed = new Proxy(catalog, {
      get(rows, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) visited += 1
        return Reflect.get(rows, key, receiver)
      },
    })
    expect(resolveClosedSavedTabs([], observed).size).toBe(0)
    expect(visited).toBe(0)
    expect(resolveClosedSavedTabs([target], observed).get(target)).toBe(saved)
    expect(visited).toBe(41)

    visited = 0
    const baseline = requests.map((identity) => resolveClosedSavedTab(identity, observed))
    expect(visited).toBe(166)
    visited = 0
    const resolved = resolveClosedSavedTabs(requests, observed)
    expect(requests.map((identity) => resolved.get(identity))).toEqual(baseline)
    expect(visited).toBe(42)

    visited = 0
    const missing = { ...target, id: "unavailable" }
    const next = resolveClosedSavedTabs([...requests, missing], observed)
    expect(next.has(missing)).toBe(false)
    expect(visited).toBe(catalog.length)
  })
})

describe("recently closed saved tabs", () => {
  const identity = savedSessionIdentity(saved)!
  const otherIdentity = savedSessionIdentity(copied)!

  it("retains distinct same-ID copies in close order even when teardown completes out of order", () => {
    const later = { identity: otherIdentity, sequence: 2 }
    const earlier = { identity, sequence: 1 }
    const records = recordClosedTab(recordClosedTab([], later, true), earlier, true)
    expect(records).toEqual([later, earlier])
    const reopenedThenClosed = { identity, sequence: 3 }
    expect(recordClosedTab(records, reopenedThenClosed, true)).toEqual([reopenedThenClosed, later])
    expect(recordClosedTab(records, reopenedThenClosed, false)).toEqual([later])
  })

  it("retains only the eight most recent confirmed closes", () => {
    let records: ReturnType<typeof recordClosedTab> = []
    for (let sequence = 10; sequence >= 1; sequence--) {
      records = recordClosedTab(
        records,
        { identity: { ...identity, id: String(sequence) }, sequence },
        true,
      )
    }
    expect(records.map(({ sequence }) => sequence)).toEqual([10, 9, 8, 7, 6, 5, 4, 3])
  })
})
