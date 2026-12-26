import { describe, expect, it, vi } from "vitest"
import {
  mutateNamedWorkSets,
  readNamedWorkSets,
  NAMED_WORK_SETS_KEY,
  NAMED_WORK_SETS_LIMIT,
  workSetNameIssue,
} from "./namedWorkSets"
import type { SavedWorkTab } from "./types"

const alpha: SavedWorkTab = {
  id: "same-id",
  filePath: "/saved/a.jsonl",
  cwd: "/work/Alpha",
  createdAt: "2026-12-26T00:00:00Z",
  fileStamp: "unix:1:2:3",
}
const beta: SavedWorkTab = {
  ...alpha,
  filePath: "/saved/b.jsonl",
  cwd: "/work/Beta",
  fileStamp: "windows:3:4:5",
}
const legacy = "omp-desktop:saved-work-tabs-v2"

function memory(initial: string | null = null) {
  const data = new Map<string, string>([[legacy, " untouched legacy bytes "]])
  if (initial !== null) data.set(NAMED_WORK_SETS_KEY, initial)
  const storage = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value)
    }),
  }
  return {
    data,
    storage,
    revision: () => storage.getItem(NAMED_WORK_SETS_KEY),
    read: () => readNamedWorkSets(storage),
    mutate: (change: Parameters<typeof mutateNamedWorkSets>[1]) =>
      mutateNamedWorkSets(storage.getItem(NAMED_WORK_SETS_KEY), change, storage),
  }
}

describe("independent named work sets", () => {
  it("keeps independent ordered snapshots, stable set identities, and does not touch the legacy key", () => {
    const h = memory()
    expect(h.read()).toEqual({ status: "ready", revision: null, generation: 0, sets: [] })
    expect(h.mutate({ kind: "create", name: "  Release {count}  ", tabs: [alpha] })).toEqual({
      status: "saved",
      id: 1,
    })
    const first = h.revision()
    expect(h.mutate({ kind: "create", name: "Русский / 中文", tabs: [beta, alpha] })).toEqual({
      status: "saved",
      id: 2,
    })
    const second = h.revision()
    expect(h.read().sets).toEqual([
      { id: 1, name: "Release {count}", tabs: [alpha] },
      { id: 2, name: "Русский / 中文", tabs: [beta, alpha] },
    ])
    expect(mutateNamedWorkSets(first, { kind: "delete", id: 1 }, h.storage)).toEqual({
      status: "stale",
    })
    expect(h.revision()).toBe(second)
    expect(h.mutate({ kind: "rename", id: 2, name: "Sub2API" })).toEqual({ status: "saved", id: 2 })
    expect(h.mutate({ kind: "replace", id: 1, tabs: [beta] })).toEqual({ status: "saved", id: 1 })
    expect(h.read().sets).toEqual([
      { id: 1, name: "Release {count}", tabs: [beta] },
      { id: 2, name: "Sub2API", tabs: [beta, alpha] },
    ])
    expect(
      h.mutate({ kind: "remove", id: 1, tab: { ...beta, fileStamp: "windows:3:4:6" } }),
    ).toEqual({ status: "stale" })
    expect(h.mutate({ kind: "remove", id: 1, tab: beta })).toEqual({ status: "saved", id: 1 })
    expect(h.read().sets[0]).toEqual({ id: 1, name: "Release {count}", tabs: [] })
    expect(h.mutate({ kind: "delete", id: 1 })).toEqual({ status: "saved", id: 1 })
    expect(h.read().sets).toEqual([{ id: 2, name: "Sub2API", tabs: [beta, alpha] }])
    expect(h.mutate({ kind: "delete", id: 2 })).toEqual({ status: "saved", id: 2 })
    expect(h.read().sets).toEqual([])
    expect(h.mutate({ kind: "create", name: "Release {count}", tabs: [alpha] })).toEqual({
      status: "saved",
      id: 8,
    })
    expect(h.storage.setItem).toHaveBeenCalledTimes(8)
    expect(h.storage.setItem.mock.calls.every(([key]) => key === NAMED_WORK_SETS_KEY)).toBe(true)
    expect(h.data.get(legacy)).toBe(" untouched legacy bytes ")
  })

  it("enforces unique display names, eight sets, sixteen exact entries, and identity bounds", () => {
    const h = memory()
    expect(h.mutate({ kind: "create", name: "Café  1", tabs: [alpha] }).status).toBe("saved")
    expect(workSetNameIssue("CAFE\u0301 1", ["Café  1"])).toBe("duplicate")
    expect(h.mutate({ kind: "create", name: "CAFE\u0301 1", tabs: [beta] }).status).toBe(
      "duplicate",
    )
    for (const name of ["", "  ", "\u200b", "x\u0000y", "a\u202eb", "x".repeat(49)])
      expect(h.mutate({ kind: "create", name, tabs: [beta] }).status).toBe("invalid")
    for (let i = 1; i < NAMED_WORK_SETS_LIMIT; i++)
      expect(h.mutate({ kind: "create", name: `Set ${i}`, tabs: [beta] }).status).toBe("saved")
    const current = h.revision()
    expect(h.mutate({ kind: "create", name: "Overflow", tabs: [alpha] }).status).toBe("limit")
    expect(h.mutate({ kind: "rename", id: 1, name: "SET 1" }).status).toBe("duplicate")
    for (const tabs of [
      [],
      [alpha, { ...alpha, id: "duplicate-path" }],
      [{ ...alpha, fileStamp: "not a file stamp" }],
      [{ ...alpha, cwd: "x".repeat(8193) }],
      Array.from({ length: 17 }, (_, i) => ({ ...alpha, filePath: `/saved/${i}.jsonl` })),
    ])
      expect(h.mutate({ kind: "replace", id: 1, tabs }).status).toBe("invalid")
    expect(h.revision()).toBe(current)
    expect(h.storage.setItem).toHaveBeenCalledTimes(8)
  })

  it("rejects malformed, unknown, oversized, duplicate-key and noncanonical records without rewriting them", () => {
    const h = memory()
    h.mutate({ kind: "create", name: "A", tabs: [alpha] })
    const canonical = h.revision()!
    const invalid = [
      "{",
      "[]",
      "{}",
      "null",
      canonical.replace('"version":1', '"version":2'),
      canonical.replace('"version":1', '"version":1,"version":1'),
      canonical.replace('"generation":1', '"generation":1,"other":true'),
      canonical.replace('"id":1', '"id":2'),
      `${canonical} `,
      "x".repeat(1_030_001),
      JSON.stringify({
        version: 1,
        generation: 2,
        sets: [
          { id: 1, name: "A", tabs: [alpha] },
          { id: 1, name: "B", tabs: [beta] },
        ],
      }),
      JSON.stringify({
        version: 1,
        generation: 2,
        sets: [
          { id: 1, name: "A", tabs: [alpha] },
          { id: 2, name: "a", tabs: [beta] },
        ],
      }),
      JSON.stringify({
        version: 1,
        generation: 1,
        sets: [{ id: 1, name: "A", tabs: [{ ...alpha, unrecognized: true }] }],
      }),
    ]
    for (const raw of invalid) {
      const damaged = memory(raw)
      expect(damaged.read().status).toBe("invalid")
      expect(damaged.mutate({ kind: "create", name: "B", tabs: [beta] }).status).toBe("invalid")
      expect(damaged.mutate({ kind: "delete", id: 1 }).status).toBe("invalid")
      expect(damaged.storage.setItem).not.toHaveBeenCalled()
      expect(damaged.revision()).toBe(raw)
      expect(damaged.data.get(legacy)).toBe(" untouched legacy bytes ")
    }
  })

  it("refuses stale revisions, changed storage during final comparison, quota and discarded writes", () => {
    const h = memory()
    h.mutate({ kind: "create", name: "A", tabs: [alpha] })
    const original = h.revision()!
    expect(
      mutateNamedWorkSets(null, { kind: "rename", id: 1, name: "Wrong" }, h.storage).status,
    ).toBe("stale")
    h.storage.getItem.mockReturnValueOnce(original).mockReturnValueOnce("changed")
    expect(
      mutateNamedWorkSets(original, { kind: "rename", id: 1, name: "Wrong" }, h.storage).status,
    ).toBe("stale")
    expect(h.storage.setItem).toHaveBeenCalledTimes(1)
    h.storage.setItem.mockImplementationOnce(() => {
      throw new Error("quota")
    })
    expect(h.mutate({ kind: "rename", id: 1, name: "No room" }).status).toBe("unavailable")
    h.storage.setItem.mockImplementationOnce(() => {})
    expect(h.mutate({ kind: "delete", id: 1 }).status).toBe("unavailable")
    expect(h.revision()).toBe(original)
    expect(readNamedWorkSets(null).status).toBe("unavailable")
    expect(mutateNamedWorkSets(original, { kind: "delete", id: 1 }, null).status).toBe(
      "unavailable",
    )
    expect(h.data.get(legacy)).toBe(" untouched legacy bytes ")
  })
})
