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
async function change(field: HTMLSelectElement | HTMLTextAreaElement, value: string) {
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

  it("skips pinned and modified entries in batch updates and continues after one failure", async () => {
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
      "next",
    ])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Data changed")
    expect(host.textContent).toContain("1/2")
  })

  it("discloses a runtime-resolved upgrade instead of promising the checked plugin version", async () => {
    await show([{ ...server, kind: "plugin", source: "marketplace" }])
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Update")
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain("OMP selects the plugin version")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: "update", source: "marketplace", version: undefined }),
    )
  })

  it("allows explicit upgrades for plugins without a version check", async () => {
    await show([{ ...server, kind: "plugin", source: "git", actions: ["update"], latest: "" }])
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Update")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: "update", source: "git", version: undefined }),
    )
  })
})
