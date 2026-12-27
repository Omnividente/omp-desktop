import { describe, expect, it } from "vitest"
import { extensionBackgroundNotice, type ExtensionItem, type ExtensionResult } from "./extensions"

const pending: ExtensionItem = {
  kind: "mcp",
  name: "fixture",
  scope: "user",
  source: "npm",
  version: "1.0.0",
  latest: "1.1.0",
  description: "",
  author: "",
  detail: "",
  enabled: true,
  modified: false,
  actions: ["check"],
  tools: [],
  policy: "auto",
  issue: "",
  revision: "fixture",
}
const result: ExtensionResult = { items: [], history: [], checkedAt: 1 }

describe("extension background notices", () => {
  it.each(["en", "ru", "zh"] as const)(
    "does not announce a failure or hourly notification for paused auto alone (%s)",
    (language) => {
      const warnings = [{ kind: "mcp", scope: "user", status: "auto-paused" }]
      expect(extensionBackgroundNotice(language, { ...result, warnings })).toBeUndefined()
      const notice = extensionBackgroundNotice(language, { ...result, warnings, items: [pending] })
      expect(notice).toBeTruthy()
      expect(notice).not.toMatch(/failed|Не все|失败/)
    },
  )

  it("announces available updates and the effective paused auto status", () => {
    const notice = extensionBackgroundNotice("en", {
      ...result,
      items: [pending],
      warnings: [{ kind: "mcp", scope: "user", status: "auto-paused" }],
    })
    expect(notice).toContain("Updates available")
    expect(notice).toContain("Automatic installation is paused")
    expect(notice).not.toContain("Extensions updated")
  })

  it("distinguishes confirmed native changes with metadata failures from failed checks", () => {
    const notice = extensionBackgroundNotice("en", {
      ...result,
      warnings: [{ kind: "mcp", scope: "user", status: "metadata-failed" }],
      history: [{ time: 1, op: "update", name: "fixture", scope: "user", status: "ok" }],
    })
    expect(notice).toContain("The change was applied")
    expect(notice).not.toContain("Some extension checks or updates failed")
    expect(notice).not.toContain("Extensions updated")
    expect(
      extensionBackgroundNotice("en", {
        ...result,
        warnings: [{ kind: "skill", scope: "project", status: "permission" }],
      }),
    ).toContain("Some extension checks or updates failed")
  })
  it.each(["warning", "history"])(
    "distinguishes unsaved check results from native mutations (%s)",
    (representation) => {
      const notice = extensionBackgroundNotice("en", {
        ...result,
        items: [pending],
        warnings:
          representation === "warning"
            ? [{ kind: "mcp", scope: "user", status: "check-state-failed" }]
            : [],
        history:
          representation === "history"
            ? [
                {
                  time: 1,
                  op: "check",
                  name: "fixture",
                  scope: "user",
                  status: "check-state-failed",
                },
              ]
            : [],
      })
      expect(notice).toContain("The update check completed, but Desktop could not save")
      expect(notice).toContain("Updates available")
      expect(notice).not.toContain("The change was applied")
      expect(notice).not.toContain("Some extension checks or updates failed")
      expect(notice).not.toContain("Extensions updated")
    },
  )
})
