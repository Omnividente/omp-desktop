/** @vitest-environment jsdom */

import { act, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SessionRow } from "./SessionRow"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("focused session title disclosure", () => {
  let container: HTMLDivElement
  let root: Root
  let props: ComponentProps<typeof SessionRow>
  const row = () => container.querySelector<HTMLDivElement>(".session-select")!
  const tooltip = () => document.querySelector('[role="tooltip"]')
  const keydown = (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    })
    act(() => row().dispatchEvent(event))
    return event
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    props = {
      actionsDisabled: false,
      busy: false,
      childrenExpanded: false,
      deleting: false,
      depth: 0,
      hasChildren: false,
      lang: "en",
      launchDisabled: false,
      onDelete: vi.fn(),
      onDoubleLaunch: vi.fn(),
      onKeySelect: vi.fn(),
      onLaunch: vi.fn(),
      onRenameChange: vi.fn(),
      onRenameKeyDown: vi.fn(),
      onSelect: vi.fn(),
      onStartRename: vi.fn(),
      onSubmitRename: vi.fn(),
      onToggleChildren: vi.fn(),
      onToggleTitlePin: vi.fn(),
      onTranscript: vi.fn(),
      renameValue: "",
      renaming: false,
      selected: true,
      session: {
        id: "synthetic-session",
        title: "A long synthetic session title — 日本語",
        pinnedTitle: null,
        cwd: "/synthetic/project",
        projectKey: "/synthetic/project",
        filePath: "/synthetic/session.jsonl",
        parentSessionPath: null,
        createdAt: "2026-11-11T00:00:00.000Z",
        updatedAt: 1,
        model: null,
        thinkingLevel: null,
        configuredThinkingLevel: null,
        source: "omp",
        hasMessages: true,
        primaryProviderPinned: false,
      },
      sessionOpen: false,
      sessionRunning: false,
      sessionThinking: false,
    }
    act(() => root.render(<SessionRow {...props} />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it.each([
    { pinned: true, copy: true, running: true },
    { pinned: true, copy: false, running: false },
    { pinned: false, copy: true, running: true },
    { pinned: false, copy: false, running: false },
  ])(
    "reserves metadata space for visible session actions: %o",
    async ({ pinned, copy, running }) => {
      // Match the built stylesheet order. jsdom computes the cascade, not physical layout.
      const { readFileSync } = await vi.importActual<{
        readFileSync(path: string, encoding: "utf8"): string
      }>("node:fs")
      const style = document.createElement("style")
      style.textContent = ["src/WorkspaceNavigation.css", "src/App.css"]
        .map((path) => readFileSync(path, "utf8"))
        .join("\n")
      document.head.append(style)
      try {
        const fixture = {
          ...props,
          session: { ...props.session, pinnedTitle: pinned ? props.session.title : null },
          sessionOpen: running,
          sessionRunning: running,
          onCopyToWorkspace: copy ? vi.fn() : undefined,
        }
        const render = (selected: boolean) =>
          act(() => root.render(<SessionRow {...fixture} selected={selected} />))
        render(false)
        const actions = container.querySelector<HTMLElement>(".workspace-session-actions")!
        const buttons = Array.from(actions.querySelectorAll("button"))
        const metadata = row().querySelector("small")!
        const checkActions = (visible: number) => {
          let width = 0
          for (const [index, button] of buttons.entries()) {
            const css = getComputedStyle(button)
            const shown = index >= buttons.length - visible
            expect(css.pointerEvents).toBe(shown ? "auto" : "none")
            expect(Number(css.opacity) > 0).toBe(shown)
            if (button.disabled) expect(Number(css.opacity)).toBeLessThan(1)
            if (!shown) expect(css.transitionProperty).not.toMatch(/\b(opacity|all)\b/)
            if (shown) width += Number.parseFloat(css.width)
          }
          expect(Number.parseFloat(getComputedStyle(metadata).marginInlineEnd)).toBe(width + 2)
        }

        checkActions(pinned ? 3 : 2)
        expect(getComputedStyle(actions).pointerEvents).toBe("none")
        act(() => buttons[0].focus())
        expect(document.activeElement).toBe(buttons[0])
        checkActions(buttons.length)
        act(() => buttons[0].blur())
        checkActions(pinned ? 3 : 2)
        render(true)
        checkActions(buttons.length)
      } finally {
        style.remove()
      }
    },
  )

  it.each(["ru", "en"] as const)("dismisses Escape without moving the %s row focus", (lang) => {
    props = { ...props, lang }
    const parentKey = vi.fn()
    act(() =>
      root.render(
        <div onKeyDown={parentKey}>
          <SessionRow {...props} />
        </div>,
      ),
    )
    act(() => row().focus())
    expect(tooltip()?.textContent).toBe(props.session.title)
    expect(row().getAttribute("aria-describedby")).toBe(tooltip()?.id)

    const event = keydown("Escape")

    expect(tooltip()).toBeNull()
    expect(row().hasAttribute("aria-describedby")).toBe(false)
    expect(document.activeElement).toBe(row())
    expect(row().getAttribute("aria-pressed")).toBe("true")
    expect(event.defaultPrevented).toBe(true)
    expect(parentKey).not.toHaveBeenCalled()
    expect(props.onKeySelect).not.toHaveBeenCalled()
    expect(props.onSelect).not.toHaveBeenCalled()
    expect(props.onLaunch).not.toHaveBeenCalled()
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves an IME-marked Escape untouched: %j",
    (options) => {
      act(() => row().focus())
      const event = keydown("Escape", options)
      expect(tooltip()?.textContent).toBe(props.session.title)
      expect(event.defaultPrevented).toBe(false)
      expect(props.onKeySelect).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(row())
    },
  )

  it("does not claim an already handled Escape", () => {
    act(() => row().focus())
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    })
    event.preventDefault()
    act(() => row().dispatchEvent(event))
    expect(tooltip()).not.toBeNull()
    expect(props.onKeySelect).toHaveBeenCalledTimes(1)
  })

  it.each(["Enter", " ", "Tab", "ArrowDown"])("preserves the %j selection handler", (key) => {
    act(() => row().focus())
    const event = keydown(key)
    expect(props.onKeySelect).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(false)
    expect(tooltip()).not.toBeNull()
  })

  it("forwards subsequent Escape when the popup is already hidden", () => {
    act(() => row().focus())
    keydown("Escape")
    const event = keydown("Escape")
    expect(event.defaultPrevented).toBe(false)
    expect(props.onKeySelect).toHaveBeenCalledTimes(1)
    expect(tooltip()).toBeNull()
  })

  it("keeps dismissal across rerenders and allows a later focus to reopen", () => {
    act(() => row().focus())
    keydown("Escape")
    act(() => root.render(<SessionRow {...props} selected={false} />))
    expect(tooltip()).toBeNull()
    act(() => row().blur())
    act(() => row().focus())
    expect(tooltip()?.textContent).toBe(props.session.title)
  })

  it("preserves hover disclosure after keyboard dismissal", () => {
    act(() => row().focus())
    keydown("Escape")
    act(() => row().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })))
    expect(tooltip()?.textContent).toBe(props.session.title)
  })

  it.each([
    ["ru", "Сохранённая модель", "Модель текущей сессии", "Модель не подтверждена"],
    ["en", "Saved model", "Current session model", "Model not confirmed"],
    ["zh", "已保存模型", "当前会话模型", "尚未确认模型"],
  ] as const)(
    "discloses a clipped %s model on focus without repeating the row name",
    (lang, saved, live, unknown) => {
      const render = (currentModel?: string, modelIsLive = false) =>
        act(() =>
          root.render(
            <SessionRow
              {...props}
              lang={lang}
              session={{ ...props.session, model: "test/old", selectionTruncated: true }}
              sessionOpen
              sessionRunning
              currentModel={currentModel}
              modelIsLive={modelIsLive}
            />,
          ),
        )
      const check = (expected: string) => {
        const description = document.getElementById(row().getAttribute("aria-describedby")!)
        expect(tooltip()?.contains(description)).toBe(true)
        expect(description?.textContent).toBe(expected)
        expect(row().getAttribute("aria-label")).toBe(props.session.title)
        expect(tooltip()?.textContent).not.toContain("test/old")
      }
      render()
      act(() => row().focus())
      check(unknown)
      render("test/saved")
      check(`${saved}: test/saved`)
      render("test/current", true)
      check(`${live}: test/current`)
      keydown("Escape")
      expect(tooltip()).toBeNull()
      expect(document.activeElement).toBe(row())
      expect(props.onLaunch).not.toHaveBeenCalled()
    },
  )

  it("leaves Escape in a rename editor with its existing handler", () => {
    act(() => row().focus())
    act(() => root.render(<SessionRow {...props} renaming renameValue="Draft" />))
    const input = container.querySelector<HTMLInputElement>(".session-rename")!
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(tooltip()).toBeNull()
    expect(props.onRenameKeyDown).toHaveBeenCalledTimes(1)
    expect(props.onKeySelect).not.toHaveBeenCalled()
  })
})
