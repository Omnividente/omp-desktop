/** @vitest-environment jsdom */
import { act, StrictMode, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { open } from "@tauri-apps/plugin-dialog"
import { importSessions } from "./api"
import { SessionCopyModal } from "./SessionCopyModal"
import type { ImportBatchPayload, SessionSummary } from "./types"
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  importSessions: vi.fn(),
  errorMessage: (error: Error) => error.message,
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const session = {
  id: "old-id",
  title: "Removed worktree",
  cwd: "/gone/worktree",
  filePath: "/synthetic/sessions/old.jsonl",
  createdAt: "2026-09-13T00:00:00Z",
} as SessionSummary
const bootstrap = {
  settings: {
    ompExecutable: null,
    sessionRoot: null,
    recentWorkspaces: [],
    lastWorkspace: null,
    workspaceNames: {},
    hiddenWorkspaces: [],
    sessionTitlePins: {},
    primaryProviderPins: [],
    proxyProviders: [],
    railMode: "expanded",
    language: "ru",
    desktopUpdatePrereleases: false,
    appFontFamily: "Inter",
    appFontSize: 16,
    terminalFontFamily: "monospace",
    terminalFontSize: 14,
    providerEnvKeys: [],
    secretStorageWarning: null,
    settingsWarning: null,
  },
  runtime: {
    platform: "windows",
    arch: "x86_64",
    language: "ru",
    ompAvailable: true,
    ompExecutable: "omp.exe",
    ompVersion: "omp/18.1.19",
    sessionRoot: "C:/fixture/sessions",
  },
  workspaces: [
    {
      key: "project",
      path: "C:/fixture/project",
      name: "Fixture",
      sessionCount: 1,
      lastActive: 1,
      pinned: false,
    },
  ],
  sessions: [
    {
      id: "session-1",
      title: "Fixture session",
      pinnedTitle: null,
      cwd: "C:/fixture/project",
      projectKey: "project",
      filePath: "C:/fixture/sessions/session.jsonl",
      parentSessionPath: null,
      createdAt: "2026-09-13T00:00:00Z",
      updatedAt: 1,
      model: null,
      thinkingLevel: null,
      configuredThinkingLevel: null,
      source: "omp",
      hasMessages: true,
      primaryProviderPinned: false,
    },
  ],
  sessionWarnings: [],
}
const success = {
  bootstrap,
  items: [
    {
      sourcePath: session.filePath,
      destinationPath: "/synthetic/sessions/new.jsonl",
      status: "imported",
      message: null,
    },
  ],
} as unknown as ImportBatchPayload & { bootstrap: NonNullable<ImportBatchPayload["bootstrap"]> }
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
let root: Root
let container: HTMLDivElement
let imported: ReturnType<typeof vi.fn<(result: ImportBatchPayload) => void>>
let closed: ReturnType<typeof vi.fn<() => void>>
let opener: HTMLButtonElement
function button(text: string) {
  const match = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent === text,
  )
  expect(match).toBeDefined()
  return match!
}
async function mount(props: Partial<ComponentProps<typeof SessionCopyModal>> = {}) {
  await act(async () =>
    root.render(
      <StrictMode>
        <SessionCopyModal
          session={session}
          language="en"
          {...props}
          onImported={imported}
          onClose={() => {
            closed()
            root.render(null)
          }}
        />
      </StrictMode>,
    ),
  )
}
async function choose() {
  await act(async () => button("Choose project folder").click())
}
async function copy() {
  await act(async () => button("Create copy").click())
}
beforeEach(() => {
  vi.resetAllMocks()
  container = document.createElement("div")
  opener = document.createElement("button")
  document.body.append(opener, container)
  opener.focus()
  root = createRoot(container)
  imported = vi.fn()
  closed = vi.fn()
  vi.mocked(open).mockResolvedValue("/synthetic/live")
  vi.mocked(importSessions).mockResolvedValue(success)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  opener.remove()
})
describe("Session copy confirmation", () => {
  it.each([
    {
      language: "ru",
      help:
        "Копия сохраняется в истории сессий выбранного проекта, а не в его рабочей папке. Соседняя папка артефактов сессии тоже копируется, если она есть. Для медиафайлов из общего хранилища OMP сохраняются только ссылки, а не сами файлы. Ссылки работают, только если файлы есть в хранилище, которое использует OMP. Оригинал не изменится. Сессия не запустится автоматически.",
      target: "Целевой проект",
      chooseLabel: "Выбрать папку проекта",
      confirmLabel: "Создать копию",
    },
    {
      language: "en",
      help:
        "The copy goes into the selected project's session history, not its working folder. The session's adjacent artifact folder is copied if present. For media in OMP's shared store, the copy keeps the references, not the files. The references work only if the files are in the store OMP uses. The original stays unchanged. No session starts automatically.",
      target: "Target project",
      chooseLabel: "Choose project folder",
      confirmLabel: "Create copy",
    },
    {
      language: "zh",
      help:
        "副本保存在所选项目的会话历史中，而不是项目的工作文件夹中。如果会话文件旁有对应的产物文件夹，也会一并复制。对于 OMP 共享存储中的媒体，只保留引用，不复制文件。只有 OMP 使用的存储中有相应文件时，才能通过引用打开媒体。原会话保持不变，也不会自动启动任何会话。",
      target: "目标项目",
      chooseLabel: "选择项目文件夹",
      confirmLabel: "创建副本",
    },
  ] as const)("explains what gets copied before confirmation ($language)", async (labels) => {
    const onOpenCopy = vi.fn(() => true)
    await mount({ language: labels.language, canOpenCopy: true, onOpenCopy })
    const dialog = container.querySelector('[role="dialog"]')!
    const helpId = dialog.getAttribute("aria-describedby")
    expect(helpId).toBeTruthy()
    expect(document.getElementById(helpId!)?.textContent).toBe(labels.help)
    expect(dialog.textContent).toContain(`${labels.target}: —`)
    expect(button(labels.chooseLabel).disabled).toBe(false)
    const confirm = button(labels.confirmLabel)
    expect(confirm.disabled).toBe(true)
    await act(async () => confirm.click())
    expect(open).not.toHaveBeenCalled()
    expect(importSessions).not.toHaveBeenCalled()
    expect(imported).not.toHaveBeenCalled()
    expect(onOpenCopy).not.toHaveBeenCalled()
  })

  it.each([
    ["imported", false, true],
    ["copied", false, true],
    ["copied", true, true],
    ["skipped", false, false],
  ] as const)(
    "does not confuse local-file warning with copy status (%s, refresh=%s)",
    async (status, refreshFailed, warns) => {
      const result: ImportBatchPayload = {
        ...success,
        items: [{ ...success.items[0], status, message: "session_copy_local_links_may_not_open" }],
        ...(refreshFailed
          ? {
              bootstrap: null,
              refreshError: {
                code: "session_import_refresh_failed",
                message: "Refresh not available",
                details: null,
              },
            }
          : {}),
      }
      vi.mocked(importSessions).mockResolvedValue(result)
      await mount()
      await choose()
      await copy()
      const feedback = container.querySelector('[role="status"]')?.textContent
      expect(feedback).toContain(status === "skipped" ? "Skipped" : "Copies created")
      const warning = "Some links to local files may not open in the copy."
      if (warns) expect(feedback).toContain(warning)
      else expect(feedback).not.toContain(warning)
      expect(container.querySelector('[role="alert"]')?.textContent ?? "").toBe(
        refreshFailed ? "Refresh not available" : "",
      )
      if (refreshFailed) expect(imported).not.toHaveBeenCalled()
      else expect(imported).toHaveBeenCalledExactlyOnceWith(result)
    },
  )

  it("does not render an unrecognized success message as a warning", async () => {
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      items: [{ ...success.items[0], message: "unrecognized fixture text" }],
    })
    await mount()
    await choose()
    await copy()
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Copies created")
    expect(container.textContent).not.toContain("unrecognized fixture text")
  })

  it("offers Open new copy after a confirmed copy and requires a separate click", async () => {
    const exact = bootstrap.sessions[0]
    const onOpenCopy = vi.fn(() => true)
    const result = {
      ...success,
      items: [
        {
          ...success.items[0],
          destinationPath: exact.filePath,
          status: "copied" as const,
          committedCopy: {
            id: exact.id,
            cwd: exact.cwd,
            createdAt: exact.createdAt,
            sourceId: session.id,
            sourceCwd: session.cwd,
            writeNonce: "11111111111111111111111111111111",
          },
        },
      ],
    }
    vi.mocked(importSessions).mockResolvedValue(result)
    await mount({ canOpenCopy: true, onOpenCopy })
    await choose()
    const mode = container.querySelector<HTMLSelectElement>(".import-mode-field select")!
    await act(async () => {
      mode.value = "copy"
      mode.dispatchEvent(new Event("change", { bubbles: true }))
    })
    const originalConfirm = button("Create copy")
    originalConfirm.focus()
    await copy()
    expect(originalConfirm.isConnected).toBe(false)
    expect(document.activeElement).not.toBe(button("Open new copy"))
    expect(imported).toHaveBeenCalledExactlyOnceWith(result)
    expect(onOpenCopy).not.toHaveBeenCalled()
    await act(async () => button("Open new copy").click())
    expect(onOpenCopy).toHaveBeenCalledExactlyOnceWith({
      ...exact,
      copyWriteNonce: "11111111111111111111111111111111",
    })
    expect(importSessions).toHaveBeenCalledTimes(1)
  })

  it("does not offer launch for a skipped result even if its path is present", async () => {
    const exact = bootstrap.sessions[0]
    const onOpenCopy = vi.fn(() => true)
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      items: [{ ...success.items[0], destinationPath: exact.filePath, status: "skipped" }],
    })
    await mount({ canOpenCopy: true, onOpenCopy })
    await choose()
    await copy()
    expect(container.textContent).not.toContain("Open new copy")
    expect(onOpenCopy).not.toHaveBeenCalled()
  })

  it("accepts explicit null warnings and extra fields without defaulting the snapshot", async () => {
    const extra = {
      ...success,
      bootstrap: { ...success.bootstrap, extraFutureField: { present: true } },
    }
    vi.mocked(importSessions).mockResolvedValue(extra)
    await mount()
    await choose()
    await copy()
    expect(imported).toHaveBeenCalledExactlyOnceWith(extra)
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Copies created")
  })
  it.each([
    { secretStorageWarning: {} },
    { secretStorageWarning: undefined },
    { settingsWarning: {} },
    { settingsWarning: undefined },
    { settingsWarning: { code: "synthetic", message: {}, details: null } },
    { settingsWarning: { code: "synthetic", message: "message", details: {} } },
  ])("rejects invalid present warning values %j", async (warnings) => {
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      bootstrap: { ...success.bootstrap, settings: { ...success.bootstrap.settings, ...warnings } },
    } as unknown as ImportBatchPayload)
    await mount()
    await choose()
    await copy()
    expect(imported).not.toHaveBeenCalled()
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not confirmed")
  })
  it.each([0, 8640000000000000])("accepts valid Date boundary %s", async (time) => {
    const snapshot = structuredClone(success)
    snapshot.bootstrap.sessions[0].updatedAt = time
    snapshot.bootstrap.workspaces[0].lastActive = time
    vi.mocked(importSessions).mockResolvedValue(snapshot)
    await mount()
    await choose()
    await copy()
    expect(imported).toHaveBeenCalledExactlyOnceWith(snapshot)
  })

  it.each([null, {}, { sessions: null }, { sessions: [] }])(
    "rejects unusable bootstrap %j before calling the consumer",
    async (snapshot) => {
      vi.mocked(importSessions).mockResolvedValue({
        ...success,
        bootstrap: snapshot,
      } as unknown as ImportBatchPayload)
      await mount()
      await choose()
      await copy()
      expect(imported).not.toHaveBeenCalled()
      expect(container.querySelector('[role="status"]')).toBeNull()
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("not confirmed")
      expect(button("Create copy").disabled).toBe(true)
    },
  )
  it("never publishes success when the consumer throws", async () => {
    imported.mockImplementation(() => {
      throw new Error("Consumer rejected snapshot")
    })
    await mount()
    await choose()
    await copy()
    expect(imported).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not confirmed")
    expect(button("Create copy").disabled).toBe(true)
    expect(importSessions).toHaveBeenCalledOnce()
  })
  it("waits for asynchronous consumer acceptance before success and locks on rejection", async () => {
    let reject!: (error: Error) => void
    const acceptance = new Promise<void>((_resolve, fail) => {
      reject = fail
    })
    imported.mockImplementation(() => acceptance)
    await mount()
    await choose()
    await copy()
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(
      container.querySelector<HTMLButtonElement>(".settings-actions .secondary")?.disabled,
    ).toBe(true)
    await act(async () => reject(new Error("Acceptance failed")))
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not confirmed")
    expect(button("Create copy").disabled).toBe(true)
  })

  it("requires destination then explicit confirmation, defaults skip and cannot update", async () => {
    await mount()
    expect(button("Create copy").disabled).toBe(true)
    await choose()
    expect(importSessions).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: "Choose project folder",
    })
    expect(container.textContent).toContain("/synthetic/live")
    expect([...container.querySelectorAll("option")].map((o) => o.value)).toEqual(["skip", "copy"])
    await copy()
    expect(importSessions).toHaveBeenCalledExactlyOnceWith([
      { path: session.filePath, targetCwd: "/synthetic/live", mode: "skip" },
    ])
    expect(imported).toHaveBeenCalledExactlyOnceWith(success)
    expect(button("Create copy").disabled).toBe(true)
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Copies created")
  })
  it("sends explicit copy only after it is chosen", async () => {
    await mount()
    await choose()
    const select = container.querySelector("select")!
    act(() => {
      select.value = "copy"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await copy()
    expect(importSessions).toHaveBeenCalledWith([
      { path: session.filePath, targetCwd: "/synthetic/live", mode: "copy" },
    ])
  })
  it("does nothing after destination picker cancellation", async () => {
    vi.mocked(open).mockResolvedValue(null)
    await mount()
    await choose()
    expect(button("Create copy").disabled).toBe(true)
    expect(importSessions).not.toHaveBeenCalled()
  })
  it("ignores a picker completing after Cancel and restores opener focus", async () => {
    const pending = deferred<string>()
    vi.mocked(open).mockReturnValue(pending.promise)
    await mount()
    await choose()
    act(() => button("Cancel").click())
    await act(async () => pending.resolve("/synthetic/live"))
    expect(closed).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(opener)
    expect(importSessions).not.toHaveBeenCalled()
    expect(container.textContent).toBe("")
  })
  it("does not apply old picker result to a replacement dialog", async () => {
    const pending = deferred<string>()
    vi.mocked(open).mockReturnValue(pending.promise)
    await mount()
    await choose()
    await act(async () =>
      root.render(
        <SessionCopyModal
          key="new"
          session={{ ...session, filePath: "/new.jsonl" }}
          language="en"
          onImported={imported}
          onClose={closed}
        />,
      ),
    )
    await act(async () => pending.resolve("/synthetic/old-target"))
    expect(container.textContent).not.toContain("old-target")
    expect(button("Create copy").disabled).toBe(true)
  })
  it("serializes repeated confirms and blocks dismissal while a write is pending", async () => {
    const pending = deferred<ImportBatchPayload>()
    vi.mocked(importSessions).mockReturnValue(pending.promise)
    await mount()
    await choose()
    await act(async () => {
      const confirm = button("Create copy")
      confirm.click()
      confirm.click()
    })
    act(() =>
      container
        .querySelector('[role="dialog"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(importSessions).toHaveBeenCalledOnce()
    expect(closed).not.toHaveBeenCalled()
    await act(async () => pending.resolve(success))
    expect(imported).toHaveBeenCalledOnce()
  })
  it("suppresses completion after unmount without retrying the import", async () => {
    const pending = deferred<ImportBatchPayload>()
    vi.mocked(importSessions).mockReturnValue(pending.promise)
    await mount()
    await choose()
    await copy()
    act(() => root.render(null))
    await act(async () => pending.resolve(success))
    expect(imported).not.toHaveBeenCalled()
    expect(importSessions).toHaveBeenCalledOnce()
  })
  it("reports skip without claiming creation", async () => {
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      items: [{ ...success.items[0], status: "skipped" }],
    })
    await mount()
    await choose()
    await copy()
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Skipped")
    expect(button("Create copy").disabled).toBe(true)
  })
  it("keeps a known failed import open with the source and destination unchanged", async () => {
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      items: [
        {
          ...success.items[0],
          status: "failed",
          destinationPath: null,
          message: "Folder no longer exists",
        },
      ],
    })
    await mount()
    await choose()
    await copy()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Folder no longer exists")
    expect(button("Create copy").disabled).toBe(false)
    expect(imported).not.toHaveBeenCalled()
    expect(container.textContent).toContain(session.filePath)
    expect(container.textContent).toContain("/synthetic/live")
  })
  it("does not blindly resend after an uncertain IPC rejection", async () => {
    vi.mocked(importSessions).mockRejectedValue(new Error("Disconnected"))
    await mount()
    await choose()
    await copy()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not confirmed")
    expect(button("Create copy").disabled).toBe(true)
    expect(imported).not.toHaveBeenCalled()
  })
  it("does not trust an unrelated or missing response item", async () => {
    vi.mocked(importSessions).mockResolvedValue({ ...success, items: [] })
    await mount()
    await choose()
    await copy()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not confirmed")
    expect(imported).not.toHaveBeenCalled()
  })
  it("shows directory picker errors without importing", async () => {
    vi.mocked(open).mockRejectedValue(new Error("Permission refused"))
    await mount()
    await choose()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Permission refused")
    expect(importSessions).not.toHaveBeenCalled()
  })
  it("preserves a known copy when only its refresh fails", async () => {
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      bootstrap: null,
      refreshError: {
        code: "session_import_refresh_failed",
        message: "Synthetic refresh failure",
        details: null,
      },
    })
    await mount()
    await choose()
    await copy()
    expect(container.textContent).toContain("Copies created")
    expect(container.textContent).toContain("Synthetic refresh failure")
    expect(button("Create copy").disabled).toBe(true)
    expect(imported).not.toHaveBeenCalled()
    expect(importSessions).toHaveBeenCalledTimes(1)
  })
  it.each([
    undefined,
    { code: "session_import_refresh_failed", message: 42, details: null },
    { code: "session_import_refresh_failed", message: "failure", details: {} },
    { code: "other_error", message: "failure", details: null },
  ])("does not accept null snapshot with invalid refresh contract %j", async (refreshError) => {
    vi.mocked(importSessions).mockResolvedValue({
      ...success,
      bootstrap: null,
      refreshError,
    } as unknown as ImportBatchPayload)
    await mount()
    await choose()
    await copy()
    expect(imported).not.toHaveBeenCalled()
    expect(button("Create copy").disabled).toBe(true)
    expect(container.textContent).toContain("not confirmed")
    expect(container.querySelector('[role="status"]')).toBeNull()
  })
})

describe("Known copy destinations", () => {
  const workspaces = [
    { ...bootstrap.workspaces[0], path: "/synthetic/one", key: "one", name: "Shared name" },
    { ...bootstrap.workspaces[0], path: "/synthetic/two", key: "two", name: "Shared name" },
  ]
  const known = () =>
    container.querySelector<HTMLSelectElement>(".session-copy-project-field select")!
  const select = async (path: string) => {
    await act(async () => {
      known().value = path
      known().dispatchEvent(new Event("change", { bubbles: true }))
    })
  }
  it("offers exact project paths without choosing or importing until explicit confirmation", async () => {
    await mount({ workspaces })
    expect(known()).not.toBeNull()
    expect(known().value).toBe("")
    expect(button("Create copy").disabled).toBe(true)
    expect([...known().options].map((option) => option.textContent)).toEqual([
      "Choose a known project",
      "Shared name — /synthetic/one",
      "Shared name — /synthetic/two",
    ])
    await select(workspaces[1].path)
    expect(container.textContent).toContain("Target project: /synthetic/two")
    expect(open).not.toHaveBeenCalled()
    expect(importSessions).not.toHaveBeenCalled()
    await copy()
    expect(importSessions).toHaveBeenCalledExactlyOnceWith([
      { path: session.filePath, targetCwd: workspaces[1].path, mode: "skip" },
    ])
    expect(known().disabled).toBe(true)
  })
  it("preserves the explicit destination across reorder and removal without substituting a project", async () => {
    await mount({ workspaces })
    await select(workspaces[1].path)
    await mount({ workspaces: [...workspaces].reverse() })
    expect(known().value).toBe(workspaces[1].path)
    await mount({ workspaces: [workspaces[0]] })
    expect(known().value).toBe("")
    expect(container.textContent).toContain("Target project: /synthetic/two")
    await copy()
    expect(importSessions).toHaveBeenCalledExactlyOnceWith([
      { path: session.filePath, targetCwd: workspaces[1].path, mode: "skip" },
    ])
  })
  it("lets the native folder picker replace a known destination and preserves it on cancel", async () => {
    await mount({ workspaces })
    await select(workspaces[0].path)
    vi.mocked(open).mockResolvedValueOnce(null)
    await choose()
    expect(known().value).toBe(workspaces[0].path)
    await choose()
    expect(known().value).toBe("")
    expect(container.textContent).toContain("Target project: /synthetic/live")
    await copy()
    expect(importSessions).toHaveBeenCalledExactlyOnceWith([
      { path: session.filePath, targetCwd: "/synthetic/live", mode: "skip" },
    ])
  })
  it("disables project choice during pending folder selection and import", async () => {
    const picking = deferred<string | null>()
    const importing = deferred<ImportBatchPayload>()
    vi.mocked(open).mockReturnValueOnce(picking.promise)
    vi.mocked(importSessions).mockReturnValueOnce(importing.promise)
    await mount({ workspaces })
    await choose()
    expect(known().disabled).toBe(true)
    await select(workspaces[1].path)
    expect(container.textContent).toContain("Target project: —")
    await act(async () => picking.resolve(workspaces[0].path))
    expect(known().disabled).toBe(false)
    await copy()
    expect(known().disabled).toBe(true)
    await select(workspaces[1].path)
    expect(container.textContent).toContain("Target project: /synthetic/one")
    await act(async () => importing.resolve(success))
    expect(importSessions).toHaveBeenCalledOnce()
  })
  it("allows a new target after a known refusal but never after an uncertain outcome", async () => {
    vi.mocked(importSessions)
      .mockResolvedValueOnce({
        ...success,
        items: [
          {
            ...success.items[0],
            status: "failed",
            destinationPath: null,
            message: "Missing folder",
          },
        ],
      })
      .mockRejectedValueOnce(new Error("Disconnected"))
    await mount({ workspaces })
    await select(workspaces[0].path)
    await copy()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Missing folder")
    expect(known().disabled).toBe(false)
    await select(workspaces[1].path)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await copy()
    expect(known().disabled).toBe(true)
    await select(workspaces[0].path)
    expect(container.textContent).toContain("Target project: /synthetic/two")
    expect(importSessions).toHaveBeenCalledTimes(2)
  })
  it("keeps source-busy confirmation blocked and supports explicitly chosen duplicate mode", async () => {
    await mount({ workspaces, sourceBusy: true })
    await select(workspaces[0].path)
    expect(button("Create copy").disabled).toBe(true)
    await mount({ workspaces, sourceBusy: false })
    const mode = container.querySelectorAll<HTMLSelectElement>("select")[1]
    await act(async () => {
      mode.value = "copy"
      mode.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await copy()
    expect(importSessions).toHaveBeenCalledExactlyOnceWith([
      { path: session.filePath, targetCwd: workspaces[0].path, mode: "copy" },
    ])
  })
  it("keeps folder choice when there are no known projects and localizes the selector", async () => {
    await mount({ workspaces: [] })
    expect(known()).toBeNull()
    expect(button("Choose project folder").disabled).toBe(false)
    await mount({ workspaces, language: "ru" })
    expect(container.querySelector(".session-copy-project-field")?.textContent).toContain(
      "Известный проект",
    )
    expect(known().options[0].textContent).toBe("Выбрать известный проект")
  })
  it("cancels without importing a selected project", async () => {
    await mount({ workspaces })
    await select(workspaces[0].path)
    await act(async () => button("Cancel").click())
    expect(closed).toHaveBeenCalledOnce()
    expect(importSessions).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })
})
