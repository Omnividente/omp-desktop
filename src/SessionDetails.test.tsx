/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { SessionDetails } from "./SessionDetails"
import type { SessionSummary, SessionTranscript, TranscriptEntry } from "./types"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("./api", () => ({ errorMessage: (error: unknown) => String(error) }))
const onError = vi.fn()

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const session: SessionSummary = {
  id: "synthetic-id",
  title: "Synthetic history",
  pinnedTitle: null,
  cwd: "/synthetic/project",
  projectKey: "project",
  filePath: "/synthetic/history.jsonl",
  parentSessionPath: "/synthetic/previous.jsonl",
  createdAt: "2026-11-05T10:23:45.123+04:00",
  updatedAt: 1,
  model: "synthetic/model:high",
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(writeText).mockResolvedValue(undefined)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
function fields() {
  return Array.from(
    container.querySelectorAll("dt"),
    (label) => [label.textContent, label.nextElementSibling?.textContent] as const,
  )
}

function field(label: string) {
  return new Map(fields()).get(label)
}

it("starts collapsed and exposes exact recorded fields after explicit expansion", () => {
  act(() =>
    root.render(
      <SessionDetails session={{ ...session, fileSizeBytes: 4096 }} lang="en" onError={onError} />,
    ),
  )
  const details = container.querySelector("details")!
  const summary = container.querySelector("summary")!
  expect(details.open).toBe(false)
  expect(summary.textContent).toBe("Session details")
  act(() => summary.click())
  expect(details.open).toBe(true)
  expect(fields()).toEqual([
    ["Session ID", session.id],
    ["Recorded project folder", session.cwd],
    ["History file", session.filePath],
    ["History file size at load", "4.00 KiB"],
    ["Recorded creation timestamp", session.createdAt],
    ["Saved model", session.model],
    ["Previous-session reference", session.parentSessionPath],
  ])
  expect(container.textContent).toContain("not current OMP state")
  expect(container.querySelector<HTMLElement>(".session-details-content")?.tabIndex).toBe(0)
  act(() => summary.click())
  expect(details.open).toBe(false)
})

it("labels absent optional values without guessing size, date, model or parent", () => {
  act(() =>
    root.render(
      <SessionDetails
        session={{ ...session, createdAt: "", model: null, parentSessionPath: "  " }}
        lang="en"
        onError={onError}
      />,
    ),
  )
  for (const label of [
    "History file size at load",
    "Recorded creation timestamp",
    "Saved model",
    "Previous-session reference",
  ]) {
    expect(field(label)).toBe("Not recorded")
  }
})

it("renders untrusted strings as plain selectable text without links or HTML", () => {
  const recorded = "<img src=x onerror=alert(1)>\n<script>bad()</script>"
  act(() =>
    root.render(
      <SessionDetails
        session={{ ...session, id: recorded, parentSessionPath: "https://synthetic.invalid" }}
        lang="en"
        onError={onError}
      />,
    ),
  )
  expect(field("Session ID")).toBe(recorded)
  expect(field("Previous-session reference")).toBe("https://synthetic.invalid")
  expect(container.querySelector("a, img, script")).toBeNull()
})

it("updates an open snapshot and switches labels to Russian without retaining old values", () => {
  act(() => root.render(<SessionDetails session={session} lang="en" onError={onError} />))
  act(() => container.querySelector("summary")!.click())
  act(() =>
    root.render(
      <SessionDetails
        session={{ ...session, model: "synthetic/new", createdAt: "invalid", fileSizeBytes: 0 }}
        lang="ru"
        onError={onError}
      />,
    ),
  )
  expect(container.querySelector("details")?.open).toBe(true)
  expect(container.querySelector("summary")?.textContent).toBe("Сведения о сессии")
  expect(field("Размер файла при открытии")).toBe("0 B")
  expect(field("Записанная дата создания")).toBe("invalid")
  expect(field("Сохранённая модель")).toBe("synthetic/new")
  expect(container.textContent).not.toContain("synthetic/model:high")
})

it.each([
  ["en", " /synthetic/проект e\u0301/$&/history.jsonl ", "Copy history file path"],
  ["zh", " /synthetic/路径/$&/history.jsonl ", "复制历史文件路径"],
  ["ru", "C:\\synthetic\\проект\\history.jsonl", "Скопировать путь файла истории"],
] as const)(
  "copies only the exact loaded file path after an explicit %s action",
  async (lang, filePath, label) => {
    act(() =>
      root.render(
        <SessionDetails session={{ ...session, filePath }} lang={lang} onError={onError} />,
      ),
    )
    expect(writeText).not.toHaveBeenCalled()
    act(() => container.querySelector("summary")!.click())
    expect(writeText).not.toHaveBeenCalled()
    const button = container.querySelector<HTMLButtonElement>("button")!
    expect(button.getAttribute("aria-label")).toBe(label)
    await act(async () => button.click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith(filePath)
    expect(button.textContent).toBe(
      lang === "ru" ? "Скопировано" : lang === "zh" ? "已复制" : "Copied",
    )
    const fileLabel = { en: "History file", ru: "Файл истории", zh: "历史文件" }[lang]
    expect(field(fileLabel)).toBe(filePath)
    expect(onError).not.toHaveBeenCalled()
  },
)

it.each(["", " \t\n "])("offers no file copy action for an unrecorded path %j", (filePath) => {
  act(() =>
    root.render(<SessionDetails session={{ ...session, filePath }} lang="en" onError={onError} />),
  )
  act(() => container.querySelector("summary")!.click())
  expect(field("History file")).toBe("Not recorded")
  expect(container.querySelector("button")).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("blocks repeated copies while pending, reports rejection and allows an explicit retry", async () => {
  let reject!: (error: Error) => void
  vi.mocked(writeText).mockReturnValueOnce(new Promise((_, fail) => (reject = fail)))
  act(() => root.render(<SessionDetails session={session} lang="en" onError={onError} />))
  act(() => container.querySelector("summary")!.click())
  const button = container.querySelector<HTMLButtonElement>("button")!
  act(() => {
    button.click()
    button.click()
  })
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(button.textContent).toBe("Copying…")
  expect(writeText).toHaveBeenCalledTimes(1)
  await act(async () => reject(new Error("Synthetic clipboard refusal")))
  expect(onError).toHaveBeenCalledExactlyOnceWith("Error: Synthetic clipboard refusal")
  expect(button.getAttribute("aria-disabled")).toBe("false")
  expect(button.textContent).toBe("Copy history file path")
  await act(async () => button.click())
  expect(writeText).toHaveBeenCalledTimes(2)
  expect(button.textContent).toBe("Copied")
})

it.each(["resolve", "reject"] as const)(
  "ignores a late %s after the loaded snapshot changes",
  async (outcome) => {
    let resolve!: () => void
    let reject!: (error: Error) => void
    vi.mocked(writeText).mockReturnValueOnce(
      new Promise<void>((done, fail) => {
        resolve = done
        reject = fail
      }),
    )
    act(() => root.render(<SessionDetails session={session} lang="en" onError={onError} />))
    act(() => container.querySelector("summary")!.click())
    act(() => container.querySelector<HTMLButtonElement>("button")!.click())
    // The same pathname may now belong to a freshly loaded snapshot.
    act(() =>
      root.render(
        <SessionDetails session={{ ...session, id: "new-snapshot" }} lang="en" onError={onError} />,
      ),
    )
    await act(async () => {
      if (outcome === "resolve") resolve()
      else reject(new Error("Synthetic late refusal"))
    })
    expect(container.querySelector("button")?.textContent).toBe("Copy history file path")
    expect(onError).not.toHaveBeenCalled()
    expect(writeText).toHaveBeenCalledTimes(1)
  },
)

it.each(["resolve", "reject"] as const)(
  "ignores a late %s after the details are unmounted for close or reread",
  async (outcome) => {
    let resolve!: () => void
    let reject!: (error: Error) => void
    vi.mocked(writeText).mockReturnValueOnce(
      new Promise<void>((done, fail) => {
        resolve = done
        reject = fail
      }),
    )
    act(() => root.render(<SessionDetails session={session} lang="en" onError={onError} />))
    act(() => container.querySelector("summary")!.click())
    act(() => container.querySelector<HTMLButtonElement>("button")!.click())
    act(() => root.render(null))
    await act(async () => {
      if (outcome === "resolve") resolve()
      else reject(new Error("Synthetic late refusal"))
    })
    expect(container.textContent).toBe("")
    expect(onError).not.toHaveBeenCalled()
    expect(writeText).toHaveBeenCalledExactlyOnceWith(session.filePath)
  },
)

it("shows only structured model events and explains configured versus recorded thinking", () => {
  const make = (extra: Partial<TranscriptEntry>): TranscriptEntry => ({
    id: "fixture-event",
    timestamp: "2026-12-02T09:06:26.041Z",
    role: "system",
    text: "not the source of model metadata",
    dialogueText: null,
    category: "service",
    ...extra,
  })
  const transcript: SessionTranscript = {
    session,
    updatedAt: 1,
    truncated: true,
    malformedRecords: 0,
    incompleteLastRecord: false,
    entries: [
      make({ kind: "model_change", model: "fixture/ignore-custom" }),
      make({
        model: "fixture/first",
        recordedModelEvent: { type: "model", role: "default", fallback: null },
      }),
      make({
        model: "fixture/next",
        recordedModelEvent: { type: "model", role: "smol", fallback: "request-error" },
      }),
      make({ recordedModelEvent: { type: "thinking", effective: "medium", configured: "auto" } }),
      make({
        model: "fixture/primary",
        recordedModelEvent: { type: "model", role: null, fallback: null },
      }),
    ],
  }
  act(() =>
    root.render(
      <SessionDetails session={session} transcript={transcript} lang="en" onError={onError} />,
    ),
  )
  act(() => container.querySelector("summary")!.click())
  const toggle = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Models and thinking",
  )!
  expect(toggle.getAttribute("aria-pressed")).toBe("false")
  expect(container.querySelector(".session-model-history")).toBeNull()
  act(() => toggle.click())
  const panel = container.querySelector(".session-model-history")!
  expect(toggle.getAttribute("aria-pressed")).toBe("true")
  expect(panel.querySelectorAll("li")).toHaveLength(4)
  expect(panel.textContent).not.toContain("fixture/ignore-custom")
  expect(panel.textContent).toContain("Role: Default: fixture/first")
  expect(panel.textContent).toContain("Role: smol: fixture/next")
  expect(panel.textContent).toContain("Fallback model · Request error")
  expect(panel.textContent).toContain("Recorded level: medium")
  expect(panel.textContent).toContain("Recorded setting: auto")
  const restored = Array.from(panel.querySelectorAll("li")).find((item) =>
    item.textContent?.includes("fixture/primary"),
  )
  expect(restored?.textContent).toContain("Model: fixture/primary")
  expect(restored?.textContent).not.toContain("Role:")
  expect(restored?.textContent).not.toContain("Fallback model")
  expect(panel.textContent).toContain("may come from different branches")
  expect(panel.textContent).not.toContain("not the source of model metadata")
  act(() => toggle.click())
  expect(container.querySelector(".session-model-history")).toBeNull()
  expect(field("History file")).toBe(session.filePath)
})

it("limits model history to the last 100 recognized records in file order", () => {
  const events: TranscriptEntry[] = Array.from({ length: 102 }, (_, i) => ({
    id: String(i),
    timestamp: `2026-12-02T09:00:00.${String(102 - i).padStart(3, "0")}Z`,
    role: "system",
    text: "",
    dialogueText: null,
    category: "service",
    model: `fixture/model-${i}`,
    recordedModelEvent: { type: "model", role: "default", fallback: null },
  }))
  const transcript: SessionTranscript = {
    session,
    updatedAt: 1,
    truncated: false,
    malformedRecords: 0,
    incompleteLastRecord: false,
    entries: events,
  }
  act(() =>
    root.render(
      <SessionDetails session={session} transcript={transcript} lang="en" onError={onError} />,
    ),
  )
  act(() => container.querySelector("summary")!.click())
  const toggle = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Models and thinking",
  )!
  act(() => toggle.click())
  const panel = container.querySelector(".session-model-history")!
  const list = [...panel.querySelectorAll("li")]
  expect(list).toHaveLength(100)
  expect(list[0].textContent).toContain("fixture/model-2")
  expect(list.at(-1)?.textContent).toContain("fixture/model-101")
  expect(panel.textContent).toContain("Showing only the last 100 events")
})
