/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { confirm } from "@tauri-apps/plugin-dialog"
import { extensionRequest, type ExtensionItem, type ExtensionResult } from "./extensions"
import { ExtensionsPanel } from "./ExtensionsPanel"

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn() }))
vi.mock("./extensions", () => ({ extensionRequest: vi.fn() }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const request = vi.mocked(extensionRequest)
const server: ExtensionItem = {
  kind: "mcp",
  scope: "user",
  source: "npm",
  name: "search",
  description: "",
  author: "",
  detail: "",
  tools: [],
  policy: "manual",
  enabled: true,
  modified: false,
  issue: "",
  version: "1.0.0",
  latest: "1.2.0",
  revision: "first",
  actions: ["check", "update", "probe", "configure", "detail"],
}
const project = "/work/example"
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function show(items: ExtensionItem[], warnings?: ExtensionResult["warnings"]) {
  request.mockResolvedValue({ items, checkedAt: 0, history: [], warnings })
  await act(async () =>
    root.render(
      <form>
        <ExtensionsPanel language="en" project={project} />
      </form>,
    ),
  )
}
async function click(text: string, container: Element = host) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === text,
  )
  if (!button) throw new Error(`Missing button: ${text}`)
  await act(async () => button.click())
}
async function change(
  field: HTMLSelectElement | HTMLTextAreaElement | HTMLInputElement,
  value: string,
) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!
    setter.call(field, value)
    field.dispatchEvent(
      new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    )
  })
}

describe("ExtensionsPanel", () => {
  it("keeps equally named project and user installations separate, even after a check", async () => {
    const local = { ...server, scope: "project", revision: "second", latest: "" }
    await show([server, local])
    const row = host.querySelectorAll("article")[1]
    await click("Actions", row)
    expect(row.querySelector('option[value="auto"]')).toBeNull()
    request.mockResolvedValueOnce({
      items: [{ ...local, latest: "1.4.0" }],
      checkedAt: 1700000000,
      history: [],
    })
    await click("Check for updates", row)
    expect(row.textContent).toContain("1.4.0")
    expect(host.querySelector("article")!.textContent).toContain("1.2.0")
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Update", row)
    expect(request).toHaveBeenCalledWith({
      op: "update",
      name: "search",
      scope: "project",
      project,
      kind: "mcp",
      source: "npm",
      revision: "second",
      version: "1.4.0",
    })
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain("run code")
  })

  it("shows a partial inventory error instead of suggesting there are no installations", async () => {
    await show([], [{ kind: "mcp", scope: "project", status: "permission" }])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Permission denied")
    expect(host.textContent).not.toContain("No extensions installed")
  })

  it("requires consent before probing and passes the revision for the selected server", async () => {
    await show([server])
    await click("Actions")
    vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await click("Test connection")
    expect(request.mock.calls.some(([r]) => r.op === "probe")).toBe(false)
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain("download a package")
    request.mockResolvedValueOnce({
      items: [{ ...server, tools: ["find_files"] }],
      history: [],
      checkedAt: 0,
    })
    await click("Test connection")
    expect(request).toHaveBeenLastCalledWith({
      op: "probe",
      revision: "first",
      name: "search",
      kind: "mcp",
      source: "npm",
      project,
      scope: "user",
    })
    expect(host.textContent).toContain("find_files")
  })

  it("preserves hidden MCP settings without sending the edited configuration to the confirmation dialog", async () => {
    await show([server])
    await click("Actions")
    const detail =
      '{"type":"http","url":"https://example.org/mcp","headers":{"Authorization":"<redacted>"}}'
    request.mockResolvedValueOnce({ items: [{ ...server, detail }], checkedAt: 0, history: [] })
    await click("Configure")
    const field = host.querySelector("textarea")!
    expect(field.value).toBe(detail)
    const value = detail.replace("example.org", "private.example.org")
    await change(field, value)
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Save")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "configure",
        value,
        source: "npm",
        revision: "first",
        project,
      }),
    )
    expect(vi.mocked(confirm).mock.calls[0][0]).not.toContain("private.example.org")
  })

  it("reviews a registry template before installing it in the chosen project", async () => {
    await show([])
    await click("Catalog")
    const [source, scope] = host.querySelectorAll("select")
    await change(source, "mcp-registry")
    await change(scope, "project")
    const detail = '{"command":"uvx","args":["search==1.0.0"]}'
    request.mockResolvedValueOnce({
      items: [{ ...server, scope: "", source: "mcp-registry", actions: ["install"], detail }],
      history: [],
      checkedAt: 0,
    })
    await click("Search catalog")
    await click("Configure")
    const input = host.querySelector("input")!
    expect(
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    ).toBe(false)
    expect(host.querySelector("textarea")!.value).toBe(detail)
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Install")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "install",
        source: "manual",
        kind: "mcp",
        name: "search",
        value: detail,
        scope: "project",
        project,
      }),
    )
  })

  it("keeps automatic updates opt-in and limited to supported installations", async () => {
    const tracked = {
      ...server,
      kind: "skill",
      name: "lint",
      source: "https://github.com/example/lint",
      version: "a".repeat(40),
      latest: "",
    }
    await show([server, tracked, { ...tracked, source: "registry", name: "formatter" }])
    const [user, skill, registry] = host.querySelectorAll("article")
    await click("Actions", registry)
    expect(registry.querySelector('option[value="auto"]')).toBeNull()
    await click("Actions", skill)
    expect(skill.textContent).not.toContain(tracked.version)
    expect(skill.querySelector('option[value="auto"]')).not.toBeNull()
    await click("Actions", user)
    const policy = user.querySelector("select")!
    expect(policy.value).toBe("manual")
    vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await change(policy, "auto")
    expect(request.mock.calls.some(([r]) => r.op === "policy")).toBe(false)
    expect(policy.value).toBe("manual")
    await change(policy, "auto")
    expect(vi.mocked(confirm).mock.calls[1][0]).toContain("only checks and notifications will run")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "policy",
        policy: "auto",
        revision: "first",
        scope: "user",
        name: "search",
      }),
    )
  })

  it("skips pinned and modified entries and stops the batch on an unconfirmed mutation", async () => {
    await show([
      server,
      { ...server, name: "pinned", policy: "pinned" },
      { ...server, name: "local", modified: true },
      { ...server, name: "next" },
    ])
    await click("Updates")
    vi.mocked(confirm).mockResolvedValue(true)
    request.mockRejectedValueOnce(new Error("conflict"))
    await click("Update shown (2)")
    expect(request.mock.calls.filter(([r]) => r.op === "update").map(([r]) => r.name)).toEqual([
      "search",
    ])
    expect(request).toHaveBeenLastCalledWith({ op: "list", project })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "The change was not confirmed",
    )
    expect(host.textContent).toContain("Confirmed: 0/2")
  })

  it("discloses a runtime-resolved upgrade instead of promising the checked plugin version", async () => {
    await show([{ ...server, kind: "plugin", source: "plugin" }])
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Update")
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain("OMP selects the plugin version")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: "update", source: "plugin", version: undefined }),
    )
  })

  it("allows explicit upgrades for plugins without a version check", async () => {
    await show([{ ...server, kind: "plugin", source: "plugin", actions: ["update"], latest: "" }])
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Update")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: "update", source: "plugin", version: undefined }),
    )
  })
  it("reports a committed update when metadata cannot be saved and refreshes the inventory", async () => {
    await show([server, { ...server, name: "next" }])
    await click("Updates")
    vi.mocked(confirm).mockResolvedValue(true)
    const changed = { ...server, version: "1.2.0", revision: "changed" }
    request
      .mockResolvedValueOnce({
        items: [changed],
        checkedAt: 0,
        history: [],
        warnings: [{ kind: "mcp", scope: "user", status: "metadata-failed" }],
      })
      .mockResolvedValueOnce({ items: [changed], checkedAt: 1, history: [] })
    await click("Update shown (2)")
    expect(request.mock.calls.filter(([r]) => r.op === "update").map(([r]) => r.name)).toEqual([
      "search",
    ])
    expect(request).toHaveBeenLastCalledWith({ op: "list", project })
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Confirmed: 1/2")
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The change was applied")
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("Try again")
    expect(host.querySelector("article")?.textContent).toContain("Up to date")
    expect(host.querySelectorAll("article")).toHaveLength(1)
    request.mockResolvedValueOnce({ items: [changed], checkedAt: 2, history: [] })
    await click("Refresh list")
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "could not save its metadata",
    )
  })

  it("reconciles an unconfirmed mutation even when zero commands were acknowledged", async () => {
    await show([server, { ...server, name: "next" }])
    await click("Updates")
    vi.mocked(confirm).mockResolvedValue(true)
    request.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({
      items: [{ ...server, version: "1.2.0", revision: "after-timeout" }],
      checkedAt: 3,
      history: [],
    })
    await click("Update shown (2)")
    expect(request.mock.calls.filter(([r]) => r.op === "update").map(([r]) => r.name)).toEqual([
      "search",
    ])
    expect(request).toHaveBeenLastCalledWith({ op: "list", project })
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Confirmed: 0/2")
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "The change was not confirmed",
    )
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("Try again")
    expect(host.querySelector("article")?.textContent).toContain("Up to date")
  })

  it.each(["invalid", "conflict", "busy", "unsupported"])(
    "stops after %s without assuming the native command did not mutate",
    async (code) => {
      const next = { ...server, name: "next" }
      await show([server, next])
      await click("Updates")
      vi.mocked(confirm).mockResolvedValue(true)
      request.mockRejectedValueOnce(new Error(code)).mockResolvedValueOnce({
        items: [
          { ...server, version: "1.2.0", revision: "committed-before-error" },
          { ...next, revision: "fresh-second" },
        ],
        checkedAt: 4,
        history: [],
        warnings: [{ kind: "skill", scope: "project", status: "permission" }],
      })
      await click("Update shown (2)")
      expect(request.mock.calls.filter(([r]) => r.op === "update").map(([r]) => r.name)).toEqual([
        "search",
      ])
      expect(request).toHaveBeenLastCalledWith({ op: "list", project })
      expect(host.querySelector('[role="status"]')?.textContent).toContain("Confirmed: 0/2")
      const alerts = Array.from(host.querySelectorAll('[role="alert"]'))
        .map((element) => element.textContent)
        .join(" ")
      expect(alerts).toContain("The change was not confirmed")
      expect(alerts).toContain("Permission denied")
      expect(alerts).not.toContain("Try again")
      const [changed, remaining] = host.querySelectorAll("article")
      expect(changed.textContent).toContain("Up to date")
      const update = Array.from(remaining.querySelectorAll("button")).find(
        (button) => button.textContent === "Update",
      )!
      expect(update.disabled).toBe(false)
      expect(request.mock.calls.filter(([r]) => r.op === "update")).toHaveLength(1)
      // A subsequent, explicit request must use the readback's new revision.
      request.mockResolvedValueOnce({ items: [next], checkedAt: 5, history: [] })
      await click("Update", remaining)
      expect(request.mock.calls.filter(([r]) => r.op === "update")[1][0]).toMatchObject({
        name: "next",
        revision: "fresh-second",
      })
    },
  )

  it("continues independent read-only update checks after a check error", async () => {
    const next = { ...server, name: "next" }
    await show([server, next])
    await click("Updates")
    request.mockRejectedValueOnce(new Error("invalid")).mockResolvedValueOnce({
      items: [{ ...next, latest: "1.4.0" }],
      checkedAt: 7,
      history: [],
    })
    await click("Check shown (2)")
    expect(request.mock.calls.filter(([r]) => r.op === "check").map(([r]) => r.name)).toEqual([
      "search",
      "next",
    ])
    expect(request.mock.calls.filter(([r]) => r.op === "list")).toHaveLength(1)
    expect(request.mock.calls.some(([r]) => r.op === "update")).toBe(false)
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Completed: 1/2")
    expect(host.querySelectorAll("article")[1].textContent).toContain("1.4.0")
  })

  it("blocks further modifications if post-mutation reconciliation cannot load the list", async () => {
    await show([server])
    vi.mocked(confirm).mockResolvedValue(true)
    request.mockRejectedValueOnce(new Error("failed")).mockRejectedValueOnce(new Error("network"))
    await click("Update")
    expect(request).toHaveBeenLastCalledWith({ op: "list", project })
    expect(host.querySelectorAll("article")).toHaveLength(0)
    expect(host.textContent).toContain("Reload the list before making further changes")
    expect(host.textContent).not.toContain("No extensions installed")
    await click("Catalog")
    const add = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Install manually",
    )!
    expect(add.disabled).toBe(true)
    await click("Refresh list")
    expect(add.disabled).toBe(false)
    expect(host.textContent).not.toContain("Reload the list before making further changes")
  })

  it("keeps registry and marketplace browsing read-only and manual sources visible", async () => {
    await show([])
    await click("Catalog")
    await change(host.querySelector('input[type="search"]')!, "demo")
    request.mockResolvedValueOnce({
      items: [
        {
          ...server,
          kind: "skill",
          name: "demo",
          source: "registry",
          actions: [],
          issue: "unsupported",
        },
      ],
      checkedAt: 0,
      history: [],
    })
    await click("Search catalog")
    expect(host.querySelector("article")?.textContent).toContain(
      "This source does not support this action",
    )
    expect(host.textContent).toContain("Browsing and searching remain available")
    expect(host.querySelector("article button")).toBeNull()
    await click("Install manually")
    const source = Array.from(host.querySelectorAll("select")).find(
      (select) => select.value === "github",
    )!
    expect(source.querySelector<HTMLOptionElement>('option[value="registry"]')?.disabled).toBe(true)
    await click("Cancel")
    await change(host.querySelector("select")!, "marketplace")
    request.mockResolvedValueOnce({
      items: [
        { ...server, kind: "plugin", source: "marketplace", actions: [], issue: "unsupported" },
      ],
      checkedAt: 0,
      history: [],
    })
    await click("Search catalog")
    expect(host.querySelector("article button")).toBeNull()
    await click("Install manually")
    expect(host.querySelector<HTMLOptionElement>('option[value="marketplace"]')?.disabled).toBe(
      true,
    )
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
  })

  it("does not offer an update for marketplace plugins from an older catalog response", async () => {
    await show([{ ...server, kind: "plugin", source: "marketplace" }])
    expect(
      Array.from(host.querySelectorAll("button")).some((b) => b.textContent === "Update"),
    ).toBe(false)
    await click("Updates")
    const updateAll = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Update shown (0)",
    )!
    expect(updateAll.disabled).toBe(true)
    expect(request.mock.calls.some(([r]) => r.op === "update")).toBe(false)
  })

  it("preserves the saved auto preference while showing the effective notify-only status", async () => {
    await show(
      [{ ...server, policy: "auto" }],
      [{ kind: "mcp", scope: "user", status: "auto-paused" }],
    )
    expect(host.querySelector("article")?.textContent).toContain("Automatic installation is paused")
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("Could not load")
    await click("Actions")
    expect(host.querySelector<HTMLSelectElement>("article select")?.value).toBe("auto")
    expect(request.mock.calls.some(([r]) => r.op === "policy")).toBe(false)
  })

  it("explains MCP restrictions without exposing blocked actions", async () => {
    await show([
      { ...server, issue: "globalOverride", actions: ["check", "detail", "configure"] },
      {
        ...server,
        name: "private",
        issue: "probeCredentials",
        actions: ["check", "detail", "configure"],
      },
      { ...server, name: "locked", issue: "lockContract", actions: ["check", "detail", "probe"] },
      {
        ...server,
        name: "shadowed",
        issue: "shadowedRemoval",
        actions: ["check", "detail", "configure"],
      },
      { ...server, name: "global", issue: "globalFlagsUnknown", actions: ["detail"] },
    ])
    const [forced, credentials, locked, shadowed, unknown] = host.querySelectorAll("article")
    await click("Actions", forced)
    expect(forced.textContent).toContain("A global OMP rule controls this server")
    expect(
      forced.querySelector('[data-action="enable"],[data-action="disable"],[data-action="remove"]'),
    ).toBeNull()
    await click("Actions", credentials)
    expect(credentials.textContent).toContain("Connection testing is unavailable")
    expect(credentials.querySelector('[data-action="probe"]')).toBeNull()
    expect(credentials.querySelector('[data-action="configure"]')).not.toBeNull()
    await click("Actions", locked)
    expect(locked.textContent).toContain("configuration-write lock has not been established")
    expect(locked.querySelector('[data-action="configure"],[data-action="remove"]')).toBeNull()
    expect(locked.querySelector('[data-action="check"]')).not.toBeNull()
    await click("Actions", shadowed)
    expect(shadowed.textContent).toContain("could be activated by removal")
    expect(shadowed.querySelector('[data-action="remove"]')).toBeNull()
    await click("Actions", unknown)
    expect(unknown.textContent).toContain("Only redacted details can be viewed")
    expect(unknown.querySelectorAll("[data-action]")).toHaveLength(1)
    expect(unknown.querySelector('[data-action="detail"]')).not.toBeNull()
    expect(unknown.querySelector("select")).toBeNull()
  })
  it("explains intentionally unavailable skill replacement actions on healthy installed rows", async () => {
    const local = {
      ...server,
      kind: "skill",
      name: "local",
      source: "local",
      latest: "",
      actions: ["detail", "disable", "track"],
    }
    const tracked = {
      ...local,
      name: "tracked",
      source: "https://github.com/example/skill",
      latest: "new",
      actions: [...local.actions, "check"],
    }
    await show([local, tracked])
    for (const row of host.querySelectorAll("article")) {
      expect(row.textContent).toContain("safe recovery of the skill data is not guaranteed")
      await click("Actions", row)
      expect(row.querySelector('[data-action="remove"],[data-action="rollback"]')).toBeNull()
      expect(
        Array.from(row.querySelectorAll("button")).some(
          (button) => button.textContent === "Update",
        ),
      ).toBe(false)
    }
  })

  it("discloses the existing npm root proof needed for a first plugin install", async () => {
    await show([])
    await click("Install manually")
    await change(host.querySelector(".ext-editor select")!, "plugin")
    const editor = host.querySelector(".ext-editor")!
    expect(editor.textContent).toContain("after verifying the location of an existing npm plugin")
    expect(editor.textContent).toContain("install the first one in OMP itself")
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
  })

  it("keeps a successful check observation when its Desktop state cannot be saved", async () => {
    await show([server])
    await click("Actions")
    request.mockResolvedValueOnce({
      items: [{ ...server, latest: "1.5.0" }],
      checkedAt: 9,
      history: [],
      warnings: [{ kind: "mcp", scope: "user", status: "check-state-failed" }],
    })
    await click("Check for updates")
    expect(host.querySelector("article")?.textContent).toContain("1.5.0")
    const alerts = Array.from(host.querySelectorAll('[role="alert"]'))
      .map((element) => element.textContent)
      .join(" ")
    expect(alerts).toContain("The update check completed, but Desktop could not save")
    expect(alerts).not.toContain("The change was applied")
    expect(alerts).not.toContain("Could not load part")
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Completed: 1/1")
    const row = host.querySelector("article")!
    expect(row.querySelector(".ext-feedback-inline [role=status]")?.textContent).toContain(
      "Completed: 1/1",
    )
    expect(row.querySelector(".ext-feedback-inline [role=alert]")?.textContent).toContain(
      "The update check completed, but Desktop could not save",
    )
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1)
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1)
    await click("Collapse", row)
    expect(row.querySelector(".ext-feedback-inline [role=alert]")?.textContent).toContain(
      "The update check completed, but Desktop could not save",
    )
    expect(request.mock.calls.some(([r]) => r.op === "update")).toBe(false)
  })

  it("puts the current refusal beside only its exact row, leaving prior warnings common", async () => {
    const local = { ...server, scope: "project", revision: "second", latest: "" }
    await show([server, local])
    const [user, projectRow] = host.querySelectorAll("article")
    await click("Actions", user)
    request.mockResolvedValueOnce({
      items: [{ ...server, latest: "1.5.0" }],
      checkedAt: 9,
      history: [],
      warnings: [{ kind: "mcp", scope: "user", status: "check-state-failed" }],
    })
    await click("Check for updates", user)
    await click("Actions", projectRow)
    request.mockRejectedValueOnce(new Error("unsafe"))
    await click("Check for updates", projectRow)
    expect(user.querySelector(".ext-feedback-inline")).toBeNull()
    expect(projectRow.querySelector(".ext-feedback-inline [role=status]")?.textContent).toContain(
      "Completed: 0/1",
    )
    expect(projectRow.querySelector(".ext-feedback-inline [role=alert]")?.textContent).toContain(
      "search (Project): Action blocked",
    )
    expect(projectRow.querySelector(".ext-feedback-inline")?.textContent).not.toContain(
      "could not save",
    )
    expect(host.querySelector(".ext-feedback [role=alert]")?.textContent).toContain(
      "The update check completed, but Desktop could not save",
    )
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1)
    expect(request.mock.calls.filter(([r]) => r.op === "check").map(([r]) => r.scope)).toEqual([
      "user",
      "project",
    ])
  })

  it("falls back to the common result if the selected row is filtered or removed", async () => {
    await show([server])
    const row = host.querySelector("article")!
    await click("Actions", row)
    request.mockResolvedValueOnce({
      items: [{ ...server, latest: "1.5.0" }],
      checkedAt: 9,
      history: [],
      warnings: [{ kind: "mcp", scope: "user", status: "check-state-failed" }],
    })
    await click("Check for updates", row)
    await change(host.querySelector('input[type="search"]')!, "hidden")
    expect(host.querySelector("article")).toBeNull()
    expect(host.querySelector(".ext-feedback [role=status]")?.textContent).toContain(
      "Completed: 1/1",
    )
    expect(host.querySelector(".ext-feedback [role=alert]")?.textContent).toContain(
      "The update check completed, but Desktop could not save",
    )
    await change(host.querySelector('input[type="search"]')!, "")
    expect(host.querySelector("article .ext-feedback-inline [role=alert]")).not.toBeNull()

    request.mockResolvedValueOnce({
      items: [{ ...server, actions: ["remove"] }],
      checkedAt: 0,
      history: [],
    })
    await click("Refresh list")
    const installed = host.querySelector("article")!
    await click("Actions", installed)
    vi.mocked(confirm).mockResolvedValue(true)
    request
      .mockResolvedValueOnce({ items: [server], checkedAt: 0, history: [] })
      .mockResolvedValueOnce({ items: [], checkedAt: 0, history: [] })
    await click("Remove", installed)
    expect(host.querySelector("article")).toBeNull()
    expect(host.querySelector(".ext-feedback [role=status]")?.textContent).toContain(
      "Confirmed: 1/1",
    )
    expect(request.mock.calls.filter(([r]) => r.op === "remove")).toHaveLength(1)
  })

  it("does not retain an old auto-paused operation warning after a manual policy readback", async () => {
    const auto = { ...server, policy: "auto" }
    const warning = { kind: "mcp", scope: "user", status: "auto-paused" }
    await show([auto], [warning])
    await click("Actions")
    request.mockResolvedValueOnce({ items: [auto], checkedAt: 1, history: [], warnings: [warning] })
    await click("Check for updates")
    expect(host.textContent).toContain("Automatic installation is paused")
    // External OMP/Desktop change: authoritative fresh list no longer has auto.
    request.mockResolvedValueOnce({ items: [server], checkedAt: 2, history: [] })
    await click("Refresh list")
    expect(host.textContent).not.toContain("Automatic installation is paused")
    await click("Actions")
    expect(host.querySelector<HTMLSelectElement>("article select")?.value).toBe("manual")
  })

  it("uses the current inventory rather than an auto-paused warning on manual policy response", async () => {
    const warning = { kind: "mcp", scope: "user", status: "auto-paused" }
    await show([{ ...server, policy: "auto" }], [warning])
    await click("Actions")
    vi.mocked(confirm).mockResolvedValue(true)
    request
      .mockResolvedValueOnce({ items: [server], checkedAt: 0, history: [], warnings: [warning] })
      .mockResolvedValueOnce({ items: [server], checkedAt: 0, history: [] })
    await change(host.querySelector<HTMLSelectElement>("article select")!, "manual")
    expect(request).toHaveBeenLastCalledWith({ op: "list", project })
    expect(host.textContent).not.toContain("Automatic installation is paused")
    await click("Actions")
    expect(host.querySelector<HTMLSelectElement>("article select")?.value).toBe("manual")
  })
})
