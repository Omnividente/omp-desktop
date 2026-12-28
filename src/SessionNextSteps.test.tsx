/** @vitest-environment jsdom */
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { SessionNextStepEditor, SessionNextStepsPanel, type NextStepEdit } from "./SessionNextSteps"
import { t } from "./i18n"
import type { ChangeNextSteps, NextStepIdentity, NextStepsState } from "./sessionNextStepStore"
import type { SessionSummary, WorkspaceSummary } from "./types"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it("does not resolve a collapsed catalogue, scans once on expansion and scans neither old nor new catalogue while closed", () => {
  const cwd = "/fixture"
  const workspace: WorkspaceSummary = {
    key: "work",
    name: "Fixture",
    path: cwd,
    pinned: true,
    sessionCount: 100,
    lastActive: 1,
  }
  const sessions: SessionSummary[] = Array.from({ length: 100 }, (_, i) => ({
    id: `same-${i}`,
    title: "Same title",
    cwd,
    projectKey: workspace.key,
    filePath: `/histories/${i}.jsonl`,
    pinnedTitle: null,
    parentSessionPath: null,
    createdAt: "2026-01-01",
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const state: NextStepsState = {
    status: "ready",
    revision: "fixture",
    generation: 1,
    notes: sessions.slice(-4).map((session) => ({ identity: session, text: `Note ${session.id}` })),
  }
  const measured = (rows: SessionSummary[]) => {
    let visits = 0
    const catalogue = new Proxy(rows, {
      get(target, key, receiver) {
        if (key === Symbol.iterator)
          return function* () {
            for (const row of target) {
              visits++
              yield row
            }
          }
        return Reflect.get(target, key, receiver)
      },
    })
    return { catalogue, visits: () => visits }
  }
  const first = measured(sessions),
    second = measured([...sessions])
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const render = (rows: readonly SessionSummary[]) =>
    act(() =>
      root.render(
        <SessionNextStepsPanel
          state={state}
          epoch={0}
          change={() => "saved"}
          retry={vi.fn()}
          sessions={rows}
          workspaces={[workspace]}
          onRead={vi.fn()}
          lang="en"
        />,
      ),
    )
  try {
    render(first.catalogue)
    expect(first.visits()).toBe(0)
    expect(container.querySelector(".next-step-row")).toBeNull()
    const summary = container.querySelector("summary")!
    act(() => summary.click())
    expect(first.visits()).toBe(100)
    expect(container.querySelectorAll(".next-step-row")).toHaveLength(4)
    act(() => summary.click())
    expect(first.visits()).toBe(100)
    render(second.catalogue)
    expect(second.visits()).toBe(0)
    expect(container.querySelector(".next-step-row")).toBeNull()
    act(() => summary.click())
    expect(second.visits()).toBe(100)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it.each(["ru", "en", "zh"] as const)(
  "keeps the compact %s editor labelled, keyboard-ordered and non-destructive on cancel",
  (lang) => {
    const identity: NextStepIdentity = {
      id: "same-id",
      projectKey: "fixture-project",
      filePath: "/fixture/history.jsonl",
      cwd: "/fixture",
      createdAt: "2026-01-01",
    }
    const saved = "界".repeat(240)
    const state: NextStepsState = {
      status: "ready",
      revision: "fixture-revision",
      generation: 1,
      notes: [{ identity, text: saved }],
    }
    const change = vi.fn<ChangeNextSteps>(() => "saved")
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    function Fixture() {
      const [editor, setEditor] = useState<NextStepEdit | null>(null)
      return (
        <SessionNextStepEditor
          identity={identity}
          state={state}
          epoch={4}
          change={change}
          retry={vi.fn()}
          editor={editor}
          setEditor={setEditor}
          lang={lang}
        />
      )
    }
    const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!
    const field = () => container.querySelector<HTMLTextAreaElement>(".next-step-form textarea")!
    const input = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          field(),
          value,
        )
        field().dispatchEvent(new Event("input", { bubbles: true }))
      })
    try {
      act(() => root.render(<Fixture />))
      const trigger = button(".next-step-trigger")
      expect(trigger.getAttribute("aria-expanded")).toBe("false")
      expect(container.querySelector(".next-step-label")).toBeNull()
      trigger.focus()
      act(() => trigger.click())
      const editor = container.querySelector(".session-next-step-editor")!
      const form = container.querySelector(".next-step-form")!
      const label = container.querySelector<HTMLLabelElement>(".next-step-label")!
      expect(editor.classList.contains("is-open")).toBe(true)
      expect(trigger.getAttribute("aria-expanded")).toBe("true")
      expect(trigger.getAttribute("aria-controls")).toBe(form.id)
      expect(trigger.nextElementSibling).toBe(label)
      expect(label.control).toBe(field())
      expect(Array.from(field().labels ?? [])).toEqual([label])
      expect(label.textContent).toBe(t(lang, "nextStepLabel"))
      expect(field().value).toBe(saved)
      const helpId = field().getAttribute("aria-describedby")!
      expect(document.getElementById(helpId)?.textContent).toBe(
        `${t(lang, "nextStepHelp")} · 240/240`,
      )
      const save = button(".next-step-form .primary")
      const cancel = button(".next-step-form .secondary")
      expect(Array.from(container.querySelectorAll("button:not(:disabled), textarea"))).toEqual([
        trigger,
        field(),
        save,
        cancel,
      ])
      input(`${saved}界`)
      expect(save.disabled).toBe(true)
      expect(field().getAttribute("aria-invalid")).toBe("true")
      const [preservedHelp, errorId] = field().getAttribute("aria-describedby")!.split(" ")
      expect(preservedHelp).toBe(helpId)
      expect(document.getElementById(errorId)?.textContent).toBe(t(lang, "nextStepInvalid"))
      expect(document.getElementById(helpId)?.textContent).toContain("241/240")
      field().focus()
      act(() => {
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      })
      expect(editor.classList.contains("is-open")).toBe(false)
      expect(document.activeElement).toBe(trigger)
      expect(container.querySelector(".next-step-form")).toBeNull()
      expect(container.querySelector(".next-step-label")).toBeNull()
      expect(change).not.toHaveBeenCalled()
      expect(container.querySelector(".next-step-preview")?.textContent).toBe(saved)
      act(() => trigger.click())
      expect(field().value).toBe(saved)
      input("Не сохранять draft 中文")
      act(() => button(".next-step-form .secondary").click())
      expect(document.activeElement).toBe(trigger)
      expect(change).not.toHaveBeenCalled()
      act(() => trigger.click())
      input("Проверить output 中文")
      act(() => button(".next-step-form .primary").click())
      expect(change).toHaveBeenCalledExactlyOnceWith("fixture-revision", 4, {
        kind: "save",
        identity,
        text: "Проверить output 中文",
      })
      expect(container.querySelector(".next-step-form")).toBeNull()
      expect(document.activeElement).toBe(trigger)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  },
)

it("reserves the open note editor's natural size with a responsive scroll cap and keeps reader floors", async () => {
  // CSSOM contract, not a pixel measurement: native WebViews verify the resulting
  // editor/toolbar/reader geometry on the actual small window and large font.
  const style = document.createElement("style")
  const { readFileSync } = await vi.importActual<{
    readFileSync(path: string, encoding: "utf8"): string
  }>("node:fs")
  style.textContent = readFileSync("src/SessionNextSteps.css", "utf8")
  document.head.append(style)
  try {
    const rules = Array.from(style.sheet!.cssRules).filter(
      (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule,
    )
    const property = (selector: string, name: string) =>
      rules
        .find((rule) => rule.selectorText === selector)!
        .style.getPropertyValue(name)
        .replace(/\s+/g, "")
    expect(property(".session-next-step-editor", "flex-shrink")).toBe("")
    expect(property(".session-next-step-editor", "max-height")).toBe("")
    expect(property(".session-next-step-editor.is-open", "flex-shrink")).toBe("0")
    expect(property(".session-next-step-editor.is-open", "max-height")).toBe("min(36vh,12rem)")
    expect(property(".session-next-step-editor.is-open", "min-height")).toBe("min(96px,16vh)")
    expect(property(".session-next-step-editor.is-open", "overflow")).toBe("auto")
    expect(property(".session-next-step-editor.is-open ~ .transcript-toolbar", "min-height")).toBe(
      "50px",
    )
    expect(property(".session-next-step-editor.is-open ~ .transcript-scroll", "min-height")).toBe(
      "clamp(64px,12vh,96px)",
    )
  } finally {
    style.remove()
  }
})
