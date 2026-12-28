import { describe, expect, it, vi } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import {
  extensionBackgroundNotice,
  extensionInstallBlock,
  extensionRequest,
  type ExtensionCapability,
  type ExtensionItem,
  type ExtensionResult,
} from "./extensions"
import { extensionLabel } from "./extensionLabels"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))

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

describe("extension request status", () => {
  it.each([
    "untrustedProject",
    "unsupported",
    "unsafe",
    "busy",
    "lockContract",
    "pluginContract",
    "contractPending",
    "mcpInstallDeferred",
    "npmPluginRoot",
  ])("preserves the exact allowed native status %s", async (status) => {
    vi.mocked(invoke).mockRejectedValueOnce(status)
    await expect(extensionRequest({ op: "list" })).rejects.toThrow(new Error(status))
  })
  it.each([
    "private_secret",
    "untrustedProject: private path",
    "/private/path",
    { code: "unsafe" },
  ])("does not expose arbitrary native errors", async (status) => {
    vi.mocked(invoke).mockRejectedValueOnce(status)
    await expect(extensionRequest({ op: "list" })).rejects.toThrow(new Error("failed"))
  })
})

describe("exact install capabilities", () => {
  const manual = { kind: "mcp", scope: "user", source: "manual", op: "install", allowed: true }
  const denied: ExtensionCapability = {
    ...manual,
    scope: "project",
    allowed: false,
    reason: "lockContract",
  }
  it("uses only the selected source/scope/operation and maps MCP templates to manual admission", () => {
    const capabilities = [
      manual,
      denied,
      { ...manual, source: "npm", allowed: false, reason: "unsafe" },
    ]
    expect(extensionInstallBlock(capabilities, manual)).toBeNull()
    expect(extensionInstallBlock(capabilities, denied)).toBe("lockContract")
    expect(extensionInstallBlock(capabilities, { ...denied, source: "mcp-registry" })).toBe(
      "lockContract",
    )
    expect(extensionInstallBlock(capabilities, { ...manual, source: "npm" })).toBe("unsafe")
    expect(extensionInstallBlock([{ ...manual, op: "check" }], manual)).toBe("contractPending")
    expect(extensionInstallBlock(capabilities, { ...manual, source: "pypi" })).toBe(
      "contractPending",
    )
  })
  it("does not grant uncertain, contradictory or unknown runtime-bound evidence", () => {
    expect(extensionInstallBlock([], manual)).toBe("contractPending")
    expect(
      extensionInstallBlock([manual, { ...manual, allowed: false, reason: "unsafe" }], manual),
    ).toBe("contractPending")
    expect(
      extensionInstallBlock([{ ...manual, allowed: false, reason: "private_secret" }], manual),
    ).toBe("contractPending")
    expect(extensionInstallBlock([{ ...manual, allowed: true, reason: "unsafe" }], manual)).toBe(
      "contractPending",
    )
    expect(extensionInstallBlock(undefined, manual)).toBeNull() // legacy native admission
    const skill = { kind: "skill", scope: "user", source: "local" }
    expect(extensionInstallBlock([], skill)).toBeNull()
    expect(
      extensionInstallBlock([{ ...skill, op: "install", allowed: false, reason: "unsafe" }], skill),
    ).toBe("unsafe")
  })
  it.each(["en", "ru", "zh"] as const)(
    "localizes distinct capability refusals (%s)",
    (language) => {
      expect(extensionLabel(language, "pluginContract")).not.toBe(
        extensionLabel(language, "failed"),
      )
      expect(extensionLabel(language, "contractPending")).not.toBe(
        extensionLabel(language, "pluginContract"),
      )
    },
  )
})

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
