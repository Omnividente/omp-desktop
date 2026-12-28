/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { confirm } from "@tauri-apps/plugin-dialog"
import { listen, type EventCallback } from "@tauri-apps/api/event"
import {
  extensionRequest,
  type ExtensionCapabilityNotice,
  type ExtensionItem,
  type ExtensionResult,
} from "./extensions"
import { ExtensionsPanel } from "./ExtensionsPanel"

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }))
vi.mock("./extensions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions")>()),
  extensionRequest: vi.fn(),
}))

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
const authorityA = "a".repeat(64)
const authorityB = "b".repeat(64)
let capabilityListeners: {
  callback: EventCallback<ExtensionCapabilityNotice>
  unlisten: ReturnType<typeof vi.fn>
}[]
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  capabilityListeners = []
  vi.mocked(listen).mockImplementation(async (_event, callback) => {
    const unlisten = vi.fn()
    capabilityListeners.push({
      callback: callback as EventCallback<ExtensionCapabilityNotice>,
      unlisten,
    })
    return unlisten
  })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function show(
  items: ExtensionItem[],
  warnings?: ExtensionResult["warnings"],
  capabilities?: ExtensionResult["capabilities"],
  stamp?: Pick<ExtensionResult, "capabilityAuthority" | "capabilityGeneration">,
) {
  request.mockResolvedValue({ items, checkedAt: 0, history: [], warnings, capabilities, ...stamp })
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

async function capabilityNotice(
  authority: string,
  generation: number,
  listener = capabilityListeners.at(-1)!,
) {
  await act(async () =>
    listener.callback({
      event: "extensions:capability",
      id: 1,
      payload: { authority, generation },
    }),
  )
}
const manualCapability = { kind: "mcp", scope: "user", source: "manual", op: "install" }
function capabilityList(
  authority: string,
  generation: number,
  allowed: boolean,
  reason?: string,
  items: ExtensionItem[] = [],
): ExtensionResult {
  return {
    items,
    history: [],
    checkedAt: generation,
    capabilityAuthority: authority,
    capabilityGeneration: generation,
    capabilities: [{ ...manualCapability, allowed, reason }],
  }
}
async function openManualMcp() {
  await click("Install manually")
  const editor = host.querySelector(".ext-editor")!
  await change(editor.querySelector("select")!, "mcp")
  await change(editor.querySelector("input")!, "fixture")
  await change(editor.querySelector("textarea")!, '{"type":"http","url":"https://example.org/mcp"}')
  return editor
}
const installButton = (editor: Element) =>
  Array.from(editor.querySelectorAll("button")).find((b) => b.textContent === "Install")!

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

  it("blocks only the selected install source and scope without hiding independent row actions", async () => {
    const capabilities = [
      { kind: "mcp", scope: "user", source: "manual", op: "install", allowed: true },
      {
        kind: "mcp",
        scope: "project",
        source: "manual",
        op: "install",
        allowed: false,
        reason: "lockContract",
      },
      {
        kind: "mcp",
        scope: "user",
        source: "npm",
        op: "install",
        allowed: false,
        reason: "unsafe",
      },
      { kind: "mcp", scope: "project", source: "npm", op: "install", allowed: true },
    ]
    await show([server], undefined, capabilities)
    await click("Actions")
    const row = host.querySelector("article")!
    expect(row.querySelector('[data-action="detail"]')).not.toBeNull()
    expect(row.querySelector('[data-action="check"]')).not.toBeNull()
    expect(row.querySelector('[data-action="configure"]')).not.toBeNull()
    // A check records only its own latest version; it is not permission to
    // change a different source or scope from the current inventory.
    request.mockResolvedValueOnce({
      items: [{ ...server, latest: "1.5.0" }],
      checkedAt: 1,
      history: [],
      capabilities: [
        { kind: "mcp", scope: "project", source: "manual", op: "install", allowed: true },
      ],
    })
    await click("Check for updates", row)
    expect(row.textContent).toContain("1.5.0")
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: "check", scope: "user", source: "npm", revision: "first" }),
    )
    await click("Install manually")
    const editor = () => host.querySelector(".ext-editor")!
    const selects = () => editor().querySelectorAll<HTMLSelectElement>("select")
    const install = () =>
      Array.from(editor().querySelectorAll("button")).find((b) => b.textContent === "Install")!
    await change(selects()[0], "mcp")
    await change(editor().querySelector("input")!, "fixture")
    await change(
      editor().querySelector("textarea")!,
      '{"type":"http","url":"https://example.org/mcp"}',
    )
    expect(install().disabled).toBe(false)
    await change(selects()[2], "project")
    expect(install().disabled).toBe(true)
    expect(editor().textContent).toContain("configuration-write lock has not been established")
    await click("Install", editor())
    expect(confirm).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)

    await change(selects()[1], "npm")
    const fields = editor().querySelectorAll<HTMLInputElement>("input")
    await change(fields[0], "fixture")
    await change(fields[1], "fixture-package")
    expect(install().disabled).toBe(false)
    await change(selects()[2], "user")
    expect(install().disabled).toBe(true)
    expect(editor().textContent).toContain("Action blocked")
    await change(selects()[2], "project")
    expect(install().disabled).toBe(false)
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Install", editor())
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "install",
        kind: "mcp",
        source: "npm",
        scope: "project",
        value: "fixture-package",
      }),
    )
    expect(request.mock.calls.filter(([r]) => r.op === "install")).toHaveLength(1)
  })

  it("keeps a denied MCP catalog template reviewable and installs only in an admitted scope", async () => {
    await show([], undefined, [
      { kind: "mcp", scope: "user", source: "manual", op: "install", allowed: true },
      {
        kind: "mcp",
        scope: "project",
        source: "manual",
        op: "install",
        allowed: false,
        reason: "untrustedProject",
      },
    ])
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
    expect(host.querySelector("article")?.textContent).toContain("Project trust is withdrawn")
    await click("Configure")
    const editor = host.querySelector(".ext-editor")!
    const install = () =>
      Array.from(editor.querySelectorAll("button")).find((b) => b.textContent === "Install")!
    expect(editor.querySelector("textarea")?.value).toBe(detail)
    expect(editor.textContent).toContain("Project trust is withdrawn")
    expect(install().disabled).toBe(true)
    await click("Install", editor)
    expect(confirm).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
    await change(editor.querySelectorAll<HTMLSelectElement>("select")[2], "user")
    expect(install().disabled).toBe(false)
    vi.mocked(confirm).mockResolvedValue(true)
    await click("Install", editor)
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "install",
        kind: "mcp",
        source: "manual",
        scope: "user",
        value: detail,
      }),
    )
  })

  it("distinguishes a failed initial inventory from a successful legacy list", async () => {
    request.mockRejectedValueOnce(new Error("network"))
    await show([])
    expect(host.textContent).toContain("Cannot reach the source")
    await click("Install manually")
    const editor = () => host.querySelector(".ext-editor")!
    const selects = () => editor().querySelectorAll<HTMLSelectElement>("select")
    const install = () =>
      Array.from(editor().querySelectorAll("button")).find((b) => b.textContent === "Install")!
    // Independent local skills do not need a runtime write admission map.
    await change(selects()[1], "local")
    await change(editor().querySelector("input")!, "/fixture/skill")
    expect(install().disabled).toBe(false)
    await change(selects()[0], "mcp")
    await change(editor().querySelector("input")!, "fixture")
    await change(
      editor().querySelector("textarea")!,
      '{"type":"http","url":"https://example.org/mcp"}',
    )
    expect(install().disabled).toBe(true)
    expect(editor().textContent).toContain(
      "This action has not been confirmed for the selected source and scope",
    )
    await click("Install", editor())
    expect(confirm).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
    await click("Cancel")
    // A real successful list from a legacy adapter may omit capabilities.
    await click("Refresh list")
    await click("Install manually")
    await change(selects()[0], "mcp")
    await change(editor().querySelector("input")!, "fixture")
    await change(
      editor().querySelector("textarea")!,
      '{"type":"http","url":"https://example.org/mcp"}',
    )
    expect(install().disabled).toBe(false)
  })

  it("invalidates only install authority after failed refresh until a successful current list", async () => {
    const capability = {
      kind: "mcp",
      scope: "user",
      source: "manual",
      op: "install",
      allowed: true,
    }
    await show([server], undefined, [capability])
    const open = async () => {
      await click("Install manually")
      const editor = host.querySelector(".ext-editor")!
      await change(editor.querySelector("select")!, "mcp")
      await change(editor.querySelector("input")!, "fixture")
      await change(
        editor.querySelector("textarea")!,
        '{"type":"http","url":"https://example.org/mcp"}',
      )
      return editor
    }
    const install = (editor: Element) =>
      Array.from(editor.querySelectorAll("button")).find((b) => b.textContent === "Install")!
    expect(install(await open()).disabled).toBe(false)
    await click("Cancel")
    request.mockRejectedValueOnce(new Error("network"))
    await click("Refresh list")
    const row = host.querySelector("article")!
    expect(row.textContent).toContain("search")
    await click("Actions", row)
    expect(row.querySelector('[data-action="detail"]')).not.toBeNull()
    request.mockResolvedValueOnce({
      items: [{ ...server, latest: "1.5.0" }],
      checkedAt: 1,
      history: [],
      capabilities: [capability],
    })
    await click("Check for updates", row)
    expect(row.textContent).toContain("1.5.0")
    const denied = await open()
    expect(install(denied).disabled).toBe(true)
    expect(denied.textContent).toContain(
      "This action has not been confirmed for the selected source and scope",
    )
    await click("Install", denied)
    expect(confirm).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
    await click("Cancel")
    await click("Refresh list")
    expect(install(await open()).disabled).toBe(false)
  })

  it("does not restore an older allowed install capability after a newer denied list", async () => {
    const allowed = { kind: "mcp", scope: "user", source: "manual", op: "install", allowed: true }
    await show([], undefined, [allowed])
    let finish!: (value: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await act(async () =>
      root.render(
        <form>
          <ExtensionsPanel language="ru" project={project} />
        </form>,
      ),
    )
    request.mockResolvedValueOnce({
      items: [],
      checkedAt: 2,
      history: [],
      capabilities: [{ ...allowed, allowed: false, reason: "lockContract" }],
    })
    await click("Обновить список")
    await act(async () => finish({ items: [], checkedAt: 1, history: [], capabilities: [allowed] }))
    await click("Установить вручную")
    const editor = host.querySelector(".ext-editor")!
    await change(editor.querySelector("select")!, "mcp")
    await change(editor.querySelector("input")!, "fixture")
    await change(
      editor.querySelector("textarea")!,
      '{"type":"http","url":"https://example.org/mcp"}',
    )
    const install = Array.from(editor.querySelectorAll("button")).find(
      (b) => b.textContent === "Установить",
    )!
    expect(install.disabled).toBe(true)
    expect(editor.textContent).toContain(
      "совместимость блокировки записи настроек OMP не подтверждена",
    )
    expect(confirm).not.toHaveBeenCalled()
  })

  it("uses refreshed install capabilities without asking for an OMP version or restarting", async () => {
    const plugin = { kind: "plugin", scope: "user", source: "plugin", op: "install" }
    await show([], undefined, [{ ...plugin, allowed: false, reason: "pluginContract" }])
    const open = async () => {
      await click("Install manually")
      await change(host.querySelector(".ext-editor select")!, "plugin")
      const editor = host.querySelector(".ext-editor")!
      await change(editor.querySelector("input")!, "fixture-plugin")
      return editor
    }
    let editor = await open()
    const install = () =>
      Array.from(editor.querySelectorAll("button")).find((b) => b.textContent === "Install")!
    expect(install().disabled).toBe(true)
    expect(editor.textContent).toContain(
      "safe operation of OMP package management has not been established",
    )
    await click("Cancel")
    request.mockResolvedValueOnce({
      items: [],
      checkedAt: 0,
      history: [],
      capabilities: [{ ...plugin, allowed: true }],
    })
    await click("Refresh list")
    editor = await open()
    expect(install().disabled).toBe(false)
    expect(editor.textContent).not.toContain(
      "safe operation of OMP package management has not been established",
    )
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
  })

  it("coalesces an early proof event and refreshes a focused install draft without replay", async () => {
    let finishInitial!: (result: ExtensionResult) => void
    let finishRefresh!: (result: ExtensionResult) => void
    request
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishInitial = resolve
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishRefresh = resolve
        }),
      )
    await show([])
    expect(listen).toHaveBeenCalledWith("extensions:capability", expect.any(Function))
    expect(request).toHaveBeenCalledTimes(1)
    await capabilityNotice(authorityA, 1)
    await capabilityNotice(authorityA, 1)
    await capabilityNotice(authorityB, 9)
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => finishInitial(capabilityList(authorityA, 0, false, "contractPending")))
    expect(request.mock.calls.map(([r]) => r)).toEqual([
      { op: "list", project },
      { op: "list", project },
    ])
    const editor = await openManualMcp()
    const field = editor.querySelector("textarea")!
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    await act(async () => field.focus())
    host.scrollTop = 42
    const draft = field.value
    expect(installButton(editor).disabled).toBe(true)
    await act(async () => finishRefresh(capabilityList(authorityA, 1, true)))
    expect(host.querySelector(".ext-editor")).toBe(editor)
    expect(editor.querySelector("textarea")).toBe(field)
    expect(field.value).toBe(draft)
    expect(document.activeElement).toBe(field)
    expect(host.scrollTop).toBe(42)
    expect(installButton(editor).disabled).toBe(false)
    await capabilityNotice(authorityA, 1)
    await capabilityNotice(authorityB, 9)
    expect(request).toHaveBeenCalledTimes(2)
    expect(confirm).not.toHaveBeenCalled()
  })

  it("keeps a deferred MCP draft across a runtime replacement and requires fresh confirmation", async () => {
    const version = vi.fn()
    const list = (generation: number, allowed: boolean) => ({
      ...capabilityList(authorityB, generation, allowed, allowed ? undefined : "contractPending"),
      runtimeVersion: "omp/19.8.15",
    })
    request.mockResolvedValueOnce({
      ...capabilityList(authorityA, 2, true),
      runtimeVersion: "omp/19.8.14",
    })
    await act(async () =>
      root.render(<ExtensionsPanel language="en" project={project} onRuntimeVersion={version} />),
    )
    expect(version).toHaveBeenLastCalledWith("omp/19.8.14")
    const editor = await openManualMcp()
    const field = editor.querySelector("textarea")!
    const draft = field.value
    vi.mocked(confirm).mockResolvedValue(true)
    request
      .mockRejectedValueOnce(new Error("mcpInstallDeferred"))
      .mockResolvedValueOnce(list(0, false))
    await click("Install", editor)
    expect(version).toHaveBeenLastCalledWith("omp/19.8.15")
    expect(host.querySelector(".ext-editor")).toBe(editor)
    expect(host.textContent).toContain("Checking compatibility with OMP")
    expect(host.textContent).not.toContain("Refresh the list")
    expect(host.textContent).not.toContain("Confirmed: 0/1")
    expect(installButton(editor).disabled).toBe(true)
    expect(document.activeElement).toBe(field)
    request.mockResolvedValueOnce(list(3, true))
    await capabilityNotice(authorityB, 3)
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "install", "list", "list"])
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe(draft)
    expect(installButton(editor).disabled).toBe(false)
    request
      .mockResolvedValueOnce({ items: [server], history: [], checkedAt: 0 })
      .mockResolvedValueOnce(list(3, true))
    await click("Install", editor)
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.filter(([r]) => r.op === "install").map(([r]) => r)).toEqual([
      expect.objectContaining({ name: "fixture", scope: "user", value: draft }),
      expect.objectContaining({ name: "fixture", scope: "user", value: draft }),
    ])
    expect(host.querySelector(".ext-editor")).toBeNull()
    expect(host.textContent).toContain("Confirmed: 1/1")
  })

  it("lets the user refresh a deferred draft in place when the proof read fails", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 1, true))
    await show([])
    const editor = await openManualMcp()
    const field = editor.querySelector("textarea")!
    const draft = field.value
    vi.mocked(confirm).mockResolvedValue(true)
    request
      .mockRejectedValueOnce(new Error("mcpInstallDeferred"))
      .mockResolvedValueOnce(capabilityList(authorityB, 0, false, "contractPending"))
    await click("Install", editor)
    let reject!: (error: Error) => void
    request.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail
      }),
    )
    await capabilityNotice(authorityB, 1)
    expect(editor.textContent).toContain("Checking compatibility with OMP")
    expect(editor.textContent).not.toContain("Refresh list")
    await act(async () => reject(new Error("busy")))
    expect(installButton(editor).disabled).toBe(true)
    expect(document.activeElement).toBe(field)
    request.mockResolvedValueOnce(capabilityList(authorityB, 1, true))
    await click("Refresh list", editor)
    expect(host.querySelector(".ext-editor")).toBe(editor)
    expect(field.value).toBe(draft)
    expect(installButton(editor).disabled).toBe(false)
    expect(request.mock.calls.map(([r]) => r.op)).toEqual([
      "list",
      "install",
      "list",
      "list",
      "list",
    ])
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it("rechecks a failed OMP lock probe in the same MCP draft without retrying the write", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 1, true))
    await show([])
    const editor = await openManualMcp()
    const field = editor.querySelector("textarea")!
    const draft = field.value
    vi.mocked(confirm).mockResolvedValue(true)
    request
      .mockRejectedValueOnce(new Error("mcpInstallDeferred"))
      .mockResolvedValueOnce(capabilityList(authorityB, 0, false, "contractPending"))
      .mockResolvedValueOnce(capabilityList(authorityB, 1, false, "lockContract"))
    await click("Install", editor)
    await capabilityNotice(authorityB, 1)
    expect(installButton(editor).disabled).toBe(true)
    expect(document.activeElement).toBe(field)
    request.mockResolvedValueOnce(capabilityList(authorityB, 1, false, "contractPending"))
    await click("Refresh list", editor)
    expect(installButton(editor).disabled).toBe(true)
    expect(editor.textContent).not.toContain("Refresh list")
    request.mockResolvedValueOnce(capabilityList(authorityB, 2, true))
    await capabilityNotice(authorityB, 2)
    expect(host.querySelector(".ext-editor")).toBe(editor)
    expect(field.value).toBe(draft)
    expect(installButton(editor).disabled).toBe(false)
    expect(request.mock.calls.filter(([r]) => r.op === "install")).toHaveLength(1)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it("keeps the editor through a failed reload only for a proven preflight refusal", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 1, true))
    await show([])
    const editor = await openManualMcp()
    vi.mocked(confirm).mockResolvedValue(true)
    request
      .mockRejectedValueOnce(new Error("mcpInstallDeferred"))
      .mockRejectedValueOnce(new Error("network"))
    await click("Install", editor)
    expect(host.querySelector(".ext-editor")).toBe(editor)
    expect(installButton(editor).disabled).toBe(true)
    request.mockResolvedValueOnce(capabilityList(authorityB, 2, true))
    await click("Refresh list")
    expect(installButton(editor).disabled).toBe(false)
    request
      .mockRejectedValueOnce(new Error("contractPending"))
      .mockResolvedValueOnce(capabilityList(authorityB, 3, true))
    await click("Install", editor)
    expect(host.querySelector(".ext-editor")).toBeNull()
    expect(host.textContent).toContain("The change was not confirmed")
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it("rejects a stale enabled install click when the proof event invalidates its authority", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 0, true))
    await show([])
    const editor = await openManualMcp()
    const old = installButton(editor)
    expect(old.disabled).toBe(false)
    let finish!: (result: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    // Deliver the notification and a previously enabled DOM activation in
    // the same turn, before React publishes the new disabled state.
    await act(async () => {
      capabilityListeners.at(-1)!.callback({
        event: "extensions:capability",
        id: 1,
        payload: { authority: authorityA, generation: 1 },
      })
      old.click()
    })
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "list"])
    expect(confirm).not.toHaveBeenCalled()
    await act(async () => finish(capabilityList(authorityA, 1, false, "lockContract")))
    expect(installButton(editor).disabled).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([r]) => r.op === "install")).toBe(false)
  })

  it("does not execute or re-confirm an install if proof changes during its confirmation", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 0, true))
    await show([])
    const editor = await openManualMcp()
    let answer!: (accepted: boolean) => void
    vi.mocked(confirm).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await click("Install", editor)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(1)
    request.mockResolvedValueOnce(capabilityList(authorityA, 1, false, "lockContract"))
    await capabilityNotice(authorityA, 1)
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => answer(true))
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "list"])
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(host.querySelector(".ext-editor")).toBe(editor)
    expect(installButton(editor).disabled).toBe(true)
  })

  it("never publishes an older allowed map when a newer completion is already queued", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 0, false, "contractPending"))
    await show([])
    const editor = await openManualMcp()
    const button = installButton(editor)
    expect(button.disabled).toBe(true)
    let finishOld!: (result: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve
      }),
    )
    await act(async () =>
      root.render(
        <form>
          <ExtensionsPanel language="ru" project={project} />
        </form>,
      ),
    )
    await capabilityNotice(authorityA, 2)
    // Observe the actual existing editor button's DOM commit, including a
    // transient enable before the passive silent-refresh effect runs.
    const remove = vi.spyOn(button, "removeAttribute")
    let finishNew!: (result: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finishNew = resolve
      }),
    )
    await act(async () => finishOld(capabilityList(authorityA, 1, true)))
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "list", "list"])
    expect(remove).not.toHaveBeenCalledWith("disabled")
    expect(button.disabled).toBe(true)
    await act(async () => finishNew(capabilityList(authorityA, 2, false, "lockContract")))
    expect(button.disabled).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it("does not use a renewed runtime authority to execute an older confirmation", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 1, true))
    await show([])
    const editor = await openManualMcp()
    let answer!: (accepted: boolean) => void
    vi.mocked(confirm).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await click("Install", editor)
    expect(confirm).toHaveBeenCalledTimes(1)
    // A newer completion arrives while confirmation is outstanding. Two
    // language re-renders settle even the same runtime's newer admission.
    await capabilityNotice(authorityA, 2)
    request.mockResolvedValueOnce(capabilityList(authorityA, 2, true))
    await act(async () =>
      root.render(
        <form>
          <ExtensionsPanel language="ru" project={project} />
        </form>,
      ),
    )
    request.mockResolvedValueOnce(capabilityList(authorityA, 2, true))
    await act(async () =>
      root.render(
        <form>
          <ExtensionsPanel language="en" project={project} />
        </form>,
      ),
    )
    expect(installButton(editor).disabled).toBe(false)
    await act(async () => answer(true))
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "list", "list"])
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(host.querySelector(".ext-editor")).toBe(editor)
  })

  it("does not refresh an early completion already included in the initial response", async () => {
    let finish!: (result: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await show([])
    await capabilityNotice(authorityA, 3)
    await act(async () => finish(capabilityList(authorityA, 3, true)))
    await capabilityNotice(authorityA, 2)
    await capabilityNotice(authorityA, 3)
    expect(request).toHaveBeenCalledTimes(1)
    expect(installButton(await openManualMcp()).disabled).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
  })

  it("does not let a delayed silent list overtake a newer explicit refresh", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 0, false, "contractPending"))
    await show([])
    let finishOld!: (result: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve
      }),
    )
    await capabilityNotice(authorityA, 1)
    expect(request).toHaveBeenCalledTimes(2)
    request.mockResolvedValueOnce(capabilityList(authorityA, 2, false, "lockContract"))
    await click("Refresh list")
    expect(request).toHaveBeenCalledTimes(2)
    await act(async () => finishOld(capabilityList(authorityA, 1, true)))
    expect(request).toHaveBeenCalledTimes(3)
    const editor = await openManualMcp()
    expect(installButton(editor).disabled).toBe(true)
    expect(editor.textContent).toContain("configuration-write lock has not been established")
    await capabilityNotice(authorityA, 1)
    await capabilityNotice(authorityA, 2)
    expect(request).toHaveBeenCalledTimes(3)
    expect(confirm).not.toHaveBeenCalled()
  })

  it("defers a proof refresh during foreground work and preserves row feedback", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 0, false, "contractPending", [server]))
    await show([server])
    await click("Actions")
    let finishCheck!: (result: ExtensionResult) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCheck = resolve
      }),
    )
    await click("Check for updates")
    await capabilityNotice(authorityA, 1)
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "check"])
    request.mockResolvedValueOnce(
      capabilityList(authorityA, 1, false, "lockContract", [{ ...server, latest: "1.5.0" }]),
    )
    await act(async () =>
      finishCheck({ items: [{ ...server, latest: "1.5.0" }], checkedAt: 1, history: [] }),
    )
    expect(request.mock.calls.map(([r]) => r.op)).toEqual(["list", "check", "list"])
    expect(host.querySelector("article .ext-feedback-inline [role=status]")?.textContent).toContain(
      "Completed: 1/1",
    )
    const editor = await openManualMcp()
    expect(editor.textContent).toContain("configuration-write lock has not been established")
    expect(installButton(editor).disabled).toBe(true)
    await capabilityNotice(authorityA, 1)
    expect(request).toHaveBeenCalledTimes(3)
    expect(confirm).not.toHaveBeenCalled()
  })

  it("ignores another authority and disposed project listener, then refreshes only the current project", async () => {
    request.mockResolvedValueOnce(capabilityList(authorityA, 0, false, "contractPending"))
    await show([])
    const first = capabilityListeners[0]
    await capabilityNotice(authorityB, 1)
    await capabilityNotice("not-an-authority", 2)
    expect(request).toHaveBeenCalledTimes(1)
    const otherProject = "/work/other"
    request.mockResolvedValueOnce(capabilityList(authorityB, 0, false, "contractPending"))
    await act(async () =>
      root.render(
        <form>
          <ExtensionsPanel language="en" project={otherProject} />
        </form>,
      ),
    )
    expect(first.unlisten).toHaveBeenCalledTimes(1)
    await capabilityNotice(authorityA, 1, first)
    await capabilityNotice(authorityA, 1)
    expect(request.mock.calls.map(([r]) => r)).toEqual([
      { op: "list", project },
      { op: "list", project: otherProject },
    ])
    request.mockResolvedValueOnce(capabilityList(authorityB, 1, true))
    await capabilityNotice(authorityB, 1)
    expect(request).toHaveBeenLastCalledWith({ op: "list", project: otherProject })
    expect(request).toHaveBeenCalledTimes(3)
    const second = capabilityListeners.at(-1)!
    await act(async () => root.unmount())
    expect(second.unlisten).toHaveBeenCalledTimes(1)
    await capabilityNotice(authorityB, 2, second)
    expect(request).toHaveBeenCalledTimes(3)
    expect(confirm).not.toHaveBeenCalled()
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
