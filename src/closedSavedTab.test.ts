import { describe, expect, it } from "vitest"
import {
  closedSavedTab,
  recordClosedTab,
  resolveClosedSavedTab,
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
