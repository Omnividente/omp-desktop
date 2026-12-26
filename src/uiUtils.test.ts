import { describe, expect, it } from "vitest"
import type { BootstrapPayload, SessionSummary, TerminalTab, WorkspaceSummary } from "./types"
import {
  buildSessionTree,
  filterSessionTree,
  formatTerminalExitLine,
  flattenSessionTree,
  latestSessionInTree,
  isSuccessfulTerminalTab,
  mergeSessionIntoPayload,
  normalizedPath,
  otherTerminalProject,
  parseTerminalWorkingLabel,
  replaceTerminalAfterRestart,
  refreshTabLabels,
  terminalTabLabel,
  terminalLaunchFolderKey,
  sessionAncestorIds,
  sessionGroupExpansionIds,
  tabMatchesSession,
} from "./uiUtils"

const session: SessionSummary = {
  id: "session-42",
  title: "Path matching",
  pinnedTitle: null,
  cwd: "C:\\Work\\OMP",
  projectKey: "c:/work/omp",
  filePath: "C:\\Users\\Omniv\\.omp\\sessions\\session-42.jsonl",
  parentSessionPath: null,
  createdAt: "2026-07-25T12:00:00.000Z",
  updatedAt: 1_753_444_800_000,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}

function terminalTab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "tab-1",
    label: "Session",
    pinnedTitle: null,
    cwd: "C:\\Work\\OMP",
    processId: 1234,
    sessionId: null,
    sessionPath: null,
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

describe("formatTerminalExitLine", () => {
  it("formats backend errors in the active UI language", () => {
    expect(
      formatTerminalExitLine(
        {
          terminalId: "terminal-1",
          exitCode: null,
          success: false,
          error: "connection failed",
        },
        "en",
      ),
    ).toBe("\r\n\x1b[38;2;239;112;112mOMP terminated: connection failed\x1b[0m\r\n")
  })

  it("formats successful exit codes in Russian", () => {
    expect(
      formatTerminalExitLine(
        {
          terminalId: "terminal-1",
          exitCode: 0,
          success: true,
          error: null,
        },
        "ru",
      ),
    ).toBe("\r\n\x1b[38;2;129;201;149mПроцесс OMP завершён · код 0\x1b[0m\r\n")
  })
})

describe("normalizedPath", () => {
  it("normalizes Windows separators, case, and trailing separators", () => {
    expect(normalizedPath("C:\\Users\\Omniv\\Project\\\\", "windows")).toBe(
      "c:/users/omniv/project",
    )
  })

  it("preserves case on non-Windows platforms", () => {
    expect(normalizedPath("/Users/Omniv/Project/", "macos")).toBe("/Users/Omniv/Project")
  })
})

describe("terminalLaunchFolderKey", () => {
  it.each([
    ["windows", "C:\\Lab\\App\\", "c:/Lab/App"],
    ["windows", "\\\\HOST\\Share\\App", "//HOST/Share/App/"],
    ["linux", "/work/App/", "/work/App"],
  ])("groups only benign physical spellings (%s)", (platform, a, b) => {
    expect(terminalLaunchFolderKey(a, platform)).toBe(terminalLaunchFolderKey(b, platform))
  })

  it.each([
    ["windows", "C:/Lab/App", "C:/lab/App"],
    ["windows", "C:/Lab/App", "C:/Lab/app"],
    ["windows", "C:/Lab/App", "C:/Lab/Application"],
    ["windows", "C:/Lab/App", "C:/Lab/App/child"],
    ["windows", "C:/", "c:"],
    ["windows", "//HOST/Share/App", "//host/Share/App"],
    ["windows", "C:/Lab/é", "C:/Lab/e\u0301"],
    ["linux", "/case/One", "/case/one"],
    ["linux", "/literal\\part", "/literal/part"],
    ["linux", "/work/é", "/work/e\u0301"],
    ["linux", "/", ""],
  ])("keeps potentially distinct physical paths separate (%s)", (platform, a, b) => {
    expect(terminalLaunchFolderKey(a, platform)).not.toBe(terminalLaunchFolderKey(b, platform))
  })
})

describe("otherTerminalProject", () => {
  function workspace(
    key: string,
    path = key,
    patch: Partial<WorkspaceSummary> = {},
  ): WorkspaceSummary {
    return {
      key,
      path,
      // Matching titles intentionally carry no identity.
      name: "Synthetic work",
      sessionCount: 0,
      lastActive: 0,
      pinned: false,
      favoriteUnavailable: false,
      directoryMissing: false,
      ...patch,
    }
  }

  it.each([
    ["linux", "/case/One", "/case/one", "/case/one", "/case/one"],
    ["macos", "/case/One", "/case/one", "/case/one", "/case/one"],
    ["windows", "c:/work/one", "c:\\work\\Two", "c:/work/two", "C:/work/Two/"],
    ["windows", "//host/share/one", "\\\\HOST\\SHARE\\Two", "//host/share/two", "//HOST/SHARE/Two"],
  ])("matches only the exact physical key (%s)", (platform, from, cwd, key, path) => {
    const current = workspace(from)
    const target = workspace(key, path)
    expect(otherTerminalProject(cwd, current, [current, target], platform)).toBe(target)
  })

  it.each([
    ["C:/lab/project", "C:/lab/Project", "c:/lab/project"],
    ["C:/Lab/Project", "C:/lab/Project", "c:/lab/project"],
    ["//HOST/Share/Project", "//host/Share/Project", "//host/share/project"],
    ["//HOST/Share/Project", "//HOST/SHARE/Project", "//host/share/project"],
    ["C:/lab/é", "C:/lab/É", "c:/lab/é"],
  ])("rejects a folded Windows key when literal identities differ: %s vs %s", (cwd, path, key) => {
    const current = workspace("c:/elsewhere", "C:/elsewhere")
    const rowRetainedByCaseFold = workspace(key, path)
    expect(
      otherTerminalProject(cwd, current, [current, rowRetainedByCaseFold], "windows"),
    ).toBeNull()
  })

  it("fails closed for the Unix root whose stored identity is empty without hiding ordinary absolute paths", () => {
    const current = workspace("/projects/A")
    const root = workspace("", "/")
    const target = workspace("/projects/B")
    expect(otherTerminalProject("/", current, [current, root, target], "linux")).toBeNull()
    expect(otherTerminalProject(target.path, root, [current, root, target], "linux")).toBeNull()
    expect(otherTerminalProject("/projects/B/", current, [current, root, target], "linux")).toBe(
      target,
    )
  })

  it("does not mistake aliases, a missing or ambiguous project, a title, or a child directory for a match", () => {
    const current = workspace("/projects/A")
    const target = workspace("/projects/B")
    expect(otherTerminalProject("/projects/B", current, [current], "linux")).toBeNull()
    expect(otherTerminalProject(target.name, current, [current, target], "linux")).toBeNull()
    expect(
      otherTerminalProject("/projects/B/other", current, [current, target], "linux"),
    ).toBeNull()
    expect(otherTerminalProject("/projects/b", current, [current, target], "linux")).toBeNull()
    expect(otherTerminalProject(current.path, current, [current, target], "linux")).toBeNull()
    expect(
      otherTerminalProject(target.path, current, [current, target, target], "linux"),
    ).toBeNull()
    expect(
      otherTerminalProject(target.path, current, [current, current, target], "linux"),
    ).toBeNull()
    const sameAlias = workspace(current.key, "/shortcut/alpha")
    const unrelatedAlias = workspace(target.key, "/shortcut/beta")
    expect(otherTerminalProject(current.path, sameAlias, [sameAlias, target], "linux")).toBeNull()
    expect(
      otherTerminalProject(target.path, current, [current, unrelatedAlias], "linux"),
    ).toBeNull()
  })

  it("rejects known unavailable status, missing attestations, and literal Unix backslash collisions", () => {
    const current = workspace("/projects/A")
    const cwd = "/projects/B/main"
    for (const patch of [
      { directoryMissing: true },
      { favoriteUnavailable: true },
      { directoryMissing: undefined },
      { favoriteUnavailable: undefined },
    ]) {
      const bad = workspace(cwd, cwd, patch)
      expect(otherTerminalProject(cwd, current, [current, bad], "linux")).toBeNull()
    }
    const clean = workspace(cwd)
    const collision = workspace(cwd, "/projects/B\\main")
    expect(otherTerminalProject(cwd, current, [current, collision], "linux")).toBeNull()
    expect(otherTerminalProject(collision.path, current, [current, clean], "linux")).toBeNull()
    expect(otherTerminalProject(cwd, current, [current, clean, collision], "linux")).toBeNull()
    expect(otherTerminalProject(cwd, current, [current, clean], "unknown")).toBeNull()
  })
})

describe("tabMatchesSession", () => {
  it("does not reuse another project's import with the same source-derived id", () => {
    const tab = terminalTab({
      sessionId: session.id,
      sessionPath: "C:\\Other\\session.jsonl",
      cwd: "C:\\Other",
    })

    expect(tabMatchesSession(tab, session, "windows")).toBe(false)
  })

  it("keeps same-project id matching across Windows cwd aliases", () => {
    const tab = terminalTab({
      sessionId: session.id,
      sessionPath: "C:\\Other\\session.jsonl",
      cwd: "c:/WORK/omp/",
    })

    expect(tabMatchesSession(tab, session, "windows")).toBe(true)
  })

  it("preserves an exact path match when cwd metadata differs", () => {
    const tab = terminalTab({
      sessionId: "stale-session-id",
      sessionPath: session.filePath,
      cwd: "C:\\Other",
    })

    expect(tabMatchesSession(tab, session, "windows")).toBe(true)
  })

  it("matches the session id independently of the stored path", () => {
    const tab = terminalTab({
      sessionId: session.id,
      sessionPath: "C:\\Other\\session.jsonl",
    })

    expect(tabMatchesSession(tab, session, "windows")).toBe(true)
  })

  it("matches a Windows session path across case, separators, and trailing slashes", () => {
    const tab = terminalTab({
      sessionId: "stale-session-id",
      sessionPath: "c:/users/OMNIV/.omp/sessions/session-42.jsonl/",
    })

    expect(tabMatchesSession(tab, session, "windows")).toBe(true)
  })

  it("rejects a tab when neither id nor normalized path matches", () => {
    const tab = terminalTab({
      sessionId: "another-session",
      sessionPath: "C:\\Users\\Omniv\\.omp\\sessions\\another.jsonl",
    })

    expect(tabMatchesSession(tab, session, "windows")).toBe(false)
  })
})

describe("mergeSessionIntoPayload", () => {
  it("retains imports of the same source in different projects during discovery", () => {
    const imported = {
      ...session,
      cwd: "C:/Other",
      projectKey: "c:/other",
      filePath: "C:/Other/session.jsonl",
      updatedAt: session.updatedAt + 1,
    }
    const payload = { sessions: [session] } as BootstrapPayload
    const merged = mergeSessionIntoPayload(payload, imported, "windows")

    expect(merged.sessions).toEqual([imported, session])
    expect(mergeSessionIntoPayload(merged, imported, "windows").sessions).toEqual([
      imported,
      session,
    ])
  })

  it("replaces same-project id and same-path snapshots without duplicates", () => {
    const moved = {
      ...session,
      cwd: "c:/WORK/omp/",
      filePath: "C:/Work/OMP/moved.jsonl",
    }
    const payload = { sessions: [session] } as BootstrapPayload
    expect(mergeSessionIntoPayload(payload, moved, "windows").sessions).toEqual([moved])

    const samePath = { ...session, id: "new-id", cwd: "C:/Other" }
    expect(mergeSessionIntoPayload(payload, samePath, "windows").sessions).toEqual([samePath])
  })

  it("keeps the live handoff session when bootstrap is stale", () => {
    const handoff: SessionSummary = {
      ...session,
      id: "session-handoff",
      title: "After handoff",
      filePath: "C:\\Users\\Omniv\\.omp\\sessions\\handoff.jsonl",
      updatedAt: session.updatedAt + 1,
    }
    const stalePayload = {
      settings: {},
      runtime: { platform: "windows" },
      workspaces: [],
      sessions: [session],
    } as unknown as BootstrapPayload

    const merged = mergeSessionIntoPayload(stalePayload, handoff, "windows")
    expect(merged.sessions.map((candidate) => candidate.id)).toEqual([
      "session-handoff",
      session.id,
    ])

    const replayed = mergeSessionIntoPayload({ ...merged, sessions: [session] }, handoff, "windows")
    expect(replayed.sessions.map((candidate) => candidate.id)).toEqual([
      "session-handoff",
      session.id,
    ])
  })
})

describe("working terminal labels", () => {
  it("accepts non-ASCII names by code point and rejects invalid input without truncation", () => {
    expect(parseTerminalWorkingLabel("  карта  ")).toBe("карта")
    expect(parseTerminalWorkingLabel("🧭".repeat(80))).toBe("🧭".repeat(80))
    expect(parseTerminalWorkingLabel("🧭".repeat(81))).toBeNull()
    expect(parseTerminalWorkingLabel("abc\0def")).toBeNull()
    expect(parseTerminalWorkingLabel("left\u202eright")).toBeNull()
    expect(parseTerminalWorkingLabel("  ")).toBeNull()
    expect(parseTerminalWorkingLabel("\u200b")).toBeNull()
  })

  it("keeps a working label on a replacement tab but leaves the saved title intact", () => {
    const tab = terminalTab({ id: "original", label: "Saved title", workingLabel: "Investigate" })
    const next = replaceTerminalAfterRestart(
      tab,
      "original",
      { terminalId: "replacement", cwd: tab.cwd, processId: 7 },
      true,
    )
    expect([next.label, terminalTabLabel(next)]).toEqual(["Saved title", "Investigate"])
    expect(terminalTabLabel({ ...next, workingLabel: undefined })).toBe("Saved title")
  })
})

describe("replaceTerminalAfterRestart", () => {
  it("moves the tab to the replacement terminal and commits the pin", () => {
    const pending = terminalTab({
      id: "terminal-old",
      status: "exited",
      activity: "thinking",
      exitCode: 1,
      success: false,
      switching: true,
      textSizeOverride: 26,
      primaryProviderPinPending: true,
    })

    expect(
      replaceTerminalAfterRestart(
        pending,
        "terminal-old",
        { terminalId: "terminal-new", processId: 4321, cwd: "C:\\Work\\OMP" },
        true,
      ),
    ).toMatchObject({
      id: "terminal-new",
      processId: 4321,
      status: "running",
      activity: "idle",
      exitCode: null,
      success: null,
      switching: false,
      textSizeOverride: 26,
      switchRecovery: null,
      primaryProviderPinned: true,
      primaryProviderPinPending: false,
    })
  })

  it("leaves unrelated tabs unchanged", () => {
    const tab = terminalTab({ id: "terminal-other" })
    expect(
      replaceTerminalAfterRestart(
        tab,
        "terminal-old",
        { terminalId: "terminal-new", processId: 4321, cwd: tab.cwd },
        true,
      ),
    ).toBe(tab)
  })
})

describe("session lineage tree", () => {
  const lineageSession = (
    id: string,
    filePath: string,
    parentSessionPath: string | null,
    updatedAt: number,
  ): SessionSummary => ({
    ...session,
    id,
    title: id,
    filePath,
    parentSessionPath,
    updatedAt,
  })

  it("keeps the newest handoff session at root and orders groups by latest activity", () => {
    const archive = lineageSession("archive", "C:\\Sessions\\archive.jsonl", null, 100)
    const active = lineageSession("active", "C:\\Sessions\\active.jsonl", archive.filePath, 200)
    const grandchild = lineageSession(
      "grandchild",
      "C:\\Sessions\\grandchild.jsonl",
      active.filePath,
      400,
    )
    const unrelated = lineageSession("unrelated", "C:\\Sessions\\unrelated.jsonl", null, 300)

    const tree = buildSessionTree([archive, grandchild, unrelated, active], "windows")

    expect(tree.map((node) => node.session.id)).toEqual(["grandchild", "unrelated"])
    expect(tree[0].children.map((node) => node.session.id)).toEqual(["active"])
    expect(tree[0].children[0].children.map((node) => node.session.id)).toEqual(["archive"])
    expect(sessionAncestorIds(tree, "archive")).toEqual(["grandchild", "active"])
    expect(latestSessionInTree(tree[0]).id).toBe("grandchild")
  })

  it("links handoff lineage when parentSession contains a session id", () => {
    const archive = lineageSession("archive-id", "C:\\Sessions\\archive.jsonl", null, 100)
    const active = lineageSession("active-id", "C:\\Sessions\\active.jsonl", archive.id, 200)

    const tree = buildSessionTree([archive, active], "windows")

    expect(tree.map((node) => node.session.id)).toEqual(["active-id"])
    expect(tree[0].children.map((node) => node.session.id)).toEqual(["archive-id"])
  })

  it("expands the selected handoff root and archived ancestry", () => {
    const archive = lineageSession("archive", "C:\\Sessions\\archive.jsonl", null, 100)
    const active = lineageSession("active", "C:\\Sessions\\active.jsonl", archive.id, 200)
    const tree = buildSessionTree([archive, active], "windows")

    expect(sessionGroupExpansionIds(tree, "active")).toEqual(["active"])
    expect(sessionGroupExpansionIds(tree, "archive")).toEqual(["active"])
    expect(sessionGroupExpansionIds(tree, "missing")).toEqual([])
  })

  it("keeps branch archives unique while choosing the newest branch as parent", () => {
    const archive = lineageSession("archive", "C:\\Sessions\\archive.jsonl", null, 100)
    const olderActive = lineageSession(
      "older-active",
      "C:\\Sessions\\older-active.jsonl",
      archive.filePath,
      200,
    )
    const newestActive = lineageSession(
      "newest-active",
      "C:\\Sessions\\newest-active.jsonl",
      archive.filePath,
      300,
    )

    const tree = buildSessionTree([archive, olderActive, newestActive], "windows")
    const flattened = flattenSessionTree(tree, new Set(["newest-active"]))

    expect(tree.map((node) => node.session.id)).toEqual(["newest-active", "older-active"])
    expect(flattened.map((item) => item.session.id)).toEqual([
      "newest-active",
      "archive",
      "older-active",
    ])
  })

  it("breaks continuation and group activity ties without changing traversal order", () => {
    const archive = lineageSession("archive", "C:\\Sessions\\archive.jsonl", null, 300)
    const first = lineageSession("a-active", "C:\\Sessions\\a.jsonl", archive.id, 200)
    const second = lineageSession("z-active", "C:\\Sessions\\z.jsonl", archive.id, 200)
    const unrelated = lineageSession("unrelated", "C:\\Sessions\\unrelated.jsonl", null, 300)
    const other = lineageSession("other", "C:\\Sessions\\other.jsonl", null, 300)
    const tree = buildSessionTree([second, unrelated, archive, first, other], "windows")

    expect(tree.map((node) => node.session.id)).toEqual([
      "other",
      "unrelated",
      "a-active",
      "z-active",
    ])
    expect(tree[2].children.map((node) => node.session.id)).toEqual(["archive"])
    expect(tree[3].children).toEqual([])
    expect(latestSessionInTree(tree[2]).id).toBe("archive")

    const tiedTree = {
      session: first,
      children: [
        { session: archive, children: [{ session: unrelated, children: [] }] },
        { session: other, children: [] },
      ],
    }
    expect(latestSessionInTree(tiedTree).id).toBe("archive")
    expect(latestSessionInTree({ ...tiedTree, session: unrelated }).id).toBe("unrelated")
    expect(flattenSessionTree([tiedTree], new Set(), true).map((item) => item.session.id)).toEqual([
      "a-active",
      "archive",
      "unrelated",
      "other",
    ])
    expect(sessionAncestorIds([tiedTree], "other")).toEqual(["a-active"])
    expect(sessionGroupExpansionIds([tiedTree], "archive")).toEqual(["a-active", "archive"])
    const filtered = filterSessionTree([tiedTree], new Set(["unrelated", "other"]))
    expect(flattenSessionTree(filtered, new Set(), true).map((item) => item.session.id)).toEqual([
      "a-active",
      "archive",
      "unrelated",
      "other",
    ])
  })

  it("handles deep immutable lineage across every tree operation", () => {
    const depth = 12_000
    const sessions = Array.from({ length: depth }, (_, index) =>
      lineageSession(
        `session-${index}`,
        `C:\\Sessions\\${index}.jsonl`,
        index === 0 ? null : `session-${index - 1}`,
        index === 0 ? depth + 10 : index,
      ),
    )
    sessions.push(lineageSession("unrelated", "C:\\Sessions\\unrelated.jsonl", null, depth + 5))
    for (const item of sessions) Object.freeze(item)
    Object.freeze(sessions)
    const tree = buildSessionTree(sessions, "windows")

    expect(tree.map((node) => node.session.id)).toEqual([`session-${depth - 1}`, "unrelated"])
    expect(latestSessionInTree(tree[0]).id).toBe("session-0")
    const pending = [...tree]
    while (pending.length > 0) {
      const node = pending.pop()!
      for (const child of node.children) pending.push(child)
      Object.freeze(node.children)
      Object.freeze(node)
    }
    Object.freeze(tree)

    const filtered = filterSessionTree(tree, new Set(["session-0"]))
    expect(filtered.length).toBe(1)
    const flattened = flattenSessionTree(filtered, new Set(), true)
    const ancestors = sessionAncestorIds(tree, "session-0")
    const expansion = sessionGroupExpansionIds(tree, "session-1")
    expect(flattened.length).toBe(depth)
    expect(ancestors.length).toBe(depth - 1)
    expect(expansion.length).toBe(depth - 1)
    for (let index = 0; index < depth; index++) {
      expect(flattened[index].session).toBe(sessions[depth - 1 - index])
      expect(flattened[index].depth).toBe(index)
      expect(flattened[index].expanded).toBe(index < depth - 1)
      if (index < depth - 1) {
        expect(ancestors[index]).toBe(`session-${depth - 1 - index}`)
        expect(expansion[index]).toBe(ancestors[index])
      }
    }
    expect(sessionGroupExpansionIds(tree, "session-0")).toEqual(ancestors)
    expect(sessionAncestorIds(tree, "missing")).toEqual([])
    expect(sessionGroupExpansionIds(tree, "missing")).toEqual([])
    expect(filterSessionTree(tree, new Set())).toEqual([])
    expect(flattenSessionTree(tree, new Set()).map((item) => item.session.id)).toEqual([
      `session-${depth - 1}`,
      "unrelated",
    ])
  })

  it("flattens only expanded groups and auto-expands filtered ancestry", () => {
    const parent = lineageSession("parent", "C:\\Sessions\\parent.jsonl", null, 100)
    const child = lineageSession("child", "C:\\Sessions\\child.jsonl", parent.filePath, 200)
    const grandchild = lineageSession(
      "grandchild",
      "C:\\Sessions\\grandchild.jsonl",
      child.filePath,
      300,
    )
    const tree = buildSessionTree([grandchild, child, parent], "windows")

    expect(flattenSessionTree(tree, new Set()).map((item) => item.session.id)).toEqual([
      "grandchild",
    ])
    expect(
      flattenSessionTree(tree, new Set(["grandchild", "child"])).map((item) => item.session.id),
    ).toEqual(["grandchild", "child", "parent"])

    const filtered = filterSessionTree(tree, new Set(["parent"]))
    expect(flattenSessionTree(filtered, new Set(), true).map((item) => item.session.id)).toEqual([
      "grandchild",
      "child",
      "parent",
    ])
  })

  it("keeps orphaned and cyclic sessions at the root", () => {
    const orphan = lineageSession(
      "orphan",
      "C:\\Sessions\\orphan.jsonl",
      "C:\\Sessions\\missing.jsonl",
      300,
    )
    const first = lineageSession(
      "first",
      "C:\\Sessions\\first.jsonl",
      "C:\\Sessions\\second.jsonl",
      200,
    )
    const second = lineageSession(
      "second",
      "C:\\Sessions\\second.jsonl",
      "C:\\Sessions\\first.jsonl",
      100,
    )

    const leading = lineageSession("leading", "C:\\Sessions\\leading.jsonl", first.id, 400)
    const outer = lineageSession("outer", "C:\\Sessions\\outer.jsonl", leading.id, 500)
    const self = lineageSession("self", "C:\\Sessions\\self.jsonl", "self", 50)
    const continuation = lineageSession(
      "continuation",
      "C:\\Sessions\\continuation.jsonl",
      self.id,
      60,
    )

    const tree = buildSessionTree(
      [orphan, first, second, leading, outer, self, continuation],
      "windows",
    )
    expect(tree.map((node) => node.session.id)).toEqual([
      "outer",
      "leading",
      "orphan",
      "first",
      "second",
      "continuation",
    ])
    expect(tree.slice(0, 5).every((node) => node.children.length === 0)).toBe(true)
    expect(tree[5].children.map((node) => node.session.id)).toEqual(["self"])
  })
})

describe("successful tab cleanup eligibility", () => {
  it.each(["agent", "utility"] as const)("includes an idle successful %s exit", (kind) => {
    expect(isSuccessfulTerminalTab(terminalTab({ kind, status: "exited", success: true }))).toBe(
      true,
    )
  })
  it.each<Partial<TerminalTab>>([
    { status: "running" },
    { success: false },
    { success: null },
    { switching: true },
    { primaryProviderPinPending: true },
    {
      switchRecovery: {
        terminalId: "tab-1",
        state: "pending",
        generation: 1,
        byteCount: 8,
        token: "synthetic-token",
      },
    },
    {
      switchRecovery: {
        terminalId: "tab-1",
        state: "sending",
        generation: 1,
        byteCount: 8,
        token: "synthetic-token",
      },
    },
    {
      switchRecovery: {
        terminalId: "tab-1",
        state: "failedSend",
        generation: 1,
        byteCount: 8,
        token: "synthetic-token",
      },
    },
  ])("keeps a running, unknown, unsuccessful or busy terminal: %j", (overrides) => {
    expect(
      isSuccessfulTerminalTab(terminalTab({ status: "exited", success: true, ...overrides })),
    ).toBe(false)
  })
})

describe("refreshTabLabels", () => {
  it.each(["windows", "linux"])("keeps the bound tab's own label and pin (%s)", (platform) => {
    const a = { ...session, title: "Confirmed", pinnedTitle: "Confirmed" }
    const b = {
      ...a,
      filePath: a.filePath + ".backup.jsonl",
      title: "Other pin",
      pinnedTitle: "Other pin",
    }
    const tab = terminalTab({
      sessionId: a.id,
      sessionPath: a.filePath,
      cwd: a.cwd,
      savedSessionIdentity: a,
      label: a.title,
      pinnedTitle: a.pinnedTitle,
      workingLabel: "local",
      status: "exited",
    })
    for (const rows of [
      [b],
      [b, { ...a, createdAt: "replaced" }],
      [{ ...a, id: "another" }],
      [b, a, { ...a }],
    ]) {
      expect(refreshTabLabels([tab], rows, platform)[0]).toBe(tab)
    }
    const updated = { ...a, title: "Current", pinnedTitle: null }
    for (const rows of [
      [b, updated],
      [updated, b],
    ]) {
      expect(refreshTabLabels([tab], rows, platform)[0]).toEqual({
        ...tab,
        label: "Current",
        pinnedTitle: null,
      })
      for (const changed of [
        { sessionId: "another" },
        { sessionPath: b.filePath },
        { cwd: "/different" },
      ]) {
        const inconsistent = { ...tab, ...changed }
        expect(refreshTabLabels([inconsistent], rows, platform)[0]).toBe(inconsistent)
      }
    }
  })

  it.each(["windows", "linux"])(
    "preserves the first match by either key, other tabs and runtime fields (%s)",
    (platform) => {
      const identity = terminalTab({
        sessionId: "imported",
        cwd: "C:/Project/",
        sessionPath: "C:/logs/path.jsonl",
        workingLabel: "keep me",
      })
      const matchingPath = {
        ...session,
        id: "another",
        cwd: "/different",
        filePath: "C:/logs/path.jsonl",
        title: "Path first",
        pinnedTitle: "pin",
      }
      const matchingId = {
        ...session,
        id: "imported",
        cwd: "C:/Project",
        filePath: "/moved",
        title: "ID first",
        pinnedTitle: null,
      }
      const alias = { ...matchingPath, filePath: "c:\\LOGS\\path.jsonl/", title: "Windows alias" }
      const wrongCwd = {
        ...matchingId,
        cwd: "/other",
        filePath: "/other/path",
        title: "Wrong project",
      }
      const missing = terminalTab({ id: "missing", sessionId: null, sessionPath: null })
      const tabs = [
        identity,
        { ...identity, id: "another tab" },
        missing,
        { ...identity, id: "different project", cwd: wrongCwd.cwd, sessionPath: null },
        { ...identity, id: "by path only", sessionId: null },
      ]
      for (const rows of [
        [wrongCwd, alias, matchingId, matchingPath],
        [matchingPath, matchingId],
        [matchingId, matchingPath],
        [wrongCwd],
      ]) {
        const expected = tabs.map((tab) => {
          const first = rows.find((row) => tabMatchesSession(tab, row, platform))
          return first ? { ...tab, label: first.title, pinnedTitle: first.pinnedTitle } : tab
        })
        const actual = refreshTabLabels(tabs, rows, platform)
        expect(actual).toEqual(expected)
        expect(actual[2]).toBe(missing)
        const unchanged = refreshTabLabels(actual, rows, platform)
        expect(unchanged).not.toBe(actual)
        unchanged.forEach((tab, index) => expect(tab).toBe(actual[index]))
      }
    },
  )
})
