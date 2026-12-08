/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { expect, it, vi } from "vitest"
import { ModelContextEditor } from "./ModelContextEditor"
import { applyModelContext, previewModelContext } from "./api"
import type { OmpModelInfo } from "./types"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("./api", () => ({
  previewModelContext: vi.fn(),
  applyModelContext: vi.fn(),
  errorMessage: (error: unknown) => String(error),
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const first: OmpModelInfo = {
  provider: "fixture-first",
  id: "same",
  selector: "fixture-first/same",
  name: "Same name",
  kind: "chat",
  available: true,
  status: "ok",
  detail: null,
  thinking: [],
  contextWindow: 600000,
  maxTokens: 16000,
}

it("shows the exact provider and before → after without a write until confirmed", async () => {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const onApplied = vi.fn()
  const apply = vi.mocked(applyModelContext).mockResolvedValue(500000)
  const preview = vi.mocked(previewModelContext).mockResolvedValue({
    ticket: "42",
    selector: first.selector,
    currentWindow: 600000,
    nextWindow: 500000,
  })
  const button = (text: string) =>
    Array.from(host.querySelectorAll("button")).find((element) => element.textContent === text)!
  const fill = (selector: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(selector)!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  try {
    act(() =>
      root.render(
        <ModelContextEditor
          models={[
            first,
            { ...first, provider: "fixture-second", selector: "fixture-second/same" },
          ]}
          language="en"
          blocked={false}
          supported
          onApplyStart={vi.fn()}
          onApplyEnd={vi.fn()}
          onApplied={onApplied}
        />,
      ),
    )
    act(() => button("Context window for one model").click())
    fill('input[type="search"]', "same")
    const select = host.querySelector("select")!
    expect([...select.options].map((option) => option.value)).toContain("fixture-second/same")
    act(() => {
      select.value = first.selector
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    fill('input[inputmode="numeric"]', "650000")
    expect(button("Preview reduction").disabled).toBe(true)
    fill('input[inputmode="numeric"]', "500000")
    await act(async () => button("Preview reduction").click())
    expect(preview).toHaveBeenCalledWith("fixture-first", "same", 500000)
    expect(host.textContent).toContain("600,000 → 500,000")
    expect(apply).not.toHaveBeenCalled()
    act(() => button("Cancel").click())
    expect(button("Apply to model")).toBeUndefined()
    expect(apply).not.toHaveBeenCalled()
    await act(async () => button("Preview reduction").click())
    await act(async () => button("Apply to model").click())
    expect(apply).toHaveBeenCalledExactlyOnceWith("42")
    expect(onApplied).toHaveBeenCalledWith(first, 600000, 500000)
    expect(host.textContent).toContain("OMP confirmed the window: 500,000")
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

it("offers no file-edit controls on platforms without permission-preserving replacement", () => {
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    act(() =>
      root.render(
        <ModelContextEditor
          models={[first]}
          language="en"
          blocked={false}
          supported={false}
          onApplyStart={vi.fn()}
          onApplyEnd={vi.fn()}
          onApplied={vi.fn()}
        />,
      ),
    )
    expect(host.textContent).toContain("Editing is currently available only on Linux.")
    expect(host.querySelector("button, input, select")).toBeNull()
  } finally {
    act(() => root.unmount())
  }
})

it("lets Windows copy only the checked insertion and never offers to apply", async () => {
  vi.clearAllMocks()
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const yaml = '    modelOverrides:\r\n      "same":\r\n        contextWindow: 500000\r\n'
  const path = "D:\\fixture\\models.yml"
  const preview = vi.mocked(previewModelContext).mockResolvedValue({
    manual: { path, beforeLine: 12, yaml },
    selector: first.selector,
    currentWindow: 600000,
    nextWindow: 500000,
  })
  const button = (text: string) =>
    Array.from(host.querySelectorAll("button")).find((element) => element.textContent === text)!
  const fill = (selector: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(selector)!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  try {
    act(() =>
      root.render(
        <ModelContextEditor
          models={[first]}
          language="en"
          blocked={false}
          supported={false}
          manualOnly
          onApplyStart={vi.fn()}
          onApplyEnd={vi.fn()}
          onApplied={vi.fn()}
        />,
      ),
    )
    act(() => button("Context window for one model").click())
    fill("input[type=search]", "same")
    const select = host.querySelector("select")!
    act(() => {
      select.value = first.selector
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    fill('input[inputmode="numeric"]', "500000")
    await act(async () => button("Preview reduction").click())
    expect(preview).toHaveBeenCalledExactlyOnceWith(first.provider, first.id, 500000)
    expect(host.textContent).toContain("Insert before line 12")
    expect(host.textContent).toContain(path)
    expect(host.querySelector("pre")?.textContent).toBe(yaml)
    expect(button("Apply to model")).toBeUndefined()
    expect(host.textContent).not.toContain("Restore original")
    expect(writeText).not.toHaveBeenCalled()
    await act(async () => button("Copy YAML insertion").click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith(yaml)
    expect(applyModelContext).not.toHaveBeenCalled()
    fill('input[inputmode="numeric"]', "490000")
    expect(host.querySelector("pre")).toBeNull()
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
