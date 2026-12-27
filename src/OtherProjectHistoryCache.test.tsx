/** @vitest-environment jsdom */
import { act, startTransition, StrictMode, Suspense, useState } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import { OtherProjectHistory } from "./OtherProjectHistory"
import {
  OtherProjectHistorySearchContext,
  OtherProjectHistorySearchRunner,
} from "./otherProjectHistoryModel"
import type { Lang } from "./i18n"
import type { SessionSummary, WorkspaceSummary } from "./types"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test("active cache follows the actual Home search lifecycle in StrictMode, without reading history", async () => {
  const workspaces: WorkspaceSummary[] = ["a", "b"].map((key) => ({
    key,
    path: "/projects/" + key,
    name: "Project " + key,
    sessionCount: 1,
    lastActive: 0,
    pinned: false,
  }))
  const sessions: SessionSummary[] = workspaces.map((workspace, i) => ({
    id: "id-" + i,
    title: "Same title " + i,
    pinnedTitle: null,
    cwd: workspace.path,
    projectKey: workspace.key,
    filePath: "/store/" + i + ".jsonl",
    parentSessionPath: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const props = {
    sessions,
    workspaces,
    projectKey: "current",
    lang: "en" as Lang,
    platform: "linux",
    onRead: vi.fn(),
  }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  let current: OtherProjectHistorySearchContext | undefined
  const rememberContext = (context: OtherProjectHistorySearchContext) => {
    current = context
  }
  const fold = OtherProjectHistorySearchContext.prototype.fold
  const spy = vi
    .spyOn(OtherProjectHistorySearchContext.prototype, "fold")
    .mockImplementation(function (this: OtherProjectHistorySearchContext, value, locale) {
      rememberContext(this)
      return fold.call(this, value, locale)
    })
  const render = async (next = props) => {
    await act(async () =>
      root.render(
        <StrictMode>
          <OtherProjectHistory {...next} />
        </StrictMode>,
      ),
    )
  }
  const section = () => container.querySelector<HTMLDetailsElement>(".other-project-history")!
  const input = () => section().querySelector<HTMLInputElement>("input")!
  const toggle = async (open: boolean) => {
    await act(async () => {
      section().open = open
      section().dispatchEvent(new Event("toggle", { bubbles: true }))
    })
  }
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        value,
      )
      input().dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const released = (ctx: OtherProjectHistorySearchContext) => {
    const retained = ctx as unknown as {
      scope: unknown
      folds: Map<string, string>
      units: number
      eligible: unknown[]
    }
    expect(retained.scope).toBeNull()
    expect(retained.folds.size).toBe(0)
    expect(retained.units).toBe(0)
    expect(retained.eligible).toHaveLength(0)
  }
  let unmounted = false
  try {
    await render()
    expect(section().open).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    await toggle(true)
    await type("sam")
    // The first active render is still speculative until its layout effect.
    expect(spy).not.toHaveBeenCalled()
    await type("same")
    expect(current).toBeDefined()
    let active = current!
    await type("same title")
    expect(current).toBe(active)
    expect(section().querySelectorAll(".recent-resume")).toHaveLength(2)
    await act(async () => section().querySelector<HTMLButtonElement>(".search-box button")!.click())
    released(active)
    expect(document.activeElement).toBe(input())
    for (const q of ["/store/0.jsonl", "x".repeat(4097)]) {
      await type("sam")
      await type("same")
      active = current!
      await type(q)
      released(active)
    }
    await type("sam")
    await type("same")
    active = current!
    await toggle(false)
    released(active)
    await toggle(true)
    // Reopening the exact same query reuses its bounded result without
    // rebuilding the retired fuzzy context until a new query is typed.
    expect(current).toBe(active)
    released(active)
    await type("same tit")
    expect(current).not.toBe(active)
    active = current!
    const changed = [{ ...sessions[0], title: "Same title updated" }, sessions[1]]
    await render({ ...props, sessions: changed })
    released(active)
    expect(section().textContent).toContain("Same title updated")
    expect(current).toBe(active)
    await type("same title")
    expect(current).not.toBe(active)
    active = current!
    await render({ ...props, sessions: changed, projectKey: "a" })
    released(active)
    expect(section().querySelectorAll(".recent-resume")).toHaveLength(1)
    expect(current).toBe(active)
    await type("same")
    expect(current).not.toBe(active)
    active = current!
    await render({ ...props, sessions: changed, projectKey: "a", lang: "ru", platform: "windows" })
    released(active)
    expect(current).toBe(active)
    await type("sam")
    expect(current).not.toBe(active)
    active = current!
    await render({
      ...props,
      sessions: changed,
      projectKey: "a",
      lang: "ru",
      platform: "windows",
      workspaces: [...workspaces],
    })
    released(active)
    expect(current).toBe(active)
    await type("same tit")
    expect(current).not.toBe(active)
    active = current!
    expect(props.onRead).not.toHaveBeenCalled()
    await act(async () => root.unmount())
    unmounted = true
    released(active)
  } finally {
    if (!unmounted) await act(async () => root.unmount())
    spy.mockRestore()
    container.remove()
  }
})

test("closing and reopening a nonmatch in a 20,000-session search does not rescan metadata", async () => {
  const workspace: WorkspaceSummary = {
    key: "other",
    path: "/projects/other",
    name: "Other project",
    sessionCount: 20_000,
    lastActive: 0,
    pinned: false,
  }
  const workspaces = [workspace]
  const sessions: SessionSummary[] = Array.from({ length: 20_000 }, (_, i) => ({
    id: "session-" + i,
    title: "Synthetic history " + i,
    pinnedTitle: null,
    cwd: workspace.path,
    projectKey: workspace.key,
    filePath: "/store/" + i + ".jsonl",
    parentSessionPath: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: 20_000 - i,
    model: "provider/model",
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const onRead = vi.fn()
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const section = () => container.querySelector<HTMLDetailsElement>(".other-project-history")!
  const input = () => section().querySelector<HTMLInputElement>("input")!
  const toggle = async (open: boolean) => {
    await act(async () => {
      section().open = open
      section().dispatchEvent(new Event("toggle", { bubbles: true }))
    })
  }
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        value,
      )
      input().dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <OtherProjectHistory
            sessions={sessions}
            workspaces={workspaces}
            projectKey="current"
            lang="en"
            platform="linux"
            onRead={onRead}
          />
        </StrictMode>,
      ),
    )
    await toggle(true)
    await type("no hit")
    await type("no hits")
    const status = section().querySelector('[role="status"]')?.textContent
    expect(status).toBeTruthy()
    expect(section().querySelectorAll(".recent-resume")).toHaveLength(0)
    // Bound the regression by operations, not wall-clock timing. The initial
    // search finished before installing the spies.
    const normalize = vi.spyOn(String.prototype, "normalize")
    const lower = vi.spyOn(String.prototype, "toLocaleLowerCase")
    try {
      await toggle(false)
      expect(normalize).not.toHaveBeenCalled()
      expect(lower).not.toHaveBeenCalled()
      await toggle(true)
      expect(normalize).not.toHaveBeenCalled()
      expect(lower).not.toHaveBeenCalled()
    } finally {
      normalize.mockRestore()
      lower.mockRestore()
    }
    expect(input().value).toBe("no hits")
    expect(section().querySelector('[role="status"]')?.textContent).toBe(status)
    expect(section().querySelectorAll(".recent-resume")).toHaveLength(0)
    await type("Synthetic history")
    expect(section().querySelectorAll(".recent-resume")).toHaveLength(8)
    expect(onRead).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test("suspended active render while committed collapsed neither retains an index nor changes the committed result", async () => {
  const workspace: WorkspaceSummary = {
    key: "other",
    path: "/other",
    name: "Other",
    sessionCount: 100,
    lastActive: 1,
    pinned: false,
  }
  const sessions: SessionSummary[] = Array.from({ length: 100 }, (_, i) => ({
    id: "id-" + i,
    title: "ordinary-" + i,
    pinnedTitle: null,
    cwd: workspace.path,
    projectKey: workspace.key,
    filePath: "/store/" + i + ".jsonl",
    parentSessionPath: null,
    createdAt: "2026-01-01",
    updatedAt: 100 - i,
    model: "model-" + i,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const props = {
    sessions,
    workspaces: [workspace],
    projectKey: "current",
    lang: "en" as const,
    platform: "linux",
    onRead: vi.fn(),
  }
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  let setBlock: ((value: boolean) => void) | null = null
  const blocker = new Promise<never>(() => {
    /* intentionally pending */
  })
  function Gate({ blocked }: { blocked: boolean }) {
    if (blocked) throw blocker
    return <span id="ready">committed</span>
  }
  function App() {
    const [blocked, setBlocked] = useState(false)
    setBlock = setBlocked
    return (
      <Suspense fallback={<span id="fallback">loading</span>}>
        <OtherProjectHistory {...props} />
        <Gate blocked={blocked} />
      </Suspense>
    )
  }
  type RunnerState = {
    committedActive: boolean
    last: { query: string; result: unknown } | null
    context: { folds: Map<string, string>; eligible: unknown[] } | null
  }
  const state = (runner: OtherProjectHistorySearchRunner) => runner as unknown as RunnerState
  let runner: OtherProjectHistorySearchRunner | undefined
  const observations: Array<{
    query: string
    active: boolean
    committedActive: boolean
    last: string | null
    folds: number
  }> = []
  const observe = (instance: OtherProjectHistorySearchRunner, query: string, active: boolean) => {
    runner = instance
    const s = state(instance)
    observations.push({
      query,
      active,
      committedActive: s.committedActive,
      last: s.last?.query ?? null,
      folds: s.context?.folds.size ?? 0,
    })
  }
  const lookup = OtherProjectHistorySearchRunner.prototype.lookup
  const spy = vi
    .spyOn(OtherProjectHistorySearchRunner.prototype, "lookup")
    .mockImplementation(function (this: OtherProjectHistorySearchRunner, ...args) {
      const result = lookup.apply(this, args)
      observe(this, args[3], args[6])
      return result
    })
  const type = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
  const toggle = (detail: HTMLDetailsElement, open: boolean) => {
    detail.open = open
    detail.dispatchEvent(new Event("toggle", { bubbles: true }))
  }
  // Controlled test only: use the actual component event handlers at a
  // transition priority which DOM discrete events normally override.
  function reactProps<T>(element: Element): T {
    const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"))
    if (!key) throw Error("missing React event handlers")
    return (element as unknown as Record<string, T>)[key]
  }
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    )
    const detail = host.querySelector("details")!
    const input = host.querySelector("input")!
    await act(async () => toggle(detail, true))
    await act(async () => type(input, "old"))
    await act(async () => type(input, "old missing"))
    expect(state(runner!).context?.folds.size).toBeGreaterThan(0)
    await act(async () => toggle(detail, false))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(detail.open).toBe(false)
    expect(state(runner!).context).toBeNull()
    expect(state(runner!).committedActive).toBe(false)
    expect(state(runner!).last?.query).toBe("old missing")
    expect(host.querySelector("#ready")).not.toBeNull()
    observations.length = 0
    await act(async () => {
      startTransition(() => {
        reactProps<{ onToggle: (event: { currentTarget: { open: boolean } }) => void }>(
          detail,
        ).onToggle({ currentTarget: { open: true } })
        reactProps<{ onChange: (event: { target: { value: string } }) => void }>(input).onChange({
          target: { value: "new missing" },
        })
        setBlock!(true)
      })
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const speculative = observations.filter((item) => item.query === "new missing" && item.active)
    expect(speculative.length).toBeGreaterThan(0)
    expect(
      speculative.every(
        (item) => item.folds === 0 && !item.committedActive && item.last === "old missing",
      ),
    ).toBe(true)
    expect(host.querySelector("#ready")).not.toBeNull()
    expect(detail.open).toBe(false)
    expect(input.value).toBe("old missing")
    expect(state(runner!).context).toBeNull()
    expect(state(runner!).last?.query).toBe("old missing")
    await act(async () => {
      toggle(detail, false)
      setBlock!(false)
    })
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(detail.open).toBe(false)
    expect(input.value).toBe("new missing")
    expect(state(runner!).context).toBeNull()
    expect(state(runner!).committedActive).toBe(false)
    expect(state(runner!).last?.query).toBe("new missing")
    expect(props.onRead).not.toHaveBeenCalled()
    // Opening the exact committed query is cheap; only the next real query
    // can start an index while the view is committed open.
    await act(async () => toggle(detail, true))
    expect(state(runner!).context).toBeNull()
    await act(async () => type(input, "ordinary"))
    expect(state(runner!).context?.folds.size).toBeGreaterThan(0)
  } finally {
    spy.mockRestore()
    await act(async () => root.unmount())
    host.remove()
  }
})
