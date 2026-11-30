import { describe, expect, it } from "vitest"
import { sessionCopyLaunchTarget } from "./sessionCopyLaunchTarget"
import type { BootstrapPayload, ImportBatchPayload, SessionSummary } from "./types"

const source = {
  id: "original",
  filePath: "/sessions/original.jsonl",
  cwd: "/synthetic/source",
  createdAt: "2026-11-29T11:48:00.000Z",
}
const target = {
  id: "new-copy",
  cwd: "/synthetic/destination",
  filePath: "/sessions/new-copy.jsonl",
  title: "The same title",
  createdAt: "2026-11-29T11:48:00.000Z",
  source: "omp",
  hasMessages: true,
} as SessionSummary
const result = (sessions: SessionSummary[], overrides: Partial<ImportBatchPayload> = {}) =>
  ({
    bootstrap: { sessions } as BootstrapPayload,
    items: [
      {
        status: "copied",
        sourcePath: source.filePath,
        destinationPath: target.filePath,
        message: null,
        committedCopy: {
          id: target.id,
          cwd: target.cwd,
          createdAt: target.createdAt,
          sourceId: source.id,
          sourceCwd: source.cwd,
          writeNonce: "11111111111111111111111111111111",
        },
      },
    ],
    ...overrides,
  }) satisfies ImportBatchPayload

describe("launching a completed session copy", () => {
  it("chooses the exact newly copied file even with a newer same-title, same-id result", () => {
    const other = {
      ...target,
      cwd: "/synthetic/other",
      filePath: "/other/copy.jsonl",
      updatedAt: 100,
    }
    expect(sessionCopyLaunchTarget(result([other, target]), source)).toEqual({
      ...target,
      copyWriteNonce: "11111111111111111111111111111111",
    })
  })
  it("never offers an existing skipped destination, failed copy, or replacement", () => {
    for (const status of ["skipped", "failed", "updated"] as const) {
      const payload = result([target])
      const [item] = payload.items
      expect(
        sessionCopyLaunchTarget({ ...payload, items: [{ ...item, status }] }, source),
      ).toBeNull()
    }
  })
  it("also accepts the first write in Skip if present mode", () => {
    const [item] = result([target]).items
    expect(
      sessionCopyLaunchTarget(
        result([target], { items: [{ ...item, status: "imported" }] }),
        source,
      ),
    ).toEqual({ ...target, copyWriteNonce: "11111111111111111111111111111111" })
  })
  it("does not pick an alternative on a missing, duplicate, original, or empty destination", () => {
    const [item] = result([target]).items
    expect(sessionCopyLaunchTarget(result([]), source)).toBeNull()
    expect(sessionCopyLaunchTarget(result([target, target]), source)).toBeNull()
    expect(sessionCopyLaunchTarget(result([{ ...target, id: source.id }]), source)).toBeNull()
    expect(sessionCopyLaunchTarget(result([{ ...target, hasMessages: false }]), source)).toBeNull()
    expect(
      sessionCopyLaunchTarget(
        result([target], { items: [{ ...item, sourcePath: "/wrong.jsonl" }] }),
        source,
      ),
    ).toBeNull()
  })
  it("refuses a replacement that appears before the first post-write refresh", () => {
    for (const changed of [
      { id: "replacement" },
      { cwd: "/another" },
      { createdAt: "2025-09-01" },
    ]) {
      expect(sessionCopyLaunchTarget(result([{ ...target, ...changed }]), source)).toBeNull()
    }
    const [item] = result([target]).items
    expect(
      sessionCopyLaunchTarget(
        result([target], { items: [{ ...item, committedCopy: undefined }] }),
        source,
      ),
    ).toBeNull()
  })
  it("refuses a successful write without a confirmed refreshed history", () => {
    expect(sessionCopyLaunchTarget(result([target], { bootstrap: null }), source)).toBeNull()
    expect(
      sessionCopyLaunchTarget(
        result([target], {
          refreshError: {
            code: "session_import_refresh_failed",
            message: "Unconfirmed catalog",
            details: null,
          },
        }),
        source,
      ),
    ).toBeNull()
  })
})
