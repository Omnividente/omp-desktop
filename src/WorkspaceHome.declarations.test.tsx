/** @vitest-environment jsdom */
import { act, type ComponentProps } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { WorkspaceHome } from "./WorkspaceHome"

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock("./api", async (original) => ({
  ...(await original<object>()),
  readProjectLaunchDeclaration: read,
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const container = document.createElement("div")
const launch = vi.fn()
let root = createRoot(container)
afterEach(() => {
  act(() => root.unmount())
  root = createRoot(container)
  read.mockReset()
  launch.mockReset()
})
function home(
  id: string,
  pinned = true,
  directoryMissing = false,
  lang: "en" | "ru" | "zh" = "en",
  settings?: ComponentProps<typeof WorkspaceHome>["plainNewSettings"],
) {
  const props: ComponentProps<typeof WorkspaceHome> = {
    workspace: {
      key: id,
      path: "/synthetic/" + id,
      name: id,
      pinned,
      directoryMissing,
      sessionCount: 0,
      lastActive: 0,
    },
    runtime: {
      platform: "linux",
      arch: "x64",
      language: lang,
      ompAvailable: true,
      ompExecutable: "omp",
      ompVersion: null,
      sessionRoot: "/synthetic",
    },
    launching: null,
    lang,
    primaryActionRef: { current: null },
    sessions: [],
    selectedSession: null,
    onLaunch: launch,
    onError: vi.fn(),
    onOpenFolder: vi.fn(),
    onReadTranscript: vi.fn(),
    onReveal: vi.fn(),
  }
  return <WorkspaceHome {...props} plainNewSettings={settings} />
}
function fields(selector: string | null, level: string | null) {
  const field = (value: string | null) =>
    value === null ? { state: "unset" } : { state: "literal", value }
  return { modelSelector: field(selector), defaultThinkingLevel: field(level) }
}
function deferred() {
  let resolve!: (v: object) => void
  const promise = new Promise<object>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const preview = () => container.querySelector(".workspace-launch-declaration")?.textContent ?? ""

it.each(["en", "ru", "zh"] as const)(
  "shows exactly the separate fields at ordinary New in %s without injecting launch overrides",
  async (lang) => {
    read.mockResolvedValue(fields("example/router:high", "low"))
    await act(async () => root.render(home("one", true, false, lang)))
    expect(read).toHaveBeenCalledExactlyOnceWith("/synthetic/one", "one")
    expect(preview()).toContain(".omp/config.yml")
    expect(preview()).toContain("example/router:high")
    expect(preview()).toContain("low")
    expect(preview()).toContain(
      {
        en: "OMP selects the active settings at startup.",
        ru: "При запуске параметры выбирает OMP.",
        zh: "启动时由 OMP 决定实际设置。",
      }[lang],
    )
    expect(launch).not.toHaveBeenCalled()
    act(() => container.querySelector<HTMLButtonElement>(".workspace-new")!.click())
    expect(launch).toHaveBeenCalledExactlyOnceWith()
  },
)

it.each([
  ["en", "Last read from OMP settings", "Not specified"],
  ["ru", "При последнем чтении настроек OMP", "Не указано"],
  ["zh", "上次读取的 OMP 设置", "未指定"],
] as const)(
  "keeps the plain New settings preview separate from project data (%s)",
  async (lang, source, empty) => {
    const selector = "@slow:persistent,provider/other:high"
    const role = {
      role: "default",
      selector,
      model: null,
      available: false,
      status: "runtime",
      detail: null,
    }
    const settings = { roles: [role], defaultThinkingLevel: "low" }
    read.mockResolvedValue(fields("project/only", "high"))
    await act(async () => root.render(home("one", true, false, lang, settings)))
    const button = container.querySelector<HTMLButtonElement>(".workspace-new")!
    const row = () => container.querySelector<HTMLElement>(".workspace-launch-settings")!
    const project = container.querySelector<HTMLElement>(".workspace-launch-declaration")!
    expect(button.getAttribute("aria-describedby")?.split(" ")).toEqual([row().id, project.id])
    expect(row().firstElementChild?.textContent).toBe(source)
    expect([...row().querySelectorAll("code")].map((code) => code.textContent)).toEqual([
      selector,
      "low",
    ])
    expect(row().textContent).not.toContain("project/only")
    expect(project.textContent).toContain("project/only")
    expect(project.textContent).not.toContain(selector)
    act(() => button.click())
    expect(launch).toHaveBeenCalledExactlyOnceWith()
    await act(async () =>
      root.render(home("one", false, false, lang, { roles: [], defaultThinkingLevel: null })),
    )
    expect(row().firstElementChild?.textContent).toBe(source)
    expect(row().textContent!.split(empty)).toHaveLength(3)
    expect(row().querySelector("code")).toBeNull()
    expect(button.getAttribute("aria-describedby")).toBe(row().id)
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => root.render(home("one", false, true, lang, settings)))
    expect(row()).toBeNull()
  },
)

it("shows an unknown literal without resolving it, but never expands an unbounded or unsafe value", async () => {
  const render = (selector: string) =>
    act(async () =>
      root.render(
        home("one", false, false, "en", {
          roles: [
            {
              role: "default",
              selector,
              model: null,
              available: false,
              status: "missing",
              detail: null,
            },
          ],
          defaultThinkingLevel: "future-level",
        }),
      ),
    )
  const row = () => container.querySelector(".workspace-launch-settings")!
  const long = "provider/" + "a".repeat(220)
  await render(long)
  expect(row().querySelector("code")?.textContent).toBe(long)
  for (const unsafe of ["x".repeat(257), "fake\u202econtrol", "a\nb"]) {
    await render(unsafe)
    expect(row().textContent).toContain("Cannot preview this value")
    expect(row().textContent).not.toContain(unsafe)
    expect(row().textContent).toContain("future-level")
  }
  expect(read).not.toHaveBeenCalled()
})

it("discards stale A after B and a second A, never substituting a cached pair while loading", async () => {
  const a = deferred(),
    b = deferred(),
    a2 = deferred()
  read.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(a2.promise)
  await act(async () => root.render(home("A")))
  await act(async () => root.render(home("B")))
  await act(async () => root.render(home("A")))
  await act(async () => {
    b.resolve(fields("B/wrong", "max"))
    a.resolve(fields("A/old", "high"))
  })
  expect(preview()).not.toMatch(/B\/wrong|A\/old|max|high/)
  await act(async () => a2.resolve(fields("A/current", null)))
  expect(preview()).toContain("A/current")
  expect(preview()).toContain("Not set in this file")
})

it("refreshes on refocus: clears previous data while pending, never presents an unreadable file as an empty setting", async () => {
  const next = deferred()
  read
    .mockResolvedValueOnce(fields("A/first", "auto"))
    .mockReturnValueOnce(next.promise)
    .mockRejectedValueOnce(new Error("synthetic: never show raw error"))
  await act(async () => root.render(home("A")))
  expect(preview()).toContain("auto")
  await act(async () => {
    window.dispatchEvent(new Event("focus"))
  })
  expect(preview()).not.toContain("A/first")
  await act(async () => next.resolve(fields(null, "low")))
  expect(preview()).toContain("low")
  await act(async () => {
    window.dispatchEvent(new Event("focus"))
  })
  expect(preview()).toContain("Could not verify")
  expect(preview()).not.toMatch(/Not set in this file|low|synthetic:/)
  act(() => container.querySelector<HTMLButtonElement>(".workspace-new")!.click())
  expect(launch).toHaveBeenCalledExactlyOnceWith()
})

it("scans neither history-only nor missing workspaces, clearing an already visible project declaration", async () => {
  read.mockResolvedValue(fields("A/first", "auto"))
  await act(async () => root.render(home("A")))
  expect(preview()).toContain("A/first")
  await act(async () => root.render(home("A", false)))
  expect(preview()).toBe("")
  await act(async () => root.render(home("other", true, true)))
  expect(preview()).toBe("")
  expect(read).toHaveBeenCalledTimes(1)
})

it("distinguishes a missing file from a file read successfully with no declarations", async () => {
  read.mockResolvedValueOnce(null).mockResolvedValueOnce(fields(null, null))
  await act(async () => root.render(home("A")))
  expect(preview()).toContain("No project file at")
  expect(preview()).not.toContain("Read from")
  await act(async () => root.render(home("B")))
  expect(preview()).toContain("Read from")
  expect(preview()).toContain("No model or reasoning level set in this file.")
})

it.each(["en", "ru", "zh"] as const)(
  "distinguishes an unsupported field from an unreadable file and preserves its sibling (%s)",
  async (lang) => {
    const unknown = { state: "unsupported" }
    const literal = (value: string) => ({ state: "literal", value })
    const note = {
      en: "Cannot preview this value",
      ru: "Не удалось показать это значение",
      zh: "无法预览此值",
    }[lang]
    read
      .mockResolvedValueOnce({ modelSelector: unknown, defaultThinkingLevel: literal("low") })
      .mockResolvedValueOnce({ modelSelector: literal("@slow"), defaultThinkingLevel: unknown })
      .mockResolvedValueOnce({
        modelSelector: literal("p/first,p/second"),
        defaultThinkingLevel: literal("low"),
      })
    await act(async () => root.render(home("A", true, false, lang)))
    expect(preview()).toContain(note)
    expect(preview()).toContain("low")
    await act(async () => root.render(home("B", true, false, lang)))
    expect(preview()).toContain("@slow")
    expect(preview()).toContain(note)
    await act(async () => root.render(home("C", true, false, lang)))
    expect(preview()).toContain("p/first,p/second")
    expect(preview()).toContain("low")
    expect(preview()).not.toContain(note)
    act(() => container.querySelector<HTMLButtonElement>(".workspace-new")!.click())
    expect(launch).toHaveBeenCalledExactlyOnceWith()
  },
)

it.each([
  ["swapped model and effort", fields("low", "p/model")],
  ["unknown effort", fields("p/model", "not-a-level")],
  ["empty list member", fields("p/a,,p/b", "high")],
  ["undefined", undefined],
  ["bare array", []],
  ["missing field", { modelSelector: { state: "unset" } }],
  ["null field", { modelSelector: null, defaultThinkingLevel: { state: "unset" } }],
  [
    "unknown field tag",
    { modelSelector: { state: "unknown" }, defaultThinkingLevel: { state: "unset" } },
  ],
  [
    "missing literal",
    { modelSelector: { state: "literal" }, defaultThinkingLevel: { state: "unset" } },
  ],
  [
    "object literal",
    {
      modelSelector: { state: "literal", value: { raw: "never show" } },
      defaultThinkingLevel: { state: "unset" },
    },
  ],
  [
    "ambiguous unset",
    {
      modelSelector: { state: "unset", value: "never show" },
      defaultThinkingLevel: { state: "unset" },
    },
  ],
  [
    "oversized literal",
    {
      modelSelector: { state: "literal", value: "p/" + "a".repeat(256) },
      defaultThinkingLevel: { state: "unset" },
    },
  ],
  [
    "control character",
    {
      modelSelector: { state: "literal", value: "p/never\nshow" },
      defaultThinkingLevel: { state: "unset" },
    },
  ],
] as const)("keeps ordinary New usable after a malformed preview reply (%s)", async (_, reply) => {
  read.mockResolvedValueOnce(fields("old/model", "medium")).mockResolvedValueOnce(reply)
  await act(async () => root.render(home("one")))
  expect(preview()).toContain("old/model")
  await act(async () => {
    window.dispatchEvent(new Event("focus"))
  })
  expect(preview()).toContain("Could not verify")
  expect(preview()).not.toMatch(/Read from|No project file|Not set|old\/model|never show|medium/)
  expect(launch).not.toHaveBeenCalled()
  act(() => container.querySelector<HTMLButtonElement>(".workspace-new")!.click())
  expect(launch).toHaveBeenCalledExactlyOnceWith()
})

it("accepts every declared effort and preserves Rust-supported selector spellings literally", async () => {
  const examples = [
    ["@slow:xhigh", "off"],
    ["  *  ", "minimal"],
    ["@custom_1.keep-this", "low"],
    ["ABC/Ab_C.D-E:High", "medium"],
    ["  @slow, p/family/sub:low , *  ", "high"],
    ["p/a,p/b", "xhigh"],
    ["p/" + "a".repeat(254), "max"],
    ["provider-1/nested/model:literal", "persistent"],
    ["@default", "auto"],
  ]
  for (const [selector, level] of examples) {
    read.mockResolvedValueOnce(fields(selector, level))
    await act(async () => root.render(home(level)))
    expect(preview()).toContain("Read from")
    expect(preview()).toContain(selector)
    expect(preview()).toContain(level)
  }
  expect(launch).not.toHaveBeenCalled()
})
