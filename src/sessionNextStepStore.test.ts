import { describe, expect, it, vi } from "vitest"
import {
  mutateNextSteps,
  readNextSteps,
  resolveNextStep,
  resolveNextSteps,
  nextStepIdentityKey,
  validNextStepText,
  verifiedNextStepTarget,
  SESSION_NEXT_STEPS_KEY,
  SESSION_NEXT_STEPS_LIMIT,
} from "./sessionNextStepStore"
import { canUseProjectShortcut } from "./projectSessionShortcutStore"
import type { SessionSummary, SessionTranscript, WorkspaceSummary } from "./types"

function fixture(project: string): { session: SessionSummary; workspace: WorkspaceSummary } {
  const cwd = `/synthetic/${project}`
  return {
    session: {
      id: "same-id",
      title: "same title",
      pinnedTitle: null,
      cwd,
      projectKey: project,
      filePath: `/histories/${project}.jsonl`,
      parentSessionPath: null,
      createdAt: "2026-01-01",
      updatedAt: 1,
      model: null,
      thinkingLevel: null,
      configuredThinkingLevel: null,
      source: "omp",
      hasMessages: true,
      primaryProviderPinned: false,
    },
    workspace: {
      key: project,
      path: cwd,
      name: "same name",
      sessionCount: 1,
      lastActive: 1,
      pinned: true,
    },
  }
}
function snapshot(session: SessionSummary): SessionTranscript {
  return {
    session,
    entries: [],
    sourceIdentityVerified: true,
    truncated: false,
    malformedRecords: 0,
    incompleteLastRecord: false,
    updatedAt: 1,
  }
}
function memory() {
  let raw: string | null = null
  return {
    getItem: vi.fn((key: string) => {
      expect(key).toBe(SESSION_NEXT_STEPS_KEY)
      return raw
    }),
    setItem: vi.fn((key: string, value: string) => {
      expect(key).toBe(SESSION_NEXT_STEPS_KEY)
      raw = value
    }),
  }
}
const a = fixture("alpha"),
  b = fixture("beta")
const catalog = [a.session, b.session],
  projects = [a.workspace, b.workspace]

describe("local next-step identity and storage", () => {
  it("retains distinct same-ID/title records, reads without writing, removes only selected record", () => {
    const storage = memory()
    expect(readNextSteps(storage)).toEqual({
      status: "ready",
      revision: null,
      generation: 0,
      notes: [],
    })
    expect(
      mutateNextSteps(null, { kind: "save", identity: a.session, text: "  test Alpha  " }, storage),
    ).toBe("saved")
    const first = storage.getItem(SESSION_NEXT_STEPS_KEY)
    expect(
      mutateNextSteps(first, { kind: "save", identity: b.session, text: "test Beta" }, storage),
    ).toBe("saved")
    const raw = storage.getItem(SESSION_NEXT_STEPS_KEY)
    expect(readNextSteps(storage).notes.map((n) => n.text)).toEqual(["test Alpha", "test Beta"])
    expect(raw).not.toContain("same title")
    expect(storage.setItem).toHaveBeenCalledTimes(2)
    expect(mutateNextSteps(raw, { kind: "remove", identity: a.session }, storage)).toBe("saved")
    expect(readNextSteps(storage).notes.map((n) => n.text)).toEqual(["test Beta"])
    expect(resolveNextStep(b.session, catalog, projects)?.session).toBe(b.session)
  })
  it.each([
    { id: "changed" },
    { cwd: "/different" },
    { createdAt: "2026-02-01" },
    { projectKey: "other" },
    { filePath: "/not-there.jsonl" },
    { source: "codex" },
    { hasMessages: false },
  ])("does not bind a changed row: %o", (patch) => {
    expect(resolveNextStep(a.session, [{ ...a.session, ...patch }, b.session], projects)).toBeNull()
  })
  it("ignores title/pin changes, refuses duplicates, hides missing projects, restores only exact reappearance", () => {
    const renamed = {
      ...a.session,
      title: "renamed",
      pinnedTitle: "new name",
      primaryProviderPinned: true,
    }
    expect(resolveNextStep(a.session, [renamed, b.session], projects)?.session).toBe(renamed)
    expect(resolveNextStep(a.session, [a.session, a.session, b.session], projects)).toBeNull()
    expect(resolveNextStep(a.session, catalog, [a.workspace, a.workspace, b.workspace])).toBeNull()
    expect(resolveNextStep(a.session, catalog, [b.workspace])).toBeNull()
    expect(
      resolveNextStep(a.session, catalog, [
        { ...a.workspace, directoryMissing: true },
        b.workspace,
      ]),
    ).toBeNull()
    expect(
      resolveNextStep(a.session, catalog, [
        { ...a.workspace, favoriteUnavailable: true },
        b.workspace,
      ]),
    ).toBeNull()
    expect(
      resolveNextStep(a.session, catalog, [{ ...a.workspace, path: "/other" }, b.workspace]),
    ).toBeNull()
    expect(resolveNextStep(a.session, catalog, projects)?.session).toBe(a.session)
  })
  it.each([
    { sourceIdentityVerified: false },
    { sourceIdentityVerified: undefined },
    { truncated: true },
    { malformedRecords: 1 },
    { incompleteLastRecord: true },
  ])("needs a complete verified snapshot: %o", (patch) => {
    expect(
      verifiedNextStepTarget({ ...snapshot(a.session), ...patch }, a.session, catalog, projects),
    ).toBeNull()
  })
  it("refuses a header-only loaded snapshot even when the catalog still says it has messages", () => {
    expect(
      verifiedNextStepTarget(
        snapshot({ ...a.session, hasMessages: false }),
        a.session,
        catalog,
        projects,
      ),
    ).toBeNull()
  })
  it("requires exact selection/catalog identity; excludes imported duplicates", () => {
    expect(
      verifiedNextStepTarget(snapshot(a.session), a.session, catalog, projects)?.filePath,
    ).toBe(a.session.filePath)
    expect(verifiedNextStepTarget(snapshot(b.session), a.session, catalog, projects)).toBeNull()
    expect(
      verifiedNextStepTarget(snapshot(a.session), a.session, catalog, [b.workspace]),
    ).toBeNull()
    const imported = { ...a.session, filePath: "/histories/imported-omp-a.jsonl" }
    expect(verifiedNextStepTarget(snapshot(imported), imported, [imported], projects)).toBeNull()
  })
  it("rejects stale write and observed ABA, even when the list is empty again", () => {
    const storage = memory()
    expect(mutateNextSteps(null, { kind: "save", identity: a.session, text: "A" }, storage)).toBe(
      "saved",
    )
    const first = storage.getItem(SESSION_NEXT_STEPS_KEY)
    expect(mutateNextSteps(first, { kind: "remove", identity: a.session }, storage)).toBe("saved")
    const empty = storage.getItem(SESSION_NEXT_STEPS_KEY)
    expect(
      mutateNextSteps(null, { kind: "save", identity: b.session, text: "stale" }, storage),
    ).toBe("stale")
    expect(mutateNextSteps(first, { kind: "remove", identity: a.session }, storage)).toBe("stale")
    expect(storage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(empty)
    expect(storage.setItem).toHaveBeenCalledTimes(2)
  })
  it("bounds entries, edits at capacity, refuses new entry without eviction", () => {
    const storage = memory()
    for (let i = 0; i < SESSION_NEXT_STEPS_LIMIT; i++)
      expect(
        mutateNextSteps(
          storage.getItem(SESSION_NEXT_STEPS_KEY),
          { kind: "save", identity: fixture(String(i)).session, text: "A" },
          storage,
        ),
      ).toBe("saved")
    const full = storage.getItem(SESSION_NEXT_STEPS_KEY)
    expect(mutateNextSteps(full, { kind: "save", identity: b.session, text: "new" }, storage)).toBe(
      "limit",
    )
    expect(storage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(full)
    expect(
      mutateNextSteps(
        full,
        { kind: "save", identity: fixture("1").session, text: "changed" },
        storage,
      ),
    ).toBe("saved")
    expect(readNextSteps(storage).notes).toHaveLength(32)
  })
  it("preserves old data after quota, corrupt, stale and invalid writes", () => {
    const storage = memory()
    expect(mutateNextSteps(null, { kind: "save", identity: a.session, text: "A" }, storage)).toBe(
      "saved",
    )
    const raw = storage.getItem(SESSION_NEXT_STEPS_KEY)
    storage.setItem.mockImplementationOnce(() => {
      throw new Error("quota")
    })
    expect(mutateNextSteps(raw, { kind: "save", identity: a.session, text: "B" }, storage)).toBe(
      "unavailable",
    )
    expect(storage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
    expect(
      mutateNextSteps(raw, { kind: "save", identity: a.session, text: "x".repeat(241) }, storage),
    ).toBe("invalid")
    storage.setItem(SESSION_NEXT_STEPS_KEY, "not JSON")
    expect(readNextSteps(storage).status).toBe("invalid")
    expect(mutateNextSteps("not JSON", { kind: "remove", identity: a.session }, storage)).toBe(
      "invalid",
    )
    expect(storage.getItem(SESSION_NEXT_STEPS_KEY)).toBe("not JSON")
  })
  it("limits Unicode scalar count, allows multilingual text, rejects invisible-only and control text", () => {
    expect(validNextStepText("🧪".repeat(240))).toBe(true)
    expect(validNextStepText("🧪".repeat(241))).toBe(false)
    expect(validNextStepText(" проверить 检查 ".trim())).toBe(true)
    for (const text of ["", " ", "\u200b", "a\u202e", "a\0", "a\ud800"])
      expect(validNextStepText(text)).toBe(false)
  })
})

// Independent literal R1 per-target resolver, retained here as an equivalence oracle.
function oldResolver(
  identity: SessionSummary,
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
) {
  if (!canUseProjectShortcut(identity)) return null
  const projects = workspaces.filter((workspace) => workspace.key === identity.projectKey)
  const workspace = projects[0]
  if (
    projects.length !== 1 ||
    workspace.path !== identity.cwd ||
    workspace.directoryMissing ||
    workspace.favoriteUnavailable
  )
    return null
  let session: SessionSummary | null = null
  for (const candidate of sessions) {
    if (candidate.filePath !== identity.filePath) continue
    if (
      session ||
      candidate.source !== "omp" ||
      !candidate.hasMessages ||
      nextStepIdentityKey(candidate) !== nextStepIdentityKey(identity)
    )
      return null
    session = candidate
  }
  return session ? { session, workspace } : null
}

it("batch resolution equals the literal per-note resolver, including missing/duplicate paths, with 32x fewer late-match catalogue visits", () => {
  const targets = Array.from({ length: 32 }, (_, i) => fixture(`target-${i}`))
  const unrelated = Array.from({ length: 11968 }, (_, i) => fixture(`noise-${i}`).session)
  const projectRows = targets.map((t) => t.workspace),
    identities = targets.map((t) => t.session)
  const count = (input: SessionSummary[]) => {
    let visits = 0
    const rows = new Proxy(input, {
      get(target, key, receiver) {
        if (key === Symbol.iterator)
          return function* () {
            for (const row of target) {
              visits++
              yield row
            }
          }
        return Reflect.get(target, key, receiver)
      },
    })
    return { rows, visits: () => visits }
  }
  const late = [...unrelated, ...identities]
  const prior = count(late),
    batch = count(late)
  const before = identities.map((id) => oldResolver(id, prior.rows, projectRows))
  const after = resolveNextSteps(identities, batch.rows, projectRows)
  expect(prior.visits()).toBe(384000)
  expect(batch.visits()).toBe(12000)
  for (let i = 0; i < 32; i++) {
    expect(after[i]?.session).toBe(before[i]?.session)
    expect(after[i]?.workspace).toBe(before[i]?.workspace)
  }
  const variants = [
    late,
    [...late, identities[0]],
    [...late.slice(0, -1), { ...identities[31], createdAt: "changed" }],
    late.slice(0, -2),
    [...late, { ...identities[1], id: "mismatch" }],
  ]
  for (const rows of variants)
    for (const projects of [
      projectRows,
      [...projectRows, projectRows[0]],
      projectRows.slice(1),
      projectRows.map((p, i) => (i === 1 ? { ...p, directoryMissing: true } : p)),
    ]) {
      const expected = identities.map((id) => oldResolver(id, rows, projects)),
        actual = resolveNextSteps(identities, rows, projects)
      for (let i = 0; i < 32; i++) {
        expect(actual[i] === null).toBe(expected[i] === null)
        expect(actual[i]?.session).toBe(expected[i]?.session)
        expect(actual[i]?.workspace).toBe(expected[i]?.workspace)
      }
    }
})
