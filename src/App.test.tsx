/** @vitest-environment jsdom */

import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import App from "./App"
// Synthetic wire fixtures; Main verifies current Rust serialization independently.
import settingsWire from "./SessionCopy.settings-wire.json"
import * as api from "./api"
import { confirm, open } from "@tauri-apps/plugin-dialog"
import { listen, type EventCallback } from "@tauri-apps/api/event"
import * as nativeWindow from "@tauri-apps/api/window"
import { installClientUpdate } from "./clientUpdater"
import { t } from "./i18n"
import { clearSavedWorkTabs, readSavedWorkTabs, saveWorkTabs } from "./savedWorkTabs"
import { mutateNamedWorkSets, NAMED_WORK_SETS_KEY } from "./namedWorkSets"
import { readNextSteps, SESSION_NEXT_STEPS_KEY, mutateNextSteps } from "./sessionNextStepStore"
import { makeReferenceMark, referenceMarkKey, referenceMarksKey } from "./transcriptReferenceMarks"
import type { useProjectFolderDrop } from "./useProjectFolderDrop"
import type {
  BootstrapPayload,
  DesktopUpdateStatus,
  ResourceHealthSnapshot,
  SessionTranscript,
  SessionSummary,
  SettingsSavePayload,
  ImportBatchPayload,
  ImportSessionRequest,
  OmpConfigSnapshot,
  SingleInstanceEvent,
  PtySessionEvent,
  PtySessionTitleEvent,
  PtySelectionEvent,
  PtyRuntimeEvent,
  PtyExitEvent,
  TerminalStarted,
  TerminalTab,
} from "./types"

const shortcutInputFixtures = vi.hoisted(() => new WeakSet<Event>())
const updaterAction = vi.hoisted(() => ({ install: null as (() => void) | null }))
const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
const terminalReady = vi.hoisted(() => new Map<string, (terminalId: string) => void>())
const terminalExits = vi.hoisted(() => new Map<string, (event: PtyExitEvent) => void>())
const folderDrop = vi.hoisted(() => ({
  prepare: null as Parameters<typeof useProjectFolderDrop>[1] | null,
}))

// Only interactions explicitly driven by this fixture cross the shortcut's
// native input gate. Unmarked dispatchEvent events still use the real gate.
vi.mock("./projectShortcutInput", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./projectShortcutInput")>()
  return {
    ...actual,
    isNativeShortcutInput: (event: Event) =>
      shortcutInputFixtures.has(event) || actual.isNativeShortcutInput(event),
  }
})

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("./useProjectFolderDrop", () => ({
  useProjectFolderDrop(_platform: string, prepare: Parameters<typeof useProjectFolderDrop>[1]) {
    folderDrop.prepare = prepare
    return false
  },
}))

vi.mock("./useClientUpdater", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useClientUpdater")>()
  return {
    useClientUpdater(...args: Parameters<typeof actual.useClientUpdater>) {
      const updater = actual.useClientUpdater(...args)
      updaterAction.install = updater.install
      return updater
    },
  }
})

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  bootstrap: vi.fn(),
  resolveStartupWorkspace: vi.fn(),
  addWorkspace: vi.fn(),
  copyWorkspaceLaunchPreset: vi.fn(),
  reconnectWorkspace: vi.fn(),
  removeWorkspace: vi.fn(),
  deleteSession: vi.fn(),
  readSessionAnswers: vi.fn(),
  searchProjectDialogue: vi.fn(),
  saveWorkspaceSelection: vi.fn(),
  loadOmpConfig: vi.fn(),
  saveSettingsBundle: vi.fn(),
  startTerminal: vi.fn(),
  captureSavedWorkTabStamps: vi.fn(),
  desktopUpdateStatus: vi.fn(),
  desktopUpdateCheck: vi.fn(),
  desktopUpdateReconcileSettings: vi.fn(),
  switchTerminal: vi.fn(),
  sendSwitchInputRecovery: vi.fn(),
  discardSwitchInputRecovery: vi.fn(),
  setTerminalPrimaryProviderPin: vi.fn(),
  setWorkspaceFavorite: vi.fn(),
  checkOmpUpdate: vi.fn().mockResolvedValue({ hasUpdate: false }),
  sampleResourceHealth: vi.fn().mockRejectedValue(new Error("No resource sample in this fixture")),
}))
vi.mock("./clientUpdater", () => ({
  installClientUpdate: vi.fn(),
}))
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn().mockResolvedValue("0.9.3") }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => undefined) }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn(), open: vi.fn() }))
vi.mock("./TerminalView", () => ({
  TerminalView: ({
    tab,
    active,
    focusRequestSequence,
    onReady,
    onExit,
  }: {
    tab: TerminalTab
    active: boolean
    focusRequestSequence: number
    onReady: (terminalId: string) => void
    onExit: (event: PtyExitEvent) => void
  }) => {
    terminalReady.set(tab.id, onReady)
    terminalExits.set(tab.id, onExit)
    return (
      <div
        data-terminal-id={tab.id}
        data-runtime-activity={tab.activity}
        data-runtime-model={tab.currentModel ?? ""}
        data-runtime-model-role={tab.currentModelRole ?? ""}
        data-response-version={tab.completedResponseVersion ?? 0}
        data-active={active}
        data-focus-sequence={focusRequestSequence}
      />
    )
  },
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function titleSource(session: PtySessionEvent["session"], scope = 1) {
  const { id, cwd, createdAt, filePath: sessionPath } = session
  return { scope, sessionPath, sourceIdentity: { id, cwd, createdAt, filePath: sessionPath } }
}

function deletionDialog(): HTMLElement {
  const panel = document.querySelector<HTMLElement>(".session-deletion-dialog")
  if (!panel) throw new Error("Missing session deletion dialog")
  return panel
}

function deletionMessage(): string {
  const panel = deletionDialog()
  return [
    panel.querySelector(".session-deletion-target")?.textContent,
    "",
    panel.querySelector(".session-deletion-warning")?.textContent,
    "",
    panel.querySelector(".session-deletion-folder")?.textContent,
    panel.querySelector(".session-deletion-created")?.textContent,
  ].join("\n")
}

async function answerDeletion(accepted: boolean, reclaim = false) {
  const panel = deletionDialog()
  if (accepted && reclaim) {
    await act(async () =>
      panel.querySelector<HTMLInputElement>(".session-deletion-reclaim-check input")!.click(),
    )
  }
  await act(async () =>
    panel
      .querySelector<HTMLButtonElement>(
        accepted ? ".session-deletion-accept" : ".session-deletion-cancel",
      )!
      .click(),
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

function config(id: string): OmpConfigSnapshot {
  const model = {
    provider: "provider",
    id,
    selector: `provider/${id}`,
    name: id,
    available: true,
    status: "ready",
    detail: null,
    thinking: ["medium"],
  }
  return {
    roles: [
      {
        role: "default",
        selector: model.selector,
        model,
        available: true,
        status: "ready",
        detail: null,
      },
    ],
    models: [model],
    agents: [],
    agentSettingsSupported: false,
    accounts: [],
    advisorEnabled: false,
    autoResume: false,
    defaultThinkingLevel: "medium",
    modelFallbackEnabled: true,
    fallbackChains: {},
    proxyProviders: [],
    disabledProviders: [],
    usageObservedAt: null,
    providerEnvKeys: [],
    credentials: [],
    warnings: [],
  }
}

const desktopUpdate: DesktopUpdateStatus = {
  policyState: "ready",
  includePrereleases: false,
  revision: "1",
  checking: false,
  installState: "idle",
  installed: null,
  update: {
    candidateId: "fixture-desktop",
    version: "99.0.0",
    date: null,
    body: null,
    prerelease: false,
    releaseId: "fixture-release",
    releaseUrl: "https://github.com/Omnividente/omp-desktop/releases/tag/v99.0.0",
  },
}

const bootstrap: BootstrapPayload = {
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
    desktopTheme: "dark",
    desktopUpdatePrereleases: false,
    completedAnswersExpandFill: false,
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
const started: TerminalStarted = {
  terminalId: "terminal-1",
  processId: 101,
  cwd: "C:/fixture/project",
}

function workspacePayload(...names: string[]): BootstrapPayload {
  return {
    ...bootstrap,
    workspaces: names.map((name) => ({
      ...bootstrap.workspaces[0],
      key: name.toLowerCase(),
      path: `C:/fixture/${name}`,
      name,
    })),
    sessions: names.map((name) => ({
      ...bootstrap.sessions[0],
      id: `session-${name}`,
      title: `${name} session`,
      projectKey: name.toLowerCase(),
      cwd: `C:/fixture/${name}`,
      filePath: `C:/fixture/sessions/${name}.jsonl`,
    })),
  }
}

const pendingWorkspaceDeliveries = new Set<() => void>()

async function workspaceBackend(initial: BootstrapPayload) {
  const actual = await vi.importActual<typeof api>("./api")
  vi.mocked(api.bootstrap).mockImplementation(actual.bootstrap)
  vi.mocked(api.addWorkspace).mockImplementation(actual.addWorkspace)
  vi.mocked(api.removeWorkspace).mockImplementation(actual.removeWorkspace)
  vi.mocked(api.setWorkspaceFavorite).mockImplementation(actual.setWorkspaceFavorite)
  let persisted = initial
  const held: {
    command: string
    path: string | undefined
    delivery: Promise<void>
    failure?: Error
  }[] = []

  invokeMock.mockImplementation(
    (
      command: string,
      args?: {
        path?: string
        name?: string
        favorite?: boolean
        requests?: ImportSessionRequest[]
      },
    ) => {
      if (command === "bootstrap") return Promise.resolve(persisted)
      const response = held.find((item) => item.command === command && item.path === args?.path)
      let result: BootstrapPayload | ImportBatchPayload = persisted
      if (!response?.failure) {
        switch (command) {
          case "rename_workspace":
            persisted = {
              ...persisted,
              workspaces: persisted.workspaces.map((workspace) =>
                workspace.path === args?.path ? { ...workspace, name: args.name! } : workspace,
              ),
            }
            break
          case "set_workspace_favorite":
            persisted = {
              ...persisted,
              workspaces: persisted.workspaces.flatMap((workspace) =>
                workspace.path !== args?.path
                  ? [workspace]
                  : workspace.favoriteUnavailable && !args.favorite
                    ? []
                    : [{ ...workspace, favorite: args.favorite }],
              ),
            }
            break
          case "remove_workspace":
            persisted = {
              ...persisted,
              workspaces: persisted.workspaces.filter((workspace) => workspace.path !== args?.path),
              sessions: persisted.sessions.filter((session) => session.cwd !== args?.path),
            }
            break
          case "add_workspace": {
            const added = workspacePayload(args!.path!.split("/").at(-1)!)
            persisted = {
              ...persisted,
              workspaces: [...persisted.workspaces, ...added.workspaces],
              sessions: [...persisted.sessions, ...added.sessions],
            }
            break
          }
          case "import_sessions": {
            const request = args!.requests![0]
            const workspace = persisted.workspaces.find((item) => item.path === request.targetCwd)!
            persisted = {
              ...persisted,
              sessions: [
                ...persisted.sessions,
                {
                  ...bootstrap.sessions[0],
                  id: "imported-session",
                  title: "Imported session",
                  projectKey: workspace.key,
                  cwd: workspace.path,
                  filePath: "C:/fixture/sessions/imported.jsonl",
                },
              ],
            }
            result = {
              bootstrap: persisted,
              items: [
                {
                  sourcePath: request.path,
                  destinationPath: "C:/fixture/sessions/imported.jsonl",
                  status: "imported",
                  message: null,
                },
              ],
            }
            break
          }
          default:
            throw new Error(`Unexpected workspace fixture command: ${command}`)
        }
        if (command !== "import_sessions") result = persisted
      }
      // Commit now, deliver the captured snapshot later. Bootstrap always reads persisted state.
      return (response?.delivery ?? Promise.resolve()).then(() => {
        if (response?.failure) throw response.failure
        return result
      })
    },
  )

  return {
    hold(command: string, path?: string, failure?: Error) {
      const delivery = deferred<void>()
      held.push({ command, path, delivery: delivery.promise, failure })
      const deliver = () => {
        pendingWorkspaceDeliveries.delete(deliver)
        delivery.resolve(undefined)
      }
      pendingWorkspaceDeliveries.add(deliver)
      return deliver
    },
  }
}

describe("App lifecycle serialization", () => {
  it("finds the earliest saved schedule across 24 visible projects without switching project or another read", async () => {
    const names = Array.from({ length: 24 }, (_, i) => "Project " + String(i + 1).padStart(2, "0"))
    const payload = workspacePayload(...names)
    const snapshot: BootstrapPayload = {
      ...payload,
      settings: { ...payload.settings, language: "en", lastWorkspace: payload.workspaces[0].path },
      runtime: { ...payload.runtime, language: "en" },
      workspaces: payload.workspaces.map((workspace, i) => ({
        ...workspace,
        name: i === 12 || i === 23 ? "Repeated name" : workspace.name,
      })),
      sessions: payload.sessions.map((session, i) => ({
        ...session,
        hasMessages: i !== 23,
        savedSchedule: {
          count: i === 23 ? 3 : 1,
          earliestDueAt: Date.UTC(2026, 11, 24, 12) + (24 - i) * 60_000,
        },
      })),
    }
    vi.mocked(api.bootstrap).mockResolvedValue(snapshot)
    await act(async () => root.render(<App />))
    const trigger = element<HTMLButtonElement>('[aria-label="Scheduled prompts"]')
    await act(async () => trigger.click())
    const dialog = element<HTMLElement>(".scheduled-sessions-panel")
    const titles = () => [...dialog.querySelectorAll("ol li strong")].map((row) => row.textContent)
    expect(titles()).toEqual([names[0] + " session"])
    const readCount = vi.mocked(api.bootstrap).mock.calls.length
    const configCount = vi.mocked(api.loadOmpConfig).mock.calls.length
    const ipcCount = invokeMock.mock.calls.length
    const selectionCount = vi.mocked(api.saveWorkspaceSelection).mock.calls.length
    const scope = dialog.querySelector<HTMLSelectElement>("select")
    expect(scope).not.toBeNull()
    const all = [...scope!.options].find((option) => option.textContent === "All visible projects")
    expect(all).toBeDefined()
    act(() => {
      scope!.focus()
      scope!.value = all!.value
      scope!.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(titles()).toEqual(names.reverse().map((name) => name + " session"))
    expect(dialog.querySelector("ol li")?.textContent).toContain(snapshot.workspaces[23].path)
    expect(dialog.querySelector("ol li")?.textContent).toContain("Repeated name")
    expect(dialog.querySelector("ol li")?.textContent).toContain("3 saved")
    expect(dialog.textContent).toContain("Sessions shown with saved queues: 24.")
    expect(document.activeElement).toBe(scope)
    act(() => {
      scope!.value = "project"
      scope!.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(titles()).toEqual([snapshot.sessions[0].title])
    expect(document.activeElement).toBe(scope)
    expect(element(".project-item.is-active").textContent).toContain(snapshot.workspaces[0].name)
    expect(api.bootstrap).toHaveBeenCalledTimes(readCount)
    expect(api.loadOmpConfig).toHaveBeenCalledTimes(configCount)
    expect(api.saveWorkspaceSelection).toHaveBeenCalledTimes(selectionCount)
    expect(invokeMock).toHaveBeenCalledTimes(ipcCount)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  async function toggleScanWarnings() {
    await act(async () => element<HTMLButtonElement>(".app-warning-toggle").click())
  }

  it("exposes a native disclosure and the complete named list only when expanded", async () => {
    const warnings = [
      { path: "A & B.jsonl", message: "Missing session header" },
      { path: "A & B.jsonl", message: "Cannot read file" },
      { path: "C.jsonl", message: "Unexpected record" },
    ]
    vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessionWarnings: warnings })
    await act(async () => root.render(<App />))
    const group = element<HTMLElement>(".app-session-warnings")
    const toggle = group.querySelector<HTMLButtonElement>("button")!
    expect(toggle).not.toBeNull()
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(group.getAttribute("role")).toBe("group")
    expect(group.getAttribute("aria-labelledby")).toBe(toggle.id)
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!
    expect(group.contains(panel)).toBe(true)
    expect(panel.hidden).toBe(true)
    expect(panel.childElementCount).toBe(0)
    await toggleScanWarnings()
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(panel.hidden).toBe(false)
    const list = panel.querySelector('[role="list"]')!
    expect(list).not.toBeNull()
    const rows = [...list.querySelectorAll('[role="listitem"]')]
    expect(rows).toHaveLength(3)
    const names = new Set<string>()
    for (const [index, row] of rows.entries()) {
      const ids = row.getAttribute("aria-labelledby")!.split(" ")
      expect(ids).toHaveLength(2)
      const action = row.querySelector("button")!
      expect(action.getAttribute("aria-describedby")).toBe(ids.join(" "))
      for (const [id, value] of ids.map((id, i) => [
        id,
        [warnings[index].path, warnings[index].message][i],
      ])) {
        const node = document.getElementById(id)!
        expect(row.contains(node)).toBe(true)
        expect(node.textContent).toBe(value)
        expect(names.has(id)).toBe(false)
        names.add(id)
      }
    }
    rows[2].querySelector("button")!.focus()
    await toggleScanWarnings()
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(panel.hidden).toBe(true)
    expect(panel.childElementCount).toBe(0)
    expect(document.activeElement).toBe(toggle)
    expect(api.bootstrap).toHaveBeenCalledTimes(1)
  })

  it("keeps a moved focused warning visible without scrolling for other controls or unchanged scans", async () => {
    const scan = (paths: string[]) => ({
      ...bootstrap,
      sessionWarnings: paths.map((path) => ({ path, message: "Unreadable" })),
    })
    let snapshot = scan(["a", "b", "c"])
    vi.mocked(api.bootstrap).mockImplementation(async () => snapshot)
    await act(async () => root.render(<App />))
    await toggleScanWarnings()
    const active = element<HTMLButtonElement>(".app-session-warnings li:nth-child(2) button")
    const pane = element<HTMLElement>(".app-notices")
    const bounds = (top: number, bottom: number) => new DOMRect(0, top, 300, bottom - top)
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(() => bounds(0, 100))
    const rect = vi
      .spyOn(active, "getBoundingClientRect")
      .mockImplementation(() => bounds(200, 230))
    const scroll = vi.fn()
    active.scrollIntoView = scroll
    const refresh = async (paths: string[]) => {
      snapshot = scan(paths)
      await act(async () => element('button[title="Обновить список"]').click())
    }
    active.focus()
    await refresh(["c", "a", "b"])
    expect(document.activeElement).toBe(active)
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest", inline: "nearest" })
    scroll.mockClear()
    await refresh(["c", "a", "b"])
    expect(scroll).not.toHaveBeenCalled()
    rect.mockImplementation(() => bounds(-20, 10))
    await refresh(["added", "c", "a", "b"])
    expect(scroll).toHaveBeenCalledOnce()
    scroll.mockClear()
    rect.mockImplementation(() => bounds(10, 40))
    await refresh(["b", "added", "c", "a"])
    expect(scroll).not.toHaveBeenCalled()
    const main = element<HTMLElement>("#workspace-main")
    main.focus()
    rect.mockImplementation(() => bounds(250, 280))
    await refresh(["added", "c", "a", "b"])
    expect(scroll).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(main)
  })

  it("builds scan warning details only while open, from the latest scan", async () => {
    const scan = (paths: string[]) => ({
      ...bootstrap,
      sessionWarnings: paths.map((path) => ({ path, message: `Unreadable: ${path}` })),
    })
    let snapshot = scan(["old.jsonl"])
    vi.mocked(api.bootstrap).mockImplementation(async () => snapshot)
    await act(async () => root.render(<App />))
    const summary = element<HTMLButtonElement>(".app-warning-toggle")
    const details = summary.closest(".app-session-warnings")!
    expect(summary.textContent).toBe("Часть истории недоступна: 1")
    expect(details.querySelector("ul, .app-warning-actions, li button")).toBeNull()

    snapshot = scan(["first.jsonl", "last.jsonl"])
    await act(async () => element('button[title="Обновить список"]').click())
    expect(details.querySelector("li, .app-warning-actions, li button")).toBeNull()
    expect(summary.textContent).toBe("Часть истории недоступна: 2")
    summary.focus()
    await toggleScanWarnings()
    expect(document.activeElement).toBe(summary)
    expect([...details.querySelectorAll("li strong")].map((el) => el.textContent)).toEqual([
      "first.jsonl",
      "last.jsonl",
    ])
    expect(details.textContent).toContain("Unreadable: last.jsonl")
    expect(api.bootstrap).toHaveBeenCalledTimes(2)
    const last = element<HTMLButtonElement>(".app-session-warnings li:last-child button")
    const reveal = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: reveal })
    try {
      await act(async () => last.click())
      expect(reveal).toHaveBeenCalledExactlyOnceWith(
        "plugin:opener|reveal_item_in_dir",
        { paths: ["last.jsonl"] },
        undefined,
      )
    } finally {
      vi.unstubAllGlobals()
    }
    expect(api.bootstrap).toHaveBeenCalledTimes(2)

    last.focus()
    snapshot = scan(["last.jsonl", "last.jsonl", "extra.jsonl"])
    await act(async () => element('button[title="Обновить список"]').click())
    expect(details.querySelectorAll("li")).toHaveLength(3)
    expect(details.querySelector("li button")).toBe(last)
    expect(document.activeElement).toBe(last)
    const duplicate = element<HTMLButtonElement>(".app-session-warnings li:nth-child(2) button")
    duplicate.focus()
    snapshot = scan(["last.jsonl", "extra.jsonl"])
    snapshot.sessionWarnings[0].message = "Changed read error"
    await act(async () => element('button[title="Обновить список"]').click())
    expect(details.querySelector("li span")?.textContent).toBe("Changed read error")
    expect(document.activeElement).toBe(last)

    const retry = element<HTMLButtonElement>(".app-warning-actions button")
    const pending = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(pending.promise)
    retry.focus()
    await act(async () => retry.click())
    await act(async () => retry.click())
    expect(api.bootstrap).toHaveBeenCalledTimes(5)
    snapshot = scan(["updated.jsonl"])
    await act(async () => pending.resolve(snapshot))
    expect(summary.getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(retry)
    expect(details.querySelector("li span")?.textContent).toBe("Unreadable: updated.jsonl")
    expect(details.textContent).not.toContain("last.jsonl")
    element<HTMLButtonElement>(".app-session-warnings li button").focus()
    snapshot = scan(["replacement.jsonl"])
    await act(async () => element('button[title="Обновить список"]').click())
    expect(document.activeElement).toBe(summary)
    expect(details.querySelector("li strong")?.textContent).toBe("replacement.jsonl")
    await toggleScanWarnings()
    expect(details.querySelector("li, .app-warning-actions, li button")).toBeNull()
    await toggleScanWarnings()
    expect(details.querySelectorAll("li")).toHaveLength(1)
    expect(api.bootstrap).toHaveBeenCalledTimes(6)

    vi.mocked(api.bootstrap).mockRejectedValueOnce(new Error("Fixture scan failure"))
    await act(async () => element<HTMLButtonElement>(".app-warning-actions button").click())
    expect(document.body.textContent).toContain("Fixture scan failure")
    expect(details.querySelector("li strong")?.textContent).toBe("replacement.jsonl")
    snapshot = scan([])
    element<HTMLButtonElement>(".app-session-warnings li button").focus()
    await act(async () => element<HTMLButtonElement>(".app-warning-actions button").click())
    expect(container.querySelector(".app-session-warnings")).toBeNull()
    expect(document.activeElement).toBe(element("#workspace-main"))
    snapshot = scan(["new.jsonl"])
    await act(async () => element('button[title="Обновить список"]').click())
    expect(element(".app-warning-toggle").getAttribute("aria-expanded")).toBe("false")
    expect(container.querySelector(".app-session-warnings li")).toBeNull()
  })

  it.each([
    "file",
    "directory",
    "unrelated-warning",
    "authoritative-missing",
    "manual-selection",
    "project-override",
  ] as const)("research partial scan selection recovery: %s", async (mode) => {
    const latest = { ...bootstrap.sessions[0], updatedAt: 2 }
    const older = {
      ...latest,
      id: "partial-scan-older",
      title: "Older scan recovery target",
      filePath: "C:/fixture/sessions/older-scan.jsonl",
      updatedAt: 1,
    }
    const complete = {
      ...bootstrap,
      workspaces: [
        ...bootstrap.workspaces,
        { ...bootstrap.workspaces[0], key: "other", path: "C:/fixture/other", name: "Other" },
      ],
      sessions: [latest, older],
    }
    let snapshot: BootstrapPayload = complete
    vi.mocked(api.bootstrap).mockImplementation(async () => snapshot)
    await act(async () => root.render(<App />))
    const choose = async (title: string) => {
      const row = [...container.querySelectorAll<HTMLButtonElement>(".session-select")].find(
        (item) => item.getAttribute("aria-label") === title,
      )
      expect(row).toBeDefined()
      await act(async () => row!.click())
    }
    const externalRefresh = async () => {
      const subscription = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "single-instance")
      expect(subscription).toBeDefined()
      const receive = subscription![1] as EventCallback<SingleInstanceEvent>
      await act(async () => {
        receive({ event: "single-instance", id: 902, payload: { workspace: null, error: null } })
      })
    }
    await choose(older.title)
    expect(element(".session-item.is-selected").textContent).toContain(older.title)
    snapshot = {
      ...complete,
      sessions: [latest],
      sessionWarnings: [
        {
          path:
            mode === "directory"
              ? "C:/fixture/sessions"
              : mode === "unrelated-warning"
                ? "C:/fixture/sessions/unrelated.jsonl"
                : older.filePath,
          message: "Synthetic temporary read failure",
        },
      ],
    }
    await externalRefresh()
    expect(container.querySelector(".session-item.is-selected")).toBeNull()
    expect(container.querySelector(`[aria-label="${older.title}"]`)).toBeNull()
    expect(element(".workspace-resume").textContent).toBe("Продолжить последнюю")
    await toggleScanWarnings()
    expect(element(".app-session-warnings").textContent).toContain(
      "Synthetic temporary read failure",
    )
    expect(api.startTerminal).not.toHaveBeenCalled()

    if (mode === "manual-selection") await choose(latest.title)
    if (mode === "project-override") {
      await act(async () => element('.project-item[aria-label^="Other,"]').click())
      await act(async () => element('.project-item[aria-label^="Fixture,"]').click())
    }
    if (mode === "authoritative-missing") {
      snapshot = { ...complete, sessions: [latest], sessionWarnings: [] }
      await act(async () => element<HTMLButtonElement>(".app-warning-actions button").click())
      expect(container.querySelector(".app-session-warnings")).toBeNull()
      expect(container.querySelector(".session-item.is-selected")).toBeNull()
    }
    snapshot = complete
    if (mode === "authoritative-missing") await externalRefresh()
    else await act(async () => element<HTMLButtonElement>(".app-warning-actions button").click())
    expect(container.querySelector(".app-session-warnings")).toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
    if (mode === "authoritative-missing" || mode === "project-override") {
      expect(container.querySelector(".session-item.is-selected")).toBeNull()
      expect(element(".workspace-resume").textContent).toBe("Продолжить последнюю")
    } else {
      const expected = mode === "manual-selection" ? latest : older
      expect(element(".session-item.is-selected").textContent).toContain(expected.title)
      expect(element(".workspace-resume").textContent).toBe(
        mode === "manual-selection" ? "Продолжить последнюю" : "Продолжить выбранную",
      )
      await act(async () => element<HTMLButtonElement>(".workspace-resume").click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        expected.cwd,
        expected.filePath,
        120,
        36,
        null,
        false,
      )
    }
  })

  it.each(["cancel", "failure", "success", "newer-selection"] as const)(
    "research partial scan deletion selection: %s",
    async (mode) => {
      const latest = { ...bootstrap.sessions[0], updatedAt: 2 }
      const older = {
        ...latest,
        id: "delete-older",
        title: "Older delete target",
        filePath: "C:/fixture/sessions/delete-older.jsonl",
        updatedAt: 1,
      }
      const complete = { ...bootstrap, sessions: [latest, older] }
      let snapshot: BootstrapPayload = complete
      vi.mocked(api.bootstrap).mockImplementation(async () => snapshot)
      const deletion = deferred<BootstrapPayload>()
      vi.mocked(api.deleteSession).mockReturnValue(deletion.promise)
      vi.mocked(confirm).mockResolvedValue(mode !== "cancel")
      await act(async () => root.render(<App />))
      const select = (title: string) =>
        [...container.querySelectorAll<HTMLButtonElement>(".session-select")].find(
          (row) => row.getAttribute("aria-label") === title,
        )!
      await act(async () => select(older.title).click())
      const row = select(older.title).closest(".session-item")!
      await act(async () => row.querySelector<HTMLButtonElement>(".session-delete")!.click())
      await answerDeletion(mode !== "cancel")
      if (mode === "cancel") {
        expect(api.deleteSession).not.toHaveBeenCalled()
      } else {
        expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(older.filePath, false)
        if (mode === "newer-selection") await act(async () => select(latest.title).click())
        if (mode === "failure") {
          await act(async () => deletion.reject(new Error("Synthetic deletion refused")))
        } else {
          snapshot = {
            ...complete,
            sessions: [latest],
            sessionWarnings: [
              {
                path: "C:/fixture/sessions/unrelated.jsonl",
                message: "Synthetic unrelated scan warning",
              },
            ],
          }
          await act(async () => deletion.resolve(snapshot))
          if (mode === "success")
            expect(container.querySelector(".session-item.is-selected")).toBeNull()
          else expect(element(".session-item.is-selected").textContent).toContain(latest.title)
        }
      }
      // A later visible same-path entry must not revive an explicitly deleted selection.
      snapshot = complete
      const subscription = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "single-instance")!
      const receive = subscription[1] as EventCallback<SingleInstanceEvent>
      await act(async () =>
        receive({ event: "single-instance", id: 903, payload: { workspace: null, error: null } }),
      )
      if (mode === "success")
        expect(container.querySelector(".session-item.is-selected")).toBeNull()
      else
        expect(element(".session-item.is-selected").textContent).toContain(
          mode === "newer-selection" ? latest.title : older.title,
        )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  let root: Root
  let container: HTMLDivElement
  let previousDocumentLanguage: string | null

  it.each(["navigation", "newer-cache", "removed"] as const)(
    "reconciles an explicit worktree add without launching or undoing newer navigation (%s)",
    async (mode) => {
      const initial = workspacePayload("Alpha", "Beta")
      initial.workspaces = initial.workspaces.map((workspace) => ({ ...workspace, pinned: true }))
      const source = initial.workspaces[0].path
      const worktree = { id: "linked", path: "C:/fixture/linked worktree", branch: "review" }
      const added = {
        ...initial.workspaces[0],
        key: "linked worktree",
        name: "Linked worktree",
        path: worktree.path,
      }
      const registration = {
        workspace: added,
        recentWorkspaces: [worktree.path, source, initial.workspaces[1].path],
        hiddenWorkspaces: [] as string[],
      }
      const add = deferred<api.WorktreeAddResult>()
      const ordinary = invokeMock.getMockImplementation()
      invokeMock.mockImplementation((command, args) => {
        if (command === "list_project_worktrees")
          return Promise.resolve({ rows: [worktree], partial: false })
        if (command === "add_project_worktree") return add.promise
        if (command === "read_project_worktree_registration")
          return Promise.resolve(mode === "removed" ? null : registration)
        return ordinary?.(command, args)
      })
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      await act(async () => root.render(<App />))
      await act(async () => element(".project-worktrees > button").click())
      await act(async () => element(".project-worktree-add").click())
      expect(invokeMock).toHaveBeenCalledWith(
        "add_project_worktree",
        {
          workspacePath: source,
          worktreeId: worktree.id,
          path: worktree.path,
        },
        undefined,
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () => element('button.project-item[aria-label^="Beta,"]').click())
      await act(async () => element(".project-worktrees > button").click())
      await act(async () => element(".project-worktree-add").click())
      expect(container.querySelector(".project-worktrees [role=status]")?.textContent).toContain(
        "предыдущего добавления",
      )
      expect(
        invokeMock.mock.calls.filter(([name]) => name === "add_project_worktree"),
      ).toHaveLength(1)
      if (mode !== "navigation") {
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...initial,
          workspaces: initial.workspaces.map((item) =>
            item.key === "beta" ? { ...item, name: "Beta newer" } : item,
          ),
        })
        await act(async () => element('button[title="Обновить список"]').click())
      }
      const initialLoads = vi.mocked(api.bootstrap).mock.calls.length
      await act(async () => add.resolve({ kind: "added", registration }))
      expect(api.bootstrap).toHaveBeenCalledTimes(initialLoads)
      expect(
        invokeMock.mock.calls.filter(([name]) => name === "read_project_worktree_registration"),
      ).toHaveLength(mode === "navigation" ? 0 : 1)
      expect(element("button.project-item.is-active").textContent).toContain(
        mode === "navigation" ? "Beta" : "Beta newer",
      )
      expect(
        Boolean(container.querySelector('button.project-item[aria-label^="Linked worktree,"]')),
      ).toBe(mode !== "removed")
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  function element<T extends HTMLElement = HTMLButtonElement>(selector: string): T {
    const found = container.querySelector<T>(selector) ?? document.body.querySelector<T>(selector)
    expect(found, selector).not.toBeNull()
    return found!
  }
  function installButton() {
    const button = [
      ...container.querySelectorAll<HTMLButtonElement>(".update-toast .primary"),
    ].find((candidate) => candidate.textContent === "Установить и перезапустить")
    expect(button).toBeDefined()
    return button!
  }

  it.each(["after-ack", "before-ack", "pinned", "unknown-terminal"] as const)(
    "handles generated discovery titles at the launch boundary (%s)",
    async (mode) => {
      const projects = workspacePayload("Alpha")
      if (mode === "pinned") {
        projects.sessions[0] = {
          ...projects.sessions[0],
          title: "Fixed synthetic title",
          pinnedTitle: "Fixed synthetic title",
        }
      }
      const beforeAck = mode !== "after-ack"
      const receivesGeneratedTitle = mode === "after-ack" || mode === "before-ack"
      const initial = { ...projects, sessions: [] }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      const launch = deferred<TerminalStarted>()
      const refresh = deferred<BootstrapPayload>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-new").click())

      const receiveSession = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
      const receiveTitle = vi
        .mocked(listen)
        .mock.calls.find(
          ([name]) => name === "pty-session-title",
        )![1] as EventCallback<PtySessionTitleEvent>
      const title = "Generated while start is pending"
      vi.mocked(api.bootstrap).mockReturnValueOnce(refresh.promise)
      await act(async () =>
        receiveSession({
          event: "pty-session",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            toolApprovalScope: 1,
            session: projects.sessions[0],
          },
        }),
      )
      expect(container.querySelector(".terminal-tab")).toBeNull()
      expect(
        container.querySelector(`.session-select[aria-label="${projects.sessions[0].title}"]`),
      ).not.toBeNull()

      const sendTitle = () =>
        act(async () =>
          receiveTitle({
            event: "pty-session-title",
            id: 2,
            payload: {
              ...titleSource(projects.sessions[0]),
              terminalId: mode === "unknown-terminal" ? "another-terminal" : started.terminalId,
              title,
            },
          }),
        )
      if (beforeAck) await sendTitle()
      await act(async () =>
        launch.resolve({ ...started, toolApprovalScope: 1, cwd: "C:/fixture/Alpha" }),
      )
      if (!beforeAck) await sendTitle()
      await act(async () => refresh.resolve(projects))

      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      const rail = (name: string) =>
        container.querySelector(`.session-select[aria-label="${name}"]`)
      expect([
        element(".terminal-tab-label").textContent,
        rail(title) !== null,
        rail(projects.sessions[0].title) !== null,
      ]).toEqual(
        receivesGeneratedTitle ? [title, true, false] : [projects.sessions[0].title, false, true],
      )
    },
  )

  it.each([true, false])(
    "preserves runtime activity received before the launch acknowledgement (flushBefore=%s)",
    async (flushBefore) => {
      const launch = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValue(launch.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".new-session-button").click())
      const frames: FrameRequestCallback[] = []
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        frames.push(callback)
        return frames.length
      })
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === "pty-runtime")![1] as EventCallback<PtyRuntimeEvent>
      await act(async () => {
        receive({
          event: "pty-runtime",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            kind: "activity",
            activity: "thinking",
            model: "provider/model-live",
            modelRole: "default",
            thinkingLevel: "high",
            configuredThinkingLevel: "high",
            errorMessage: null,
            fallbackFrom: null,
            fallbackTo: null,
            fallbackRole: null,
            resolvedModelIsFallback: null,
          },
        })
      })
      if (flushBefore) await act(async () => frames.splice(0).forEach((callback) => callback(0)))
      expect(container.querySelector(".terminal-tab")).toBeNull()
      await act(async () => launch.resolve(started))
      await act(async () => frames.splice(0).forEach((callback) => callback(0)))
      expect(
        element(`[data-terminal-id="${started.terminalId}"]`).getAttribute("data-runtime-activity"),
      ).toBe("thinking")
      expect(
        element(`[data-terminal-id="${started.terminalId}"]`).getAttribute("data-runtime-model"),
      ).toBe("provider/model-live")
    },
  )

  it.each(["success", "reject"] as const)(
    "isolates early completion from later publication (%s)",
    async (outcome) => {
      const launch = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".new-session-button").click())
      const frames: FrameRequestCallback[] = []
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        frames.push(callback)
        return frames.length
      })
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === "pty-runtime")![1] as EventCallback<PtyRuntimeEvent>
      const send = (activity: "idle" | "thinking", model: string | null = null) =>
        receive({
          event: "pty-runtime",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            kind: "activity",
            activity,
            model,
            modelRole: null,
            thinkingLevel: null,
            configuredThinkingLevel: null,
            errorMessage: null,
            fallbackFrom: null,
            fallbackTo: null,
            fallbackRole: null,
            resolvedModelIsFallback: null,
          },
        })
      await act(async () => {
        send("idle")
        send("idle")
      })
      await act(async () => frames.splice(0).forEach((callback) => callback(0)))
      await act(async () => send("idle"))
      if (outcome === "success") await act(async () => launch.resolve(started))
      else {
        await act(async () => launch.reject(new Error("Synthetic launch failure")))
        vi.mocked(api.startTerminal).mockResolvedValueOnce(started)
        await act(async () => element(".new-session-button").click())
      }
      await act(async () => frames.splice(0).forEach((callback) => callback(0)))
      const pane = element(`[data-terminal-id="${started.terminalId}"]`)
      expect(pane.getAttribute("data-response-version")).toBe(outcome === "success" ? "3" : "0")
      await act(async () => send("thinking", "provider/newer"))
      await act(async () => frames.splice(0).forEach((callback) => callback(0)))
      expect(pane.getAttribute("data-runtime-activity")).toBe("thinking")
      expect(pane.getAttribute("data-runtime-model")).toBe("provider/newer")
      expect(pane.getAttribute("data-response-version")).toBe(outcome === "success" ? "3" : "0")
    },
  )

  it("does not retain orphan runtime state outside a pending session launch", async () => {
    await act(async () => root.render(<App />))
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-runtime")![1] as EventCallback<PtyRuntimeEvent>
    await act(async () =>
      receive({
        event: "pty-runtime",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          kind: "activity",
          activity: "thinking",
          model: "provider/orphan",
          modelRole: null,
          thinkingLevel: null,
          configuredThinkingLevel: null,
          errorMessage: null,
          fallbackFrom: null,
          fallbackTo: null,
          fallbackRole: null,
          resolvedModelIsFallback: null,
        },
      }),
    )
    await act(async () => frames.splice(0).forEach((callback) => callback(0)))
    await act(async () => element(".new-session-button").click())
    expect(
      element(`[data-terminal-id="${started.terminalId}"]`).getAttribute("data-runtime-activity"),
    ).toBe("idle")
    expect(
      element(`[data-terminal-id="${started.terminalId}"]`).getAttribute("data-runtime-model"),
    ).not.toBe("provider/orphan")
  })

  it("composes early runtime, bounded batches, live title, and workspace navigation", async () => {
    const projects = workspacePayload("Alpha", "Beta")
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    const launch = deferred<TerminalStarted>()
    const refresh = deferred<BootstrapPayload>()
    vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="Alpha,"]').click())
    await act(async () => element(".workspace-new").click())
    const scheduler = runtimeScheduler()
    const send = runtimeInput()
    await act(async () => element('.project-item[aria-label^="Beta,"]').click())
    await act(async () => element('.session-select[aria-label="Beta session"]').click())
    const search = element<HTMLInputElement>(".project-sessions .search-box input")
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "Beta",
      )
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const receiveSession = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
    const receiveTitle = vi
      .mocked(listen)
      .mock.calls.find(
        ([name]) => name === "pty-session-title",
      )![1] as EventCallback<PtySessionTitleEvent>
    vi.mocked(api.bootstrap).mockReturnValueOnce(refresh.promise)
    await act(async () => {
      receiveSession({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          toolApprovalScope: 1,
          session: projects.sessions[0],
        },
      })
      send({ kind: "modelChange", model: "provider/live", activity: "thinking" })
      for (let i = 0; i < 130; i++) send({ activity: "idle" })
      receiveTitle({
        event: "pty-session-title",
        id: 2,
        payload: {
          ...titleSource(projects.sessions[0]),
          terminalId: started.terminalId,
          title: "Live title before acknowledgement",
        },
      })
    })
    expect(container.querySelector(".terminal-tab")).toBeNull()
    expect(search.value).toBe("Beta")
    await act(async () =>
      launch.resolve({ ...started, toolApprovalScope: 1, cwd: "C:/fixture/Alpha" }),
    )
    await act(async () => scheduler.flush())
    await act(async () => refresh.resolve(projects))
    const pane = element(`[data-terminal-id="${started.terminalId}"]`)
    expect(pane.getAttribute("data-response-version")).toBe("130")
    expect(pane.getAttribute("data-runtime-model")).toBe("provider/live")
    expect(pane.getAttribute("data-runtime-activity")).toBe("idle")
    expect(element(".terminal-tab-label").textContent).toBe("Live title before acknowledgement")
    expect(element(".project-item.is-active").textContent).toContain("Beta")
    expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
      "Beta session",
    )
    expect(search.value).toBe("Beta")
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  })

  it("uses the early model for proxy-error suppression before launch acknowledgement", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: { ...bootstrap.settings, language: "en", proxyProviders: ["proxy-provider"] },
    })
    const launch = deferred<TerminalStarted>()
    vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".new-session-button").click())
    const scheduler = runtimeScheduler()
    const send = runtimeInput()
    await act(async () => {
      send({ kind: "modelChange", model: "proxy-provider/model", activity: null })
      send({
        kind: "modelError",
        model: null,
        activity: "error",
        errorMessage: "Synthetic first proxy retry",
      })
    })
    expect(container.textContent).not.toContain("Synthetic first proxy retry")
    await act(async () => launch.resolve(started))
    await act(async () => scheduler.flush())
    const pane = element(`[data-terminal-id="${started.terminalId}"]`)
    expect(pane.getAttribute("data-runtime-model")).toBe("proxy-provider/model")
    expect(pane.getAttribute("data-response-version")).toBe("0")
    await act(async () => {
      send({
        kind: "modelError",
        model: null,
        activity: "error",
        errorMessage: "Synthetic repeated proxy failure",
      })
      scheduler.flush()
    })
    expect(container.textContent).toContain("Synthetic repeated proxy failure")
    expect(pane.getAttribute("data-runtime-activity")).toBe("error")
    expect(pane.getAttribute("data-response-version")).toBe("1")
  })

  it.each([
    ["proxy-provider", 0],
    ["ordinary-provider", 0],
    ["proxy-provider", 63],
    ["ordinary-provider", 63],
  ] as const)(
    "classifies published errors using the latest held-frame model (%s, preceding=%s)",
    async (nextProvider, preceding) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, proxyProviders: ["proxy-provider"] },
      })
      await mountAndResume()
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      const previousProvider =
        nextProvider === "proxy-provider" ? "ordinary-provider" : "proxy-provider"
      await act(async () => {
        send({ kind: "modelChange", model: `${previousProvider}/previous`, activity: null })
        scheduler.flush()
      })
      const pane = element(`[data-terminal-id="${started.terminalId}"]`)
      expect(pane.getAttribute("data-runtime-model")).toBe(`${previousProvider}/previous`)
      await act(async () => {
        for (let i = 0; i < preceding; i++) send({ activity: "thinking" })
        send({ kind: "modelChange", model: `${nextProvider}/current`, activity: null })
        send({
          kind: "modelError",
          model: null,
          activity: "error",
          errorMessage: "Synthetic held-frame model failure",
        })
      })
      if (nextProvider === "proxy-provider") {
        expect(container.textContent).not.toContain("Synthetic held-frame model failure")
      } else {
        expect(container.textContent).toContain("Synthetic held-frame model failure")
      }
      await act(async () => scheduler.flush())
      expect(pane.getAttribute("data-runtime-model")).toBe(`${nextProvider}/current`)
      expect(pane.getAttribute("data-response-version")).toBe(
        nextProvider === "proxy-provider" ? "0" : "1",
      )
    },
  )

  it.each([
    ["proxy-provider", true],
    ["ordinary-provider", true],
    ["proxy-provider", false],
    ["ordinary-provider", false],
  ] as const)(
    "keeps the latest model when a pending pin restart observes exit (%s, flushed=%s)",
    async (nextProvider, flushBeforeExit) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, proxyProviders: ["proxy-provider"] },
      })
      const restart = deferred<TerminalStarted>()
      vi.mocked(api.setTerminalPrimaryProviderPin).mockReturnValueOnce(restart.promise)
      await mountAndResume()
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      const previousProvider =
        nextProvider === "proxy-provider" ? "ordinary-provider" : "proxy-provider"
      await act(async () => {
        send({ kind: "modelChange", model: `${previousProvider}/previous`, activity: null })
        scheduler.flush()
      })
      await act(async () => element(".primary-provider-pin").click())
      expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledTimes(1)
      await act(async () => {
        send({
          kind: "modelChange",
          model: `${nextProvider}/current`,
          activity: null,
          modelRole: "slow",
        })
        if (flushBeforeExit) scheduler.flush()
      })
      await act(async () =>
        terminalExits.get(started.terminalId)!({
          terminalId: started.terminalId,
          exitCode: 0,
          success: true,
          error: null,
        }),
      )
      const replacement = { ...started, terminalId: "restarted-after-model-change", processId: 102 }
      await act(async () => restart.resolve(replacement))
      const pane = element(`[data-terminal-id="${replacement.terminalId}"]`)
      expect(pane.getAttribute("data-runtime-model")).toBe(`${nextProvider}/current`)
      expect(pane.getAttribute("data-runtime-model-role")).toBe("slow")
      await act(async () =>
        send({
          terminalId: replacement.terminalId,
          kind: "modelError",
          model: null,
          activity: "error",
          errorMessage: "Synthetic replacement model failure",
        }),
      )
      if (nextProvider === "proxy-provider") {
        expect(container.textContent).not.toContain("Synthetic replacement model failure")
      } else {
        expect(container.textContent).toContain("Synthetic replacement model failure")
      }
    },
  )

  it.each([
    ["proxy-provider", "runtime"],
    ["ordinary-provider", "runtime"],
    ["proxy-provider", "session"],
    ["ordinary-provider", "session"],
  ] as const)(
    "classifies replacement events between restart acknowledgement and publication (%s, %s)",
    async (nextProvider, source) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, proxyProviders: ["proxy-provider"] },
      })
      const restart = deferred<TerminalStarted>()
      vi.mocked(api.setTerminalPrimaryProviderPin).mockReturnValueOnce(restart.promise)
      await mountAndResume()
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      const previousProvider =
        nextProvider === "proxy-provider" ? "ordinary-provider" : "proxy-provider"
      await act(async () => {
        send({ kind: "modelChange", model: `${previousProvider}/previous`, activity: null })
        scheduler.flush()
      })
      await act(async () => element(".primary-provider-pin").click())
      const replacement = {
        ...started,
        terminalId: "replacement-before-publication",
        processId: 102,
      }
      await act(async () => {
        restart.resolve(replacement)
        await restart.promise
        if (source === "runtime") {
          send({
            terminalId: replacement.terminalId,
            kind: "modelChange",
            model: `${nextProvider}/current`,
            activity: null,
          })
        } else {
          const receiveSession = vi
            .mocked(listen)
            .mock.calls.find(
              ([name]) => name === "pty-session",
            )![1] as EventCallback<PtySessionEvent>
          receiveSession({
            event: "pty-session",
            id: 2,
            payload: {
              terminalId: replacement.terminalId,
              session: { ...bootstrap.sessions[0], model: `${nextProvider}/current` },
            },
          })
        }
        send({
          terminalId: replacement.terminalId,
          kind: "modelError",
          model: null,
          activity: "error",
          errorMessage: "Synthetic replacement publication failure",
        })
      })
      if (nextProvider === "proxy-provider") {
        expect(container.textContent).not.toContain("Synthetic replacement publication failure")
      } else {
        expect(container.textContent).toContain("Synthetic replacement publication failure")
      }
      await act(async () => scheduler.flush())
      const pane = element(`[data-terminal-id="${replacement.terminalId}"]`)
      expect(pane.getAttribute("data-runtime-model")).toBe(`${nextProvider}/current`)
      expect(pane.getAttribute("data-response-version")).toBe(
        nextProvider === "proxy-provider" ? "0" : "1",
      )
    },
  )

  it("refreshes all open tab titles without rescanning the other projects for every tab", async () => {
    const projects = workspacePayload("One", "Two", "Three", "Four", "Five", "Six")
    projects.settings = { ...projects.settings, language: "en" }
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    await act(async () => root.render(<App />))
    for (const [i, workspace] of projects.workspaces.entries()) {
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        terminalId: "tab-" + i,
        processId: 100 + i,
        cwd: workspace.path,
      })
      await act(async () => element(`.project-item[aria-label^="${workspace.name},"]`).click())
      await act(async () => element('.session-item button[title="Resume session"]').click())
    }
    const labels = () =>
      [...container.querySelectorAll(".terminal-tab-label")].map((node) => node.textContent)
    expect(labels()).toEqual(projects.sessions.map((s) => s.title))
    // Count metadata access rather than timing the renderer in CI.
    let pathReads = 0
    const unrelated = Array.from({ length: 120 }, (_, i) => ({
      ...projects.sessions[0],
      id: "archive-" + i,
      cwd: "/archive",
      projectKey: "/archive",
      get filePath() {
        pathReads++
        return "/archive/" + i + ".jsonl"
      },
    }))
    const renamed = projects.sessions.map((s) => ({ ...s, title: s.title + " updated" }))
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...projects,
      sessions: [...unrelated, ...renamed],
    })
    await act(async () => element('button[title="Refresh list"]').click())
    expect(labels()).toEqual(renamed.map((s) => s.title))
    expect(element(".terminal-tab.is-active .terminal-tab-label").textContent).toBe(
      renamed[5].title,
    )
    expect(api.startTerminal).toHaveBeenCalledTimes(6)
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "close_terminal")).toBe(false)
    expect(pathReads, "path reads for 120 unrelated archived sessions").toBeLessThanOrEqual(
      unrelated.length * 4,
    )
  })

  it("retries a failed taskbar clear on an unchanged refresh but does not repeat a successful clear", async () => {
    const setProgressBar = vi
      .spyOn(nativeWindow.Window.prototype, "setProgressBar")
      .mockResolvedValue()
    vi.stubGlobal("__TAURI_INTERNALS__", { metadata: { currentWindow: { label: "main" } } })
    try {
      const statuses = () => setProgressBar.mock.calls.map(([state]) => state.status)
      await mountAndResume()
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      await act(async () => {
        send({ activity: "thinking" })
        scheduler.flush()
      })
      expect(statuses()).toEqual(["none", "indeterminate"])
      setProgressBar.mockRejectedValueOnce(new Error("Transient native failure"))
      await act(async () => {
        send({ activity: "idle" })
        scheduler.flush()
      })
      expect(document.title).not.toContain("[Thinking")
      expect(statuses()).toEqual(["none", "indeterminate", "none"])
      const refresh = () =>
        act(async () => element(`button[title="${t("ru", "refresh")}"]`).click())
      const before = vi.mocked(api.bootstrap).mock.calls.length
      await refresh()
      expect(api.bootstrap).toHaveBeenCalledTimes(before + 1)
      expect(statuses()).toEqual(["none", "indeterminate", "none", "none"])
      await refresh()
      expect(api.bootstrap).toHaveBeenCalledTimes(before + 2)
      expect(setProgressBar).toHaveBeenCalledTimes(4)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("opens same-session saved answer comparison when the project only has one history", async () => {
    await act(async () => root.render(<App />))
    const opener = element<HTMLButtonElement>(
      ".workspace-recent-heading .answer-comparison-trigger",
    )
    expect(container.querySelectorAll(".answer-comparison-trigger")).toHaveLength(1)
    expect(container.querySelector(".workspace-recent .inline-empty")).toBeNull()
    await act(async () => opener.click())
    const dialog = element(".answer-comparison-panel")
    expect(dialog.querySelectorAll("select")).toHaveLength(1)
    expect(
      dialog.querySelector(".answer-comparison-mode button[aria-pressed='true']")?.textContent,
    ).toBe(t("ru", "answerCompareOneSession"))
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "read_saved_answer_preview")).toBe(false)
    expect(api.startTerminal).not.toHaveBeenCalled()
    await act(async () =>
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(container.querySelector(".answer-comparison-panel")).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it.each(["no-dialogue", "ambiguous-path"])(
    "does not offer a one-session comparison for an ineligible catalog (%s)",
    async (kind) => {
      const only = bootstrap.sessions[0]
      const sessions =
        kind === "no-dialogue"
          ? [{ ...only, hasMessages: false }]
          : [only, { ...only, id: "duplicate-path" }]
      vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions })
      await act(async () => root.render(<App />))
      expect(container.querySelector(".answer-comparison-trigger")).toBeNull()
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "read_saved_answer_preview")).toBe(false)
    },
  )

  async function mountAndResume() {
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Продолжить сессию"]').click())
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  }

  it.each([
    ["omp/19.8.6", null, "agent/sessions", true, false],
    ["19.6.0", "work", "profiles/work/agent/sessions", true, false],
    ["omp/19.5.9", null, "agent/sessions", false, false],
    ["19.8.6-canary.1", null, "agent/sessions", false, false],
    [null, null, "agent/sessions", false, false],
    ["19.8.6", undefined, "agent/sessions", false, false],
    ["19.8.6", null, "profiles/work/agent/sessions", false, false],
    ["19.8.6", "work", "agent/sessions", false, false],
    ["19.8.6", null, "custom", false, false],
    ["omp/19.8.6", null, "agent/sessions", true, true],
    ["omp/19.8.6", undefined, "agent/sessions", false, true],
    ["omp/19.5.9", null, "agent/sessions", false, true],
  ] as const)(
    "routes manual effort to focus only for supported OMP in its catalog profile (%s, %s, %s; available %s, restoring %s)",
    async (ompVersion, catalogProfile, sessionDir, available, restoring) => {
      const snapshot = config("Fixture")
      snapshot.models[0].reasoning = true
      if (catalogProfile !== undefined) {
        snapshot.resumeProfileScope = {
          profilesRoot: "C:/fixture/.omp/profiles",
          catalogProfile,
        }
      }
      vi.mocked(api.loadOmpConfig).mockResolvedValue(snapshot)
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        runtime: { ...bootstrap.runtime, ompVersion },
        sessions: [
          {
            ...bootstrap.sessions[0],
            filePath: `C:/fixture/.omp/${sessionDir}/session.jsonl`,
            model: snapshot.models[0].selector,
            thinkingReset: true,
          },
          {
            ...bootstrap.sessions[0],
            id: "second-session",
            title: "Second session",
            filePath: `C:/fixture/.omp/${sessionDir}/second.jsonl`,
            updatedAt: 0,
          },
        ],
      })
      if (restoring)
        vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...started, restoringSelection: true })
      await mountAndResume()
      if (restoring)
        expect(element<HTMLElement>("[data-active=true]").dataset.runtimeModel).toBe("")
      const focusSequence = () =>
        element<HTMLElement>("[data-active=true][data-focus-sequence]").dataset.focusSequence
      expect(focusSequence()).toBe("0")
      const button = container.querySelector<HTMLButtonElement>(".session-effort-help button")
      expect(!!button).toBe(available)
      if (!button) return
      const otherHistory = element('.session-select[aria-label="Second session"]')
      await act(async () => otherHistory.click())
      expect(otherHistory.getAttribute("aria-pressed")).toBe("true")
      await act(async () => button.focus())
      expect(document.activeElement).toBe(button)
      for (const repeat of [false, true]) {
        const press = new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          repeat,
        })
        await act(async () => {
          button.dispatchEvent(press)
        })
        expect(press.defaultPrevented).toBe(true)
        expect(focusSequence()).toBe("0")
        if (!repeat) {
          await act(async () => button.click())
          expect(focusSequence()).toBe("0")
        }
      }
      const release = new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true })
      await act(async () => {
        button.dispatchEvent(release)
      })
      expect(release.defaultPrevented).toBe(true)
      expect(focusSequence()).toBe("1")
      expect(otherHistory.getAttribute("aria-pressed")).toBe("true")
      expect(element<HTMLSelectElement>(".session-thinking-select").disabled).toBe(true)
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(api.switchTerminal).not.toHaveBeenCalled()
      expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
      expect(
        invokeMock.mock.calls.some(
          ([name]) => name === "write_terminal" || String(name).includes("clipboard"),
        ),
      ).toBe(false)
    },
  )

  // Controlled scheduler / mock IPC only: these are committed React-state checks, not native timing.
  function runtimeScheduler() {
    let nextId = 8000
    const callbacks = new Map<number, FrameRequestCallback>()
    const active = new Set<number>()
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = ++nextId
      callbacks.set(id, callback)
      active.add(id)
      return id
    })
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      active.delete(id)
    })
    return {
      callbacks,
      active,
      cancel,
      flush() {
        for (const id of [...active]) {
          active.delete(id)
          callbacks.get(id)!(0)
        }
      },
    }
  }

  function runtimeInput() {
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-runtime")![1] as EventCallback<PtyRuntimeEvent>
    return (patch: Partial<PtyRuntimeEvent> = {}) =>
      receive({
        event: "pty-runtime",
        id: 1,
        payload: {
          terminalId: "terminal-1",
          kind: "activity",
          activity: "idle",
          model: null,
          modelRole: null,
          thinkingLevel: null,
          configuredThinkingLevel: null,
          errorMessage: null,
          fallbackFrom: null,
          fallbackTo: null,
          fallbackRole: null,
          resolvedModelIsFallback: null,
          ...patch,
        },
      })
  }

  describe("scoped startup selectors", () => {
    const launch = { ...started, toolApprovalScope: 1, scopedSelection: true }
    const initialModel = "provider/Initial"
    const session = { ...bootstrap.sessions[0], model: "provider/Initial", thinkingLevel: "medium" }
    const binding = {
      terminalId: started.terminalId,
      toolApprovalScope: 2,
      session,
      selectorBinding: "fresh",
      runtimeSnapshotEnd: 100,
    } as const
    const selected = {
      model: "provider/Actual",
      modelRole: "default",
      thinkingLevel: "high",
      configuredThinkingLevel: "high",
    }
    const observation = {
      kind: "snapshot",
      terminalId: started.terminalId,
      scope: 2,
      sessionPath: session.filePath,
      through: 110,
      state: selected,
    } as const
    function catalog() {
      const fixture = config("Initial")
      fixture.models[0].thinking = ["minimal", "low", "medium", "high"]
      fixture.models.push({
        ...fixture.models[0],
        id: "Actual",
        selector: selected.model,
        name: "Actual",
      })
      return fixture
    }
    const model = () => element<HTMLSelectElement>(".session-model-select")
    const effort = () => element<HTMLSelectElement>(".session-thinking-select")
    const pair = () => [model().value, effort().value]
    function emit(event: "pty-selection", payload: PtySelectionEvent): Promise<void>
    function emit(event: "pty-session", payload: PtySessionEvent): Promise<void>
    async function emit(event: string, payload: PtySelectionEvent | PtySessionEvent) {
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === event)![1] as EventCallback<typeof payload>
      await act(async () => receive({ event, id: 1, payload }))
    }
    async function choose(control: HTMLSelectElement, value: string) {
      await act(async () => {
        control.value = value
        control.dispatchEvent(new Event("change", { bubbles: true }))
      })
    }
    beforeEach(() => {
      vi.mocked(api.startTerminal).mockResolvedValue(launch)
      vi.mocked(api.loadOmpConfig).mockResolvedValue(catalog())
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        runtime: { ...bootstrap.runtime, ompVersion: "omp/19.6.1" },
      })
    })
    async function start() {
      await act(async () => root.render(<App />))
      await act(async () => element(".new-session-button").click())
    }
    it.each(["fresh", "resume"] as const)(
      "sets fixed effort without a source level through the %s running session",
      async (mode) => {
        vi.spyOn(document, "hasFocus").mockReturnValue(true)
        vi.mocked(api.startTerminal).mockResolvedValue({ ...launch, effortBridge: true })
        const read: api.SessionEffortState = {
          terminalId: launch.terminalId,
          scope: 1,
          generation: 0,
          runtimeGeneration: 1,
          selectionRevision: 7,
          modelBlock: null,
          effortBlock: null,
          sessionId: mode === "fresh" ? "unmaterialized" : session.id,
          sessionPath:
            mode === "fresh"
              ? "C:/fixture/sessions/future.jsonl"
              : session.filePath.replaceAll("/", "\\"),
          boundSessionPath: mode === "fresh" ? null : session.filePath,
          provider: "provider",
          modelId: "Actual",
          effectiveLevel: "high",
          configuredLevel: null,
          supportedLevels: ["low", "high"],
          canSet: true,
          canSetModel: true,
          clearPending: false,
        }
        const ack = deferred<api.SessionEffortState>()
        invokeMock.mockImplementation((cmd) =>
          cmd === "get_session_effort_state"
            ? Promise.resolve(read)
            : cmd === "set_session_effort"
              ? ack.promise
              : cmd === "set_session_model"
                ? Promise.resolve({ ...read, modelId: "Initial", configuredLevel: "low" })
                : undefined,
        )
        if (mode === "fresh") await start()
        else await mountAndResume()
        expect(model().value).toBe("provider/Actual")
        expect(element<HTMLElement>("[data-active=true]").dataset.runtimeModel).toBe("")
        expect(effort().disabled).toBe(false)
        expect(effort().value).toBe("")
        expect([...effort().options].map((o) => o.value)).toEqual(["", "low", "high"])
        const request = { terminalId: launch.terminalId, expectedScope: 1, expectedGeneration: 0 }
        expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "get_session_effort_state")).toEqual(
          [["get_session_effort_state", { request }, undefined]],
        )
        const held = effort()
        await act(async () => held.focus())
        await choose(held, "high")
        expect(effort().disabled).toBe(false)
        expect(effort().getAttribute("aria-disabled")).toBe("true")
        expect(document.activeElement).toBe(held)
        expect(effort().value).toBe("")
        await choose(held, "low")
        expect(effort().value).toBe("")
        expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "set_session_effort")).toEqual([
          [
            "set_session_effort",
            {
              request: {
                ...request,
                runtimeGeneration: 1,
                selectionRevision: 7,
                sessionId: read.sessionId,
                sessionPath: read.sessionPath,
                provider: "provider",
                modelId: "Actual",
                level: "high",
              },
            },
            undefined,
          ],
        ])
        await act(async () => ack.resolve({ ...read, configuredLevel: "high" }))
        expect(effort().value).toBe("high")
        expect(effort().disabled).toBe(false)
        expect(effort().hasAttribute("aria-disabled")).toBe(false)
        expect(document.activeElement).toBe(held)
        await choose(model(), initialModel)
        expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "set_session_model")).toEqual([
          [
            "set_session_model",
            {
              request: {
                ...request,
                runtimeGeneration: 1,
                selectionRevision: 7,
                sessionId: read.sessionId,
                sessionPath: read.sessionPath,
                provider: "provider",
                modelId: "Actual",
                nextProvider: "provider",
                nextModelId: "Initial",
              },
            },
            undefined,
          ],
        ])
        expect(pair()).toEqual([initialModel, "low"])
        expect(element<HTMLElement>("[data-active=true]").dataset.runtimeModel).toBe("")
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(
          invokeMock.mock.calls.some(
            ([cmd]) => cmd === "write_terminal" || String(cmd).includes("clipboard"),
          ),
        ).toBe(false)
      },
    )
    it("only displays a provider after model evidence across effort receipts, changes and restart", async () => {
      const other = "other/Actual"
      const fixture = catalog()
      fixture.models[1] = {
        ...fixture.models[1],
        provider: "other",
        selector: other,
        name: fixture.models[0].name,
      }
      vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
      vi.mocked(api.startTerminal).mockResolvedValue({ ...launch, scopedSelection: false })
      await start()
      await emit("pty-session", {
        ...binding,
        selectorBinding: undefined,
        session: { ...binding.session, model: null, thinkingLevel: null },
      })
      const badge = () => container.querySelector(".session-model-provider")?.textContent
      const scheduler = runtimeScheduler()
      const report = async (patch: Partial<PtyRuntimeEvent>) => {
        await act(async () => {
          runtimeInput()({ activity: null, toolApprovalScope: 2, ...patch })
          scheduler.flush()
        })
      }
      const switchReceipt = (model: string, thinkingLevel: string, verifiedThrough: number) => {
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          terminalId: started.terminalId,
          model,
          modelRole: "default",
          thinkingLevel,
          configuredThinkingLevel: thinkingLevel,
          sessionPath: session.filePath,
          verifiedThrough,
        })
      }
      expect(pair()).toEqual([initialModel, "medium"])
      expect(badge()).toBeUndefined()
      await report({
        kind: "thinkingLevelChange",
        thinkingLevel: "high",
        configuredThinkingLevel: "high",
        selectorThrough: 110,
      })
      expect(pair()).toEqual([initialModel, "high"])
      expect(badge()).toBeUndefined()
      switchReceipt(initialModel, "low", 125)
      await choose(effort(), "low")
      expect(pair()).toEqual([initialModel, "low"])
      expect(badge()).toBeUndefined()
      await report({
        kind: "modelChange",
        model: other,
        modelRole: "default",
        selectorThrough: 135,
      })
      expect(badge()).toBe("other")
      await report({
        kind: "thinkingLevelChange",
        thinkingLevel: "medium",
        configuredThinkingLevel: "medium",
        selectorThrough: 145,
      })
      expect(badge()).toBe("other")
      switchReceipt(initialModel, "medium", 160)
      await choose(model(), initialModel)
      expect(badge()).toBe("provider")
      switchReceipt(initialModel, "high", 170)
      await choose(effort(), "high")
      expect(badge()).toBe("provider")
      expect(
        vi.mocked(api.switchTerminal).mock.calls.map((call) => [call[1], call[2], call[4]]),
      ).toEqual([
        [initialModel, "low", initialModel],
        [initialModel, "medium", other],
        [initialModel, "high", initialModel],
      ])
      const replacement = { ...launch, terminalId: "replacement-terminal", toolApprovalScope: 3 }
      vi.mocked(api.setTerminalPrimaryProviderPin).mockResolvedValueOnce(replacement)
      await act(async () => element(".primary-provider-pin").click())
      expect(badge()).toBeUndefined()
      await report({
        terminalId: replacement.terminalId,
        toolApprovalScope: 3,
        kind: "thinkingLevelChange",
        thinkingLevel: "medium",
        configuredThinkingLevel: "medium",
        selectorThrough: 180,
      })
      expect(badge()).toBeUndefined()
      await report({
        terminalId: replacement.terminalId,
        toolApprovalScope: 3,
        kind: "modelChange",
        model: other,
        modelRole: "default",
        selectorThrough: 190,
      })
      expect(badge()).toBe("other")
      expect(model().title).toContain(other)
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledTimes(1)
      expect(api.switchTerminal).toHaveBeenCalledTimes(3)
      expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    })

    it.each([
      ["snapshot-only", "other", "high"],
      ["effort-only", "other", "low"],
      ["stale-rejected", "other", "low"],
      ["null-model-change", undefined, "low"],
      ["new-generation", undefined, "medium"],
      ["fallback", undefined, ""],
      ["new-model", "provider", "low"],
      ["invalidated", undefined, null],
      ["handoff", undefined, null],
    ] as const)(
      "keeps only genuine prepublication model proof (%s)",
      async (kind, provider, level) => {
        const other = "other/Actual"
        const fixture = catalog()
        fixture.models[1] = {
          ...fixture.models[1],
          provider: "other",
          selector: other,
          name: fixture.models[0].name,
        }
        vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await start()
        expect(container.querySelector(".session-model-select")).toBeNull()
        await emit("pty-session", binding)
        await emit("pty-selection", { ...observation, state: { ...selected, model: other } })
        const scheduler = runtimeScheduler()
        const report = async (patch: Partial<PtyRuntimeEvent>) => {
          await act(async () => {
            runtimeInput()({ activity: null, toolApprovalScope: 2, ...patch })
            scheduler.flush()
          })
        }
        if (kind === "stale-rejected") {
          await report({ kind: "modelChange", model: initialModel, selectorThrough: 105 })
          await report({
            kind: "modelChange",
            model: initialModel,
            selectorThrough: 200,
            toolApprovalScope: 1,
          })
        }
        if (
          kind === "null-model-change" ||
          kind === "fallback" ||
          kind === "invalidated" ||
          kind === "handoff"
        ) {
          await report({
            kind: "thinkingLevelChange",
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
            selectorThrough: 112,
          })
        }
        if (kind === "null-model-change") {
          await report({ kind: "modelChange", model: null, selectorThrough: 115 })
        }
        if (kind === "fallback") {
          await report({ kind: "retryFallbackApplied", model: initialModel, selectorThrough: 115 })
        }
        if (kind === "new-model") {
          await report({
            kind: "modelChange",
            model: initialModel,
            modelRole: "default",
            selectorThrough: 115,
          })
        }
        if (kind === "invalidated") {
          await emit("pty-selection", {
            kind: "invalidated",
            terminalId: started.terminalId,
            scope: 2,
          })
        }
        if (kind === "handoff") {
          await emit("pty-session", {
            ...binding,
            selectorBinding: "handoff",
            toolApprovalScope: 3,
            session: { ...binding.session, id: "different-session", filePath: "new-scope.jsonl" },
          })
          await report({
            kind: "thinkingLevelChange",
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
            selectorThrough: 120,
            toolApprovalScope: 3,
          })
        }
        if (kind === "new-generation") {
          await report({
            kind: "thinkingLevelChange",
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
            selectorThrough: 90,
            selectorGeneration: 1,
          })
        } else if (kind !== "snapshot-only") {
          await report({
            kind: "thinkingLevelChange",
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
            selectorThrough: 120,
          })
          await report({
            kind: "thinkingLevelChange",
            thinkingLevel: "low",
            configuredThinkingLevel: "low",
            selectorThrough: 130,
          })
        }
        await act(async () => pending.resolve(launch))
        const badge = container.querySelector(".session-model-provider")
        expect(badge?.textContent).toBe(provider)
        if (level !== null) expect(effort().value).toBe(level)
        if (provider) {
          const selector = provider === "other" ? other : initialModel
          expect(model().value).toBe(selector)
          expect(model().title).toContain(selector)
        } else {
          expect(model().title).not.toContain(other)
          expect(model().title).not.toContain(initialModel)
        }
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(api.saveSettingsBundle).not.toHaveBeenCalled()
      },
    )

    describe("one-time workspace launch plan", () => {
      const action = () => element<HTMLButtonElement>(".workspace-one-time-launch")
      const dialog = () => element<HTMLElement>(".one-time-launch-dialog .project-preset-form")
      const pick = (index: number) => dialog().querySelectorAll<HTMLSelectElement>("select")[index]
      const submit = () => dialog().querySelector<HTMLButtonElement>(".one-time-launch-start")!
      const openPlan = async () => {
        await act(async () => root.render(<App />))
        await act(async () => action().click())
      }
      const selectPair = async (level = "high") => {
        await choose(pick(0), initialModel)
        await choose(pick(1), level)
      }
      const assertNoWrites = () => {
        expect(api.saveSettingsBundle).not.toHaveBeenCalled()
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(
          invokeMock.mock.calls.some(
            ([cmd]) => cmd === "write_terminal" || cmd === "write_terminal_binary",
          ),
        ).toBe(false)
      }

      it.each([
        ["ru", "Модель и уровень…", "Отмена"],
        ["en", "Model and reasoning…", "Cancel"],
        ["zh", "模型和推理级别…", "取消"],
      ] as const)(
        "opens a blank, labeled %s choice next to New and cancels without starting",
        async (language, title, cancel) => {
          vi.mocked(api.bootstrap).mockResolvedValue({
            ...bootstrap,
            settings: { ...bootstrap.settings, language },
            runtime: { ...bootstrap.runtime, ompVersion: "19.8.6" },
          })
          await openPlan()
          expect(action().textContent).toBe(title)
          expect(action().previousElementSibling).toBe(element(".workspace-heading .workspace-new"))
          const panel = dialog().closest<HTMLElement>('[role="dialog"]')!
          expect(document.activeElement).toBe(panel)
          expect(document.getElementById(panel.getAttribute("aria-labelledby")!)?.textContent).toBe(
            title,
          )
          expect(
            document.getElementById(panel.getAttribute("aria-describedby")!)?.textContent,
          ).toBeTruthy()
          expect(pick(0).labels?.[0].textContent).toContain(t(language, "projectLaunchPresetModel"))
          expect(pick(1).labels?.[0].textContent).toContain(
            t(language, "projectLaunchPresetThinking"),
          )
          expect([pick(0).value, pick(1).value]).toEqual(["", ""])
          expect(pick(1).disabled).toBe(true)
          expect(submit().disabled).toBe(true)
          await selectPair("auto")
          expect(submit().disabled).toBe(false)
          const cancelButton = [...dialog().querySelectorAll("button")].find(
            (button) => button.textContent === cancel,
          )!
          await act(async () => cancelButton.click())
          expect(document.activeElement).toBe(action())
          expect(api.startTerminal).not.toHaveBeenCalled()
          assertNoWrites()
        },
      )

      it("leaves ordinary New with no explicit model or reasoning override", async () => {
        await act(async () => root.render(<App />))
        expect(action().disabled).toBe(false)
        await act(async () =>
          element<HTMLButtonElement>(".workspace-heading .workspace-new").click(),
        )
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          started.cwd,
          null,
          120,
          36,
          null,
          false,
        )
        assertNoWrites()
      })

      it.each(["before", "after"] as const)(
        "keeps the requested pair as distinct pending text when the fresh binding arrives %s start ACK",
        async (order) => {
          const pending = deferred<TerminalStarted>()
          vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
          await openPlan()
          await selectPair()
          const button = submit()
          await act(async () => {
            button.click()
            button.click()
          })
          expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
            started.cwd,
            null,
            120,
            36,
            null,
            false,
            {
              selector: initialModel,
              thinkingLevel: "high",
            },
          )
          const fresh = {
            ...binding,
            session: { ...binding.session, model: null, thinkingLevel: null },
          }
          if (order === "after") {
            await act(async () => pending.resolve(launch))
            expect(container.querySelector(".session-switching")?.textContent).toBe(
              `Запрошено при запуске: ${initialModel} · Высокий`,
            )
          }
          await emit("pty-session", fresh)
          if (order === "before") await act(async () => pending.resolve(launch))
          expect(container.querySelector(".session-switching")?.textContent).toBe(
            `Запрошено при запуске: ${initialModel} · Высокий`,
          )
          expect(model().selectedOptions[0].textContent).toContain("Запрошена")
          expect(effort().selectedOptions[0].textContent).toContain("Запрошен")
          expect(effort().value).toBe("")
          expect(effort().disabled).toBe(true)
          await choose(effort(), "low")
          assertNoWrites()
          await emit("pty-selection", {
            ...observation,
            state: { ...selected, model: initialModel },
          })
          expect(container.textContent).not.toContain("Запрошено при запуске")
          expect(pair()).toEqual([initialModel, "high"])
          expect(effort().disabled).toBe(false)
          expect(api.startTerminal).toHaveBeenCalledTimes(1)
        },
      )

      it("requires a fresh supported level when changing the model; rejects unavailable or ambiguous models", async () => {
        const fixture = catalog()
        fixture.models[1].thinking = ["medium"]
        const base = fixture.models[0]
        fixture.models.push(
          { ...base, id: "Duplicate", selector: "provider/Duplicate" },
          { ...base, id: "DUPLICATE", selector: "provider/DUPLICATE", available: false },
          { ...base, id: "Unavailable", selector: "provider/Unavailable", available: false },
          { ...base, id: "Plain", selector: "provider/Plain", reasoning: false },
        )
        vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
        await openPlan()
        expect([...pick(0).options].map(({ value }) => value)).toEqual([
          "",
          initialModel,
          selected.model,
        ])
        await selectPair()
        expect(submit().disabled).toBe(false)
        await choose(pick(0), selected.model)
        expect(pick(1).value).toBe("")
        expect([...pick(1).options].map(({ value }) => value)).not.toContain("high")
        expect(submit().disabled).toBe(true)
        await act(async () =>
          dialog().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
        )
        expect(api.startTerminal).not.toHaveBeenCalled()
        await choose(pick(1), "auto")
        await act(async () => submit().click())
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          started.cwd,
          null,
          120,
          36,
          null,
          false,
          {
            selector: selected.model,
            thinkingLevel: "auto",
          },
        )
        assertNoWrites()
      })

      it.each(["workspace", "catalog/profile", "runtime"] as const)(
        "refuses an older one-time choice after a changed %s",
        async (change) => {
          const initial = {
            ...workspacePayload("Fixture", "Other"),
            runtime: { ...bootstrap.runtime, ompVersion: "omp/19.8.6" },
          }
          const originalProfile = {
            ...catalog(),
            resumeProfileScope: { profilesRoot: "C:/fixture/profiles", catalogProfile: "A" },
          }
          vi.mocked(api.loadOmpConfig).mockResolvedValue(originalProfile)
          vi.mocked(api.bootstrap).mockResolvedValue(initial)
          await openPlan()
          await selectPair()
          expect(submit().disabled).toBe(false)
          if (change === "workspace") {
            await act(async () => element('.project-item[aria-label^="Other,"]').click())
            await act(async () => element('.project-item[aria-label^="Fixture,"]').click())
          } else if (change === "catalog/profile") {
            // Complete an already-authorized Settings catalog refresh with unchanged runtime.
            await act(async () => element(".runtime-pill").click())
            const newProfile = {
              ...originalProfile,
              resumeProfileScope: { ...originalProfile.resumeProfileScope, catalogProfile: "B" },
            }
            invokeMock.mockImplementation((command) => {
              if (command === "recheck_omp_runtime") return Promise.resolve(initial.runtime)
              return Promise.resolve(command === "refresh_omp_config" ? newProfile : undefined)
            })
            await act(async () => element(".runtime-card > button").click())
            expect(invokeMock).toHaveBeenCalledWith("refresh_omp_config", undefined, undefined)
          } else {
            vi.mocked(api.bootstrap).mockResolvedValue({
              ...initial,
              runtime: { ...initial.runtime, ompVersion: "omp/19.8.7" },
            })
            await act(async () => element(`button[title="${t("ru", "refresh")}"]`).click())
          }
          expect(submit().disabled).toBe(true)
          await act(async () =>
            dialog().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
          )
          expect(api.startTerminal).not.toHaveBeenCalled()
          assertNoWrites()
        },
      )

      async function launchKey(
        target: Element | Window,
        type: "keydown" | "keyup",
        repeat = false,
      ) {
        const event = new KeyboardEvent(type, {
          key: "Enter",
          code: "Enter",
          repeat,
          bubbles: true,
          cancelable: true,
        })
        await act(async () => target.dispatchEvent(event))
        return event
      }

      async function dismissPlan(button: HTMLButtonElement) {
        const escape = new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        })
        await act(async () => button.dispatchEvent(escape))
        expect(container.querySelector(".one-time-launch-dialog")).toBeNull()
        expect(document.activeElement).toBe(action())
      }

      it("prevents a held Start Enter from reopening the chooser after Escape restores Home focus", async () => {
        await openPlan()
        await selectPair()
        const button = submit()
        button.focus()
        await launchKey(button, "keydown")
        await dismissPlan(button)
        const trigger = action()
        const repeat = await launchKey(trigger, "keydown", true)
        // jsdom does not synthesize the native button's Enter default action.
        if (!repeat.defaultPrevented) await act(async () => trigger.click())
        await launchKey(trigger, "keyup")
        expect(container.querySelector(".one-time-launch-dialog")).toBeNull()
        expect(api.startTerminal).not.toHaveBeenCalled()
        assertNoWrites()
      })

      it.each(["visible", "dismissed"] as const)(
        "allows one pointer start after window blur with the chooser %s and no DOM keyup",
        async (when) => {
          await openPlan()
          await selectPair()
          const button = submit()
          button.focus()
          await launchKey(button, "keydown")
          if (when === "dismissed") await dismissPlan(button)
          await act(async () => window.dispatchEvent(new Event("blur")))
          await act(async () => window.dispatchEvent(new Event("focus")))
          // The release happened outside this WebView and is never dispatched here.
          if (when === "dismissed") {
            await act(async () => action().click())
            await selectPair()
          }
          await act(async () => submit().click())
          const callsWithoutKeyup = vi.mocked(api.startTerminal).mock.calls.length
          // Clear a test-only hold even when run against the older failing code.
          await launchKey(window, "keyup")
          expect(callsWithoutKeyup).toBe(1)
          assertNoWrites()
        },
      )

      it("starts on valid Enter release only; a select and assistive click during the hold cannot start", async () => {
        await openPlan()
        await selectPair()
        const control = pick(1)
        const button = submit()
        control.focus()
        await launchKey(control, "keydown")
        await launchKey(control, "keyup")
        expect(api.startTerminal).not.toHaveBeenCalled()
        button.focus()
        expect((await launchKey(button, "keydown")).defaultPrevented).toBe(true)
        await act(async () => button.click())
        expect((await launchKey(button, "keydown", true)).defaultPrevented).toBe(true)
        expect(api.startTerminal).not.toHaveBeenCalled()
        expect((await launchKey(button, "keyup")).defaultPrevented).toBe(true)
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
        await act(async () => button.click())
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
        assertNoWrites()
      })

      it("cancels on control blur and does not arm a first repeat after window focus returns", async () => {
        await openPlan()
        await selectPair()
        const button = submit()
        button.focus()
        await launchKey(button, "keydown")
        pick(0).focus()
        await act(async () => button.click())
        expect(api.startTerminal).not.toHaveBeenCalled()
        await launchKey(pick(0), "keyup")
        button.focus()
        await launchKey(button, "keydown")
        await act(async () => window.dispatchEvent(new Event("blur")))
        await act(async () => window.dispatchEvent(new Event("focus")))
        expect((await launchKey(button, "keydown", true)).defaultPrevented).toBe(true)
        await act(async () => button.click())
        await launchKey(button, "keyup")
        expect(api.startTerminal).not.toHaveBeenCalled()
        await act(async () => button.click())
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
        assertNoWrites()
      })

      it("does not retry or fall back after failure of the explicit fresh launch", async () => {
        vi.mocked(api.startTerminal).mockRejectedValueOnce({
          code: "session_lease_stale",
          message: "Synthetic rejected new launch",
        })
        vi.mocked(confirm).mockResolvedValue(true)
        await openPlan()
        await selectPair()
        await act(async () => submit().click())
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          started.cwd,
          null,
          120,
          36,
          null,
          false,
          {
            selector: initialModel,
            thinkingLevel: "high",
          },
        )
        expect(confirm).not.toHaveBeenCalled()
        expect(container.querySelector("[data-terminal-id]")).toBeNull()
        assertNoWrites()
      })

      it.each(["omp/19.6.0", "omp/19.6.1-beta.0", "unverified"])(
        "does not offer the new route for %s but keeps ordinary New",
        async (ompVersion) => {
          vi.mocked(api.bootstrap).mockResolvedValue({
            ...bootstrap,
            runtime: { ...bootstrap.runtime, ompVersion },
          })
          await act(async () => root.render(<App />))
          expect(container.querySelector(".workspace-one-time-launch")).toBeNull()
          expect(element<HTMLButtonElement>(".workspace-heading .workspace-new").disabled).toBe(
            false,
          )
        },
      )
    })

    it("does not cycle from the default during a legacy fallback return gap", async () => {
      const archived = {
        ...session,
        historicalRetryEffort: true,
        thinkingLevel: null,
        configuredThinkingLevel: null,
      }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        runtime: { ...bootstrap.runtime, ompVersion: "omp/19.6.0" },
        sessions: [archived],
      })
      vi.mocked(api.loadOmpConfig).mockResolvedValue({ ...catalog(), defaultThinkingLevel: "high" })
      vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...launch, scopedSelection: false })
      await act(async () => root.render(<App />))
      await act(async () => element('[title="Продолжить сессию"]').click())
      expect(effort().disabled).toBe(true)
      expect(effort().value).not.toBe("high")
      await choose(effort(), "low")
      expect(api.switchTerminal).not.toHaveBeenCalled()
    })

    it.each([
      ["19.8.2", "before"],
      ["19.8.3", "after"],
    ])(
      "does not combine an archived model with an effort-only receipt under CLI %s (%s ACK)",
      async (version, timing) => {
        const archived = {
          ...session,
          historicalRetryEffort: true,
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
        }
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          runtime: { ...bootstrap.runtime, ompVersion: `omp/${version}` },
          sessions: [archived],
        })
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await act(async () => root.render(<App />))
        await act(async () => element('[title="Продолжить сессию"]').click())

        const scheduler = runtimeScheduler()
        const send = async (event: Partial<PtyRuntimeEvent>) => {
          await act(async () => {
            runtimeInput()({ activity: null, toolApprovalScope: 1, ...event })
            scheduler.flush()
          })
        }
        if (timing === "after") await act(async () => pending.resolve(launch))
        await send({
          kind: "thinkingLevelChange",
          thinkingLevel: "medium",
          configuredThinkingLevel: "auto",
          selectorThrough: 130,
        })
        if (timing === "before") await act(async () => pending.resolve(launch))

        // The catalog may still list the archived model; OMP can already use another.
        expect(effort().disabled).toBe(true)
        await choose(effort(), "low")
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(pair()).toEqual(["", ""])
        expect(model().disabled).toBe(false)
        expect(element<HTMLButtonElement>(".session-model-search-toggle").disabled).toBe(false)

        if (timing === "after") {
          // A different model receipt cannot adopt the earlier unbound effort, either.
          await send({
            kind: "modelChange",
            model: selected.model,
            modelRole: "temporary",
            selectorThrough: 135,
          })
          expect(pair()).toEqual([selected.model, ""])
          expect(effort().disabled).toBe(true)
        }

        // Picking the same archived model is explicit, not a no-op or a relative effort.
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          terminalId: started.terminalId,
          model: initialModel,
          modelRole: "temporary",
          thinkingLevel: null,
          configuredThinkingLevel: null,
          sessionPath: archived.filePath,
          verifiedThrough: 140,
        })
        await choose(model(), initialModel)
        expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(0, 7)).toEqual([
          started.terminalId,
          initialModel,
          null,
          expect.any(Array),
          null,
          null,
          null,
        ])
        expect(pair()).toEqual([initialModel, ""])
        expect(effort().disabled).toBe(true)
        await send({
          kind: "thinkingLevelChange",
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
          selectorThrough: 150,
        })
        expect(pair()).toEqual([initialModel, "low"])
        expect(effort().disabled).toBe(false)
        await choose(effort(), "medium")
        expect(vi.mocked(api.switchTerminal).mock.calls[1]?.slice(0, 7)).toEqual([
          started.terminalId,
          initialModel,
          "medium",
          expect.any(Array),
          initialModel,
          "low",
          "low",
        ])
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
      },
    )
    it.each(["wrong", "current"] as const)(
      "validates a %s-scope retry effort received before launch acknowledgement",
      async (scope) => {
        const archived = {
          ...session,
          historicalRetryEffort: true,
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
        }
        vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [archived] })
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await act(async () => root.render(<App />))
        await act(async () => element('[title="Продолжить сессию"]').click())
        await act(async () =>
          runtimeInput()({
            kind: "thinkingLevelChange",
            model: null,
            activity: null,
            thinkingLevel: "medium",
            configuredThinkingLevel: "auto",
            toolApprovalScope: scope === "current" ? 1 : 77,
            selectorThrough: 130,
          }),
        )
        await act(async () => pending.resolve(launch))
        expect(pair()).toEqual(["", ""])
        expect(effort().disabled).toBe(true)
        expect(api.switchTerminal).not.toHaveBeenCalled()
      },
    )
    it.each(["setting", "selector"] as const)(
      "still allows explicit model-only choice when default %s uses persistent",
      async (source) => {
        const archived = {
          ...session,
          historicalRetryEffort: true,
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
        }
        vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [archived] })
        const fixture = catalog()
        if (source === "setting") fixture.defaultThinkingLevel = "persistent"
        else fixture.roles[0].selector += ":persistent"
        vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
        await mountAndResume()
        expect(effort().disabled).toBe(true)
        expect(model().disabled).toBe(false)
        expect(element<HTMLButtonElement>(".session-model-search-toggle").disabled).toBe(false)
        await choose(model(), selected.model)
        expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(0, 7)).toEqual([
          started.terminalId,
          selected.model,
          null,
          expect.any(Array),
          null,
          null,
          null,
        ])
      },
    )
    it.each(["19.8.2", "19.8.3"])(
      "does not seed a short resume from the retry's archived effort under CLI %s",
      async (version) => {
        const archived = {
          ...session,
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
          historicalRetryEffort: true,
        }
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          runtime: { ...bootstrap.runtime, ompVersion: `omp/${version}` },
          sessions: [archived],
        })
        await mountAndResume()
        expect(vi.mocked(api.startTerminal).mock.calls[0]?.slice(0, 5)).toEqual([
          archived.cwd,
          archived.filePath,
          120,
          36,
          null,
        ])
        expect(vi.mocked(api.startTerminal).mock.calls[0]?.slice(6).filter(Boolean)).toEqual([])
        expect(pair()).toEqual(["", ""])
        expect(effort().disabled).toBe(true)
        await choose(effort(), "high")
        expect(api.switchTerminal).not.toHaveBeenCalled()

        const scheduler = runtimeScheduler()
        const send = async (event: Partial<PtyRuntimeEvent>) => {
          await act(async () => {
            runtimeInput()({ activity: null, ...event })
            scheduler.flush()
          })
        }
        await send({
          kind: "modelChange",
          model: initialModel,
          toolApprovalScope: 1,
          selectorThrough: 120,
        })
        expect(effort().disabled).toBe(true)
        await send({
          kind: "thinkingLevelChange",
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
          toolApprovalScope: 99,
          selectorThrough: 130,
        })
        expect(effort().disabled).toBe(true)
        await send({
          kind: "thinkingLevelChange",
          thinkingLevel: "medium",
          configuredThinkingLevel: "auto",
          toolApprovalScope: 1,
          selectorThrough: 140,
        })
        expect(pair()).toEqual([initialModel, "auto"])
        expect(effort().disabled).toBe(false)
        await emit("pty-session", {
          ...binding,
          selectorBinding: "restored",
          session: archived,
          toolApprovalScope: 1,
          runtimeSnapshotEnd: 110,
        })
        expect(pair()).toEqual([initialModel, "auto"])
        await choose(effort(), "low")
        expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(1, 7)).toEqual([
          initialModel,
          "low",
          expect.any(Array),
          initialModel,
          "medium",
          "auto",
        ])
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
      },
    )
    it.each(["before", "after"])(
      "keeps waiting for a model on effort alone %s launch ACK",
      async (order) => {
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await start()
        const scheduler = runtimeScheduler()
        if (order === "after") await act(async () => pending.resolve(launch))
        await act(async () => {
          runtimeInput()({
            kind: "thinkingLevelChange",
            activity: null,
            thinkingLevel: "high",
            toolApprovalScope: 1,
            selectorThrough: 75,
          })
          scheduler.flush()
        })
        if (order === "before") await act(async () => pending.resolve(launch))
        expect(element(".session-startup-pending").textContent).toContain("Ждём подтверждения")
        expect(pair()).toEqual(["", ""])
        expect(effort().disabled).toBe(true)
      },
    )

    it.each(["before", "after"])(
      "waits for OMP evidence when the catalogue arrives %s launch ACK",
      async (order) => {
        const pending = deferred<TerminalStarted>(),
          loading = deferred<OmpConfigSnapshot>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        vi.mocked(api.loadOmpConfig).mockReturnValue(loading.promise)
        await start()
        if (order === "before") await act(async () => loading.resolve(catalog()))
        await act(async () => pending.resolve(launch))
        if (order === "after") await act(async () => loading.resolve(catalog()))
        expect(pair()).toEqual(["", ""])
        expect(model().disabled).toBe(false)
        expect(effort().disabled).toBe(true)
        await choose(effort(), "high")
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(
          invokeMock.mock.calls.some(
            ([cmd]) => cmd === "write_terminal" || cmd === "write_terminal_binary",
          ),
        ).toBe(false)
        await emit("pty-session", binding)
        expect(effort().disabled).toBe(true)
        await emit("pty-selection", {
          ...observation,
          state: {
            ...selected,
            model: initialModel,
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
          },
        })
        expect(pair()).toEqual([initialModel, "medium"])
        expect(effort().disabled).toBe(false)
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          ...selected,
          terminalId: started.terminalId,
          model: initialModel,
          sessionPath: session.filePath,
          verifiedThrough: 200,
        })
        await choose(effort(), "high")
        expect(api.switchTerminal).toHaveBeenCalledExactlyOnceWith(
          started.terminalId,
          initialModel,
          "high",
          expect.arrayContaining(["medium", "high"]),
          initialModel,
          "medium",
          "medium",
          false,
          2,
          0,
        )
        expect(pair()).toEqual([initialModel, "high"])
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
      },
    )
    it.each(["before", "after"])(
      "observes only the first fresh transcript %s launch ACK",
      async (order) => {
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await start()
        if (order === "after") {
          await act(async () => pending.resolve(launch))
          await emit("pty-selection", { ...observation, scope: 55 })
          expect(pair()).toEqual(["", ""])
          expect(effort().disabled).toBe(true)
        }
        await emit("pty-session", binding)
        await emit("pty-selection", { ...observation, sessionPath: "other" })
        await emit("pty-selection", observation)
        if (order === "before") await act(async () => pending.resolve(launch))
        expect(pair()).toEqual([selected.model, "high"])
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
      },
    )
    it.each(["high", null])(
      "shows the explicit launch request with effort %s, not an actual setting",
      async (thinkingLevel) => {
        const request = { selector: initialModel, thinkingLevel }
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          settings: {
            ...bootstrap.settings,
            workspaceLaunchPresets: { project: [{ name: "Explicit", model: request }] },
          },
        })
        await act(async () => root.render(<App />))
        await act(async () => element(".project-preset-actions button").click())
        expect(vi.mocked(api.startTerminal).mock.calls[0][6]).toEqual(request)
        expect(pair()).toEqual([request.selector, ""])
        expect(model().selectedOptions[0].textContent).toMatch(/Запрошена/)
        expect(effort().selectedOptions[0].textContent).toMatch(
          thinkingLevel ? /Запрошен/ : /Не подтверждён/,
        )
        expect(effort().disabled).toBe(true)
        await choose(effort(), "medium")
        expect(api.switchTerminal).not.toHaveBeenCalled()
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          ...selected,
          terminalId: started.terminalId,
        })
        await choose(model(), selected.model)
        expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(1, 7)).toEqual([
          selected.model,
          null,
          expect.any(Array),
          null,
          null,
          null,
        ])
        expect(effort().value).toBe("")
        expect(effort().disabled).toBe(true)
      },
    )

    it.each(["newer snapshot", "older snapshot", "older ACK", "newer ACK"])(
      "honours the first binding watermark: %s",
      async (order) => {
        await start()
        const pending = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
        vi.mocked(api.switchTerminal).mockReturnValueOnce(pending.promise)
        await choose(model(), selected.model)
        const snapshotWins = order === "newer snapshot" || order === "older ACK"
        const ack = () =>
          act(async () =>
            pending.resolve({
              ...selected,
              terminalId: started.terminalId,
              sessionPath: session.filePath,
              verifiedThrough: 200,
            }),
          )
        const observe = () =>
          emit("pty-selection", {
            ...observation,
            through: snapshotWins ? 301 : 110,
            state: { ...selected, model: initialModel },
          })
        if (order.endsWith("ACK")) {
          await emit("pty-session", binding)
          await observe()
          await ack()
        } else {
          await ack()
          await emit("pty-session", binding)
          await observe()
        }
        expect(pair()).toEqual([snapshotWins ? initialModel : selected.model, "high"])
      },
    )
    it("orders live changes around a held switch ACK and permits a rewritten transcript", async () => {
      await start()
      await emit("pty-session", binding)
      await emit("pty-selection", observation)
      const pending = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
      vi.mocked(api.switchTerminal).mockReturnValueOnce(pending.promise)
      await choose(effort(), "medium")
      const scheduler = runtimeScheduler()
      const change = (level: string, through: number, reset = false) =>
        runtimeInput()({
          kind: "thinkingLevelChange",
          activity: null,
          toolApprovalScope: 2,
          thinkingLevel: level,
          configuredThinkingLevel: level,
          selectorThrough: through,
          selectorGeneration: reset ? 1 : 0,
        })
      await act(async () => change("low", 260))
      await act(async () =>
        pending.resolve({
          ...selected,
          terminalId: started.terminalId,
          thinkingLevel: "medium",
          configuredThinkingLevel: "medium",
          sessionPath: session.filePath,
          verifiedThrough: 200,
        }),
      )
      await act(async () => scheduler.flush())
      expect(pair()).toEqual([selected.model, "low"])
      await act(async () => {
        change("high", 150, true)
        scheduler.flush()
      })
      expect(pair()).toEqual([selected.model, "high"])
    })
    it.each(["unavailable", "duplicate", "unsupported"])(
      "rejects an observed effort without a usable exact catalogue model: %s",
      async (reason) => {
        const c = catalog()
        if (reason === "unavailable") c.models[0].available = false
        if (reason === "duplicate") c.models.push({ ...c.models[0], selector: "provider/INITIAL" })
        if (reason === "unsupported") c.models[0].thinking = ["low", "high"]
        vi.mocked(api.loadOmpConfig).mockResolvedValue(c)
        await start()
        await emit("pty-session", binding)
        await emit("pty-selection", {
          ...observation,
          state: {
            ...selected,
            model: initialModel,
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
          },
        })
        expect(effort().disabled).toBe(true)
        await choose(effort(), "high")
        expect(api.switchTerminal).not.toHaveBeenCalled()
      },
    )
    it("explains ordinary fresh startup without making a model or effort claim", async () => {
      await start()
      const pending = () => container.querySelector<HTMLElement>(".session-startup-pending")
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        started.cwd,
        null,
        120,
        36,
        null,
        false,
      )
      expect(pending()?.textContent).toBe(
        "Ждём подтверждения модели и уровня от OMP. Это не значит, что настройки не применились.",
      )
      expect(pending()?.getAttribute("role")).toBe("status")
      await act(async () => model().focus())
      expect(document.activeElement).toBe(model())
      expect(model().getAttribute("aria-describedby")).toBe(pending()?.id)
      expect(pair()).toEqual(["", ""])
      expect(effort().disabled).toBe(true)
      await choose(effort(), "high")
      expect(api.switchTerminal).not.toHaveBeenCalled()

      await emit("pty-session", binding)
      await emit("pty-selection", { ...observation, scope: 79 })
      expect(pending()).not.toBeNull()
      expect(effort().disabled).toBe(true)
      await emit("pty-selection", observation)
      expect(pending()).toBeNull()
      expect(model().hasAttribute("aria-describedby")).toBe(false)
      expect(pair()).toEqual([selected.model, "high"])
      expect(effort().disabled).toBe(false)
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(api.switchTerminal).not.toHaveBeenCalled()
    })

    it("keeps waiting after a header-only snapshot until OMP reports a model", async () => {
      await start()
      await emit("pty-session", binding)
      await emit("pty-selection", {
        ...observation,
        state: { model: null, modelRole: null, thinkingLevel: null, configuredThinkingLevel: null },
      })
      expect(container.querySelector(".session-startup-pending")).not.toBeNull()
      expect(pair()).toEqual(["", ""])
      const scheduler = runtimeScheduler()
      await act(async () => {
        runtimeInput()({
          kind: "modelChange",
          model: selected.model,
          toolApprovalScope: 2,
          selectorThrough: 120,
        })
        scheduler.flush()
      })
      expect(container.querySelector(".session-startup-pending")).toBeNull()
      expect(pair()).toEqual([selected.model, ""])
      expect(effort().disabled).toBe(true)
    })

    it("switches only the model before a preset reports its actual model and level", async () => {
      await start()
      vi.mocked(api.switchTerminal).mockResolvedValueOnce({
        ...selected,
        terminalId: started.terminalId,
      })
      expect(pair()).toEqual(["", ""])
      await choose(model(), selected.model)
      expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(1, 7)).toEqual([
        selected.model,
        null,
        expect.any(Array),
        null,
        null,
        null,
      ])
      expect(pair()).toEqual([selected.model, ""])
      expect(effort().disabled).toBe(true)
    })
    it("rejects a first path ACK after A → B → the same A, even with an older history watermark", async () => {
      await start()
      const pending = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
      vi.mocked(api.switchTerminal).mockReturnValueOnce(pending.promise)
      await choose(model(), selected.model)
      await emit("pty-session", binding)
      await emit("pty-session", {
        ...binding,
        toolApprovalScope: 3,
        selectorBinding: "handoff",
        session: { ...session, id: "B", filePath: "B.jsonl" },
      })
      await emit("pty-session", { ...binding, toolApprovalScope: 4, selectorBinding: "handoff" })
      await act(async () =>
        pending.resolve({
          ...selected,
          terminalId: started.terminalId,
          sessionPath: session.filePath,
          verifiedThrough: 200,
        }),
      )
      expect(pair()).toEqual(["", ""])
      expect(effort().disabled).toBe(true)
      expect(model().disabled).toBe(false)
    })
    it("rejects stale reset packets and old-file ACKs even when the new offset is smaller", async () => {
      await start()
      await emit("pty-session", binding)
      await emit("pty-selection", observation)
      const pending = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
      vi.mocked(api.switchTerminal).mockReturnValueOnce(pending.promise)
      await choose(effort(), "medium")
      const scheduler = runtimeScheduler()
      const change = (level: string, offset: number, generation = 1) =>
        runtimeInput()({
          kind: "thinkingLevelChange",
          activity: null,
          toolApprovalScope: 2,
          thinkingLevel: level,
          configuredThinkingLevel: level,
          selectorThrough: offset,
          selectorGeneration: generation,
        })
      await act(async () => {
        change("low", 90)
        change("high", 120)
        change("low", 90)
        change("low", 350, 0)
        scheduler.flush()
      })
      expect(pair()).toEqual([selected.model, "high"])
      await act(async () =>
        pending.resolve({
          ...selected,
          terminalId: started.terminalId,
          thinkingLevel: "medium",
          configuredThinkingLevel: "medium",
          sessionPath: session.filePath,
          verifiedThrough: 200,
        }),
      )
      expect(pair()).toEqual([selected.model, "high"])
      await act(async () => element(".primary-provider-pin").click())
      expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledWith(started.terminalId, true, 2, 1)
    })
    it.each(["retryFallbackApplied", "modelChange"] as const)(
      "never borrows a default from a temporary %s",
      async (kind) => {
        await start()
        await emit("pty-session", binding)
        await emit("pty-selection", {
          ...observation,
          state: {
            ...selected,
            model: initialModel,
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
          },
        })
        const scheduler = runtimeScheduler()
        await act(async () => {
          runtimeInput()({
            kind,
            model: selected.model,
            activity: null,
            toolApprovalScope: 2,
            selectorThrough: 160,
            modelRole: "default",
            fallbackRole: "default",
            fallbackTo: selected.model + ":high",
            resolvedModelIsFallback: kind === "modelChange",
          })
          runtimeInput()({ kind: "activity", activity: "idle" })
          scheduler.flush()
        })
        expect(pair()).toEqual(["", ""])
        expect(effort().disabled).toBe(true)
        await act(async () => element(".primary-provider-pin").click())
        expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          ...selected,
          terminalId: started.terminalId,
          sessionPath: session.filePath,
          verifiedThrough: 210,
        })
        await choose(model(), initialModel)
        expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(1, 7)).toEqual([
          initialModel,
          null,
          expect.any(Array),
          null,
          null,
          null,
        ])
      },
    )
    it("does not resurrect A after /new, a late switch ACK, or a stale watcher", async () => {
      await start()
      await emit("pty-session", binding)
      await emit("pty-selection", observation)
      const pending = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
      vi.mocked(api.switchTerminal).mockReturnValueOnce(pending.promise)
      await choose(effort(), "medium")
      await emit("pty-selection", { kind: "invalidated", terminalId: started.terminalId, scope: 2 })
      expect(pair()).toEqual(["", ""])
      expect(model().disabled).toBe(true)
      await act(async () =>
        pending.resolve({
          ...selected,
          terminalId: started.terminalId,
          sessionPath: session.filePath,
          verifiedThrough: 200,
        }),
      )
      await emit("pty-session", {
        ...binding,
        toolApprovalScope: 3,
        selectorBinding: "handoff",
        session: { ...session, id: "B", filePath: "B.jsonl" },
      })
      await emit("pty-selection", observation)
      const scheduler = runtimeScheduler()
      await act(async () => {
        runtimeInput()({
          kind: "modelChange",
          model: selected.model,
          activity: null,
          toolApprovalScope: 2,
          selectorThrough: 300,
        })
        scheduler.flush()
      })
      expect(pair()).toEqual(["", ""])
      expect(model().disabled).toBe(false)
      expect(effort().disabled).toBe(true)
      expect(api.switchTerminal).toHaveBeenCalledTimes(1)
    })
    const archived = { ...session, selectionTruncated: true }
    const restored = {
      kind: "restored",
      terminalId: launch.terminalId,
      scope: launch.toolApprovalScope,
      through: 5_000_000,
      identity: {
        id: archived.id,
        cwd: archived.cwd,
        createdAt: archived.createdAt,
        filePath: archived.filePath,
      },
      state: { ...selected, modelRole: "temporary" },
    } as const
    const continuation = {
      ...session,
      id: "continuation",
      filePath: "C:/fixture/sessions/continuation.jsonl",
      title: "Continuation B",
      createdAt: "2026-09-13T00:01:00Z",
    }
    const handoff = { ...binding, selectorBinding: "handoff", session: continuation } as const
    it.each([
      ["fixed", "handoff", "pin", "new receipt", "uncommitted handoff"],
      ["fixed", "handoff", "pin", "unrelated receipts", "uncommitted handoff"],
      ["fixed", "handoff", "switch", "new receipt", "uncommitted handoff"],
      ["fixed", "handoff", "switch", "unrelated receipts", "uncommitted handoff"],
      ["model-only", "handoff", "pin", "new receipt", "uncommitted handoff"],
      ["model-only", "handoff", "pin", "unrelated receipts", "uncommitted handoff"],
      ["model-only", "handoff", "switch", "new receipt", "uncommitted handoff"],
      ["model-only", "handoff", "switch", "unrelated receipts", "uncommitted handoff"],
      ["fixed", "direct", "switch", "new receipt", "rendered"],
      ["model-only", "direct", "switch", "new receipt", "rendered"],
      ["fixed", "handoff", "switch", "new receipt", "rendered"],
      ["model-only", "handoff", "switch", "new receipt", "rendered"],
      ["fixed", "direct", "pin", "new receipt", "rendered"],
      ["model-only", "direct", "pin", "new receipt", "rendered"],
      ["fixed", "handoff", "pin", "new receipt", "rendered"],
      ["model-only", "handoff", "pin", "new receipt", "rendered"],
      ["fixed", "direct", "switch", "unrelated receipts", "rendered"],
      ["model-only", "handoff", "pin", "unrelated receipts", "rendered"],
      ["fixed", "direct", "switch", "new receipt", "before first render"],
      ["model-only", "direct", "switch", "new receipt", "before first render"],
      ["fixed", "handoff", "switch", "new receipt", "before first render"],
      ["model-only", "handoff", "switch", "new receipt", "before first render"],
      ["fixed", "direct", "pin", "new receipt", "before first render"],
      ["model-only", "direct", "pin", "new receipt", "before first render"],
      ["fixed", "handoff", "pin", "new receipt", "before first render"],
      ["model-only", "handoff", "pin", "new receipt", "before first render"],
      ["fixed", "direct", "switch", "unrelated receipts", "before first render"],
      ["model-only", "handoff", "pin", "unrelated receipts", "before first render"],
    ] as const)(
      "uses the rendered selector only if current for an explicit %s %s resume (%s, %s, %s)",
      async (choice, route, command, pending, stage) => {
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          runtime: { ...bootstrap.runtime, ompVersion: "omp/19.8.6" },
          sessions: [session],
        })
        invokeMock.mockImplementation(async (command: string) => {
          if (command !== "read_session_transcript") throw new Error(command)
          return {
            session,
            entries: [],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          } satisfies SessionTranscript
        })
        const startupAck = stage === "before first render" ? deferred<TerminalStarted>() : null
        if (startupAck) vi.mocked(api.startTerminal).mockReturnValueOnce(startupAck.promise)
        await act(async () => root.render(<App />))
        await act(async () =>
          element(".workspace-continuation-actions button:not(.workspace-resume)").click(),
        )
        element<HTMLDetailsElement>(".transcript-resume-model").open = true
        await choose(element(".transcript-resume-model select"), selected.model)
        const requestedEffort = choice === "fixed" ? "medium" : null
        if (requestedEffort)
          await choose(element(".transcript-resume-effort select"), requestedEffort)
        await act(async () => element(".transcript-resume-model button").click())
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          session.cwd,
          session.filePath,
          120,
          36,
          null,
          false,
          null,
          { selector: selected.model, thinkingLevel: requestedEffort },
          { id: session.id, cwd: session.cwd, createdAt: session.createdAt },
        )
        if (route === "handoff" && stage !== "uncommitted handoff")
          await emit("pty-session", handoff)
        const scope = route === "handoff" ? handoff.toolApprovalScope : launch.toolApprovalScope
        const currentJournal = route === "handoff" ? continuation : session
        const scheduler = runtimeScheduler()
        const receive = runtimeInput()
        await act(async () => {
          if (stage === "uncommitted handoff") {
            const onHandoff = vi
              .mocked(listen)
              .mock.calls.find(
                ([name]) => name === "pty-session",
              )![1] as EventCallback<PtySessionEvent>
            onHandoff({ event: "pty-session", id: 1, payload: handoff })
          }
          receive({
            kind: "modelChange",
            model: selected.model,
            activity: null,
            toolApprovalScope: scope,
            selectorThrough: 110,
          })
          receive({
            kind: "thinkingLevelChange",
            thinkingLevel: "low",
            configuredThinkingLevel: "low",
            activity: null,
            toolApprovalScope: scope,
            selectorThrough: 120,
          })
          if (stage === "uncommitted handoff") {
            // 2 real selector packets + 62 ordinary events = production count-limit flush.
            // No artificial RAF flush, no artificial component call.
            for (let i = 0; i < 62; i++) receive({ kind: "activity", activity: null })
            if (pending === "new receipt")
              receive({
                kind: "modelChange",
                model: initialModel,
                activity: null,
                toolApprovalScope: scope,
                selectorThrough: 130,
              })
            else {
              receive({
                kind: "modelChange",
                model: initialModel,
                activity: null,
                toolApprovalScope: scope,
                selectorThrough: 115,
              })
              receive({
                kind: "modelChange",
                model: initialModel,
                activity: null,
                toolApprovalScope: scope + 9,
                selectorThrough: 130,
              })
            }
          } else scheduler.flush()
        })
        const queueModelChange = (changes: Partial<PtyRuntimeEvent> = {}) =>
          receive({
            kind: "modelChange",
            model: initialModel,
            activity: null,
            toolApprovalScope: scope,
            selectorThrough: 130,
            ...changes,
          })
        const queueUnrelated = () => {
          queueModelChange({ terminalId: "unrelated-terminal", selectorThrough: 1_000 })
          queueModelChange({ toolApprovalScope: scope + 10, selectorThrough: 1_000 })
          queueModelChange({ selectorThrough: 115 })
          receive({ kind: "activity", activity: "idle" })
        }
        if (startupAck) {
          await act(async () => {
            startupAck.resolve(launch)
            // The invoke has completed, but React has not committed the prepared tab.
            for (let tick = 0; tick < 10; tick++) await Promise.resolve()
            expect(container.querySelector(".terminal-tab")).toBeNull()
            if (pending === "new receipt") queueModelChange()
            else queueUnrelated()
          })
        }
        const pin = element<HTMLButtonElement>(".primary-provider-pin")
        expect(pair()).toEqual([selected.model, "low"])
        expect(effort().disabled).toBe(false)
        expect(pin.disabled).toBe(false)
        if (pending === "new receipt") {
          if (!startupAck && stage !== "uncommitted handoff")
            await act(async () => queueModelChange())
          // The accepted receipt is queued, but no frame has replaced Actual/low.
          expect(pair()).toEqual([selected.model, "low"])
          if (command === "switch") {
            vi.mocked(api.switchTerminal).mockReturnValueOnce(
              deferred<Awaited<ReturnType<typeof api.switchTerminal>>>().promise,
            )
            await choose(effort(), "medium")
            expect(api.switchTerminal).not.toHaveBeenCalled()
            vi.mocked(api.switchTerminal).mockReset()
          } else {
            vi.mocked(api.setTerminalPrimaryProviderPin).mockReturnValueOnce(
              deferred<TerminalStarted>().promise,
            )
            await act(async () => pin.click())
            expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
            vi.mocked(api.setTerminalPrimaryProviderPin).mockReset()
          }
          await act(async () => {
            receive({
              kind: "thinkingLevelChange",
              thinkingLevel: "high",
              configuredThinkingLevel: "high",
              activity: null,
              toolApprovalScope: scope,
              selectorThrough: 140,
            })
            scheduler.flush()
          })
          expect(pair()).toEqual([initialModel, "high"])
        } else {
          if (!startupAck) await act(async () => queueUnrelated())
          expect(pair()).toEqual([selected.model, "low"])
        }
        if (command === "switch") {
          const [liveModel, liveEffort] = pair()
          vi.mocked(api.switchTerminal).mockResolvedValueOnce({
            ...selected,
            model: liveModel,
            terminalId: launch.terminalId,
            thinkingLevel: "medium",
            configuredThinkingLevel: "medium",
            sessionPath: currentJournal.filePath,
            verifiedThrough: 200,
          })
          await choose(effort(), "medium")
          expect(api.switchTerminal).toHaveBeenCalledExactlyOnceWith(
            launch.terminalId,
            liveModel,
            "medium",
            expect.any(Array),
            liveModel,
            liveEffort,
            liveEffort,
            false,
            scope,
            0,
          )
        } else {
          vi.mocked(api.setTerminalPrimaryProviderPin).mockResolvedValueOnce({
            ...launch,
            terminalId: "pinned-restart",
            toolApprovalScope: scope + 1,
          })
          await act(async () => pin.click())
          expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledExactlyOnceWith(
            launch.terminalId,
            true,
            scope,
            0,
          )
        }
      },
    )
    it.each([
      ["before", false],
      ["after", false],
      ["before", true],
      ["after", true],
    ] as const)(
      "reads the continuation and waits for its model when handoff arrives %s resume ACK (historical retry effort: %s)",
      async (order, historicalRetryEffort) => {
        const previous = {
          ...session,
          model: initialModel,
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
          historicalRetryEffort,
        }
        vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [previous] })
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await mountAndResume()
        if (order === "after") await act(async () => pending.resolve(launch))
        await emit("pty-session", handoff)
        // A late event from the previous journal has a higher byte offset than B.
        const scheduler = runtimeScheduler()
        const send = async (event: Partial<PtyRuntimeEvent>) => {
          await act(async () => {
            runtimeInput()({ activity: null, ...event })
            scheduler.flush()
          })
        }
        await send({
          kind: "modelChange",
          model: initialModel,
          toolApprovalScope: 1,
          selectorThrough: 5_000_100,
        })
        await send({
          kind: "thinkingLevelChange",
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
          toolApprovalScope: 1,
          selectorThrough: 5_000_120,
        })
        if (order === "before") await act(async () => pending.resolve(launch))

        expect(element(".terminal-tab.is-active").textContent).toContain(continuation.title)
        expect(pair()).toEqual(["", ""])
        expect(model().selectedOptions[0].textContent).toBe(t("ru", "awaitingSessionModel"))
        expect(effort().disabled).toBe(true)
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          previous.cwd,
          previous.filePath,
          120,
          36,
          null,
          false,
        )
        await choose(effort(), "low")
        expect(api.switchTerminal).not.toHaveBeenCalled()

        await send({
          kind: "modelChange",
          model: selected.model,
          toolApprovalScope: 2,
          selectorThrough: 110,
        })
        expect(pair()).toEqual([selected.model, ""])
        expect(effort().disabled).toBe(true)
        await send({
          kind: "thinkingLevelChange",
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
          toolApprovalScope: 2,
          selectorThrough: 120,
        })
        expect(pair()).toEqual([selected.model, "low"])
        expect(effort().disabled).toBe(false)
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          ...selected,
          terminalId: started.terminalId,
          thinkingLevel: "medium",
          configuredThinkingLevel: "medium",
          sessionPath: continuation.filePath,
          verifiedThrough: 200,
        })
        await choose(effort(), "medium")
        expect(api.switchTerminal).toHaveBeenCalledExactlyOnceWith(
          started.terminalId,
          selected.model,
          "medium",
          expect.arrayContaining(["low", "medium"]),
          selected.model,
          "low",
          "low",
          false,
          2,
          0,
        )
        expect(api.startTerminal).toHaveBeenCalledTimes(1)

        invokeMock.mockImplementation(async (command: string, { path }: { path: string }) => {
          if (command !== "read_session_transcript") throw new Error(command)
          const next = path === continuation.filePath
          const text = next ? "B-only" : "A-only"
          return {
            session: next ? continuation : previous,
            entries: [
              {
                id: "marker",
                timestamp: "",
                role: "assistant",
                text,
                dialogueText: text,
                category: "dialogue",
              },
            ],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          } satisfies SessionTranscript
        })
        await act(async () => element(`[title="${t("ru", "transcriptReadHint")}"]`).click())
        expect(invokeMock).toHaveBeenCalledExactlyOnceWith(
          "read_session_transcript",
          { path: continuation.filePath },
          undefined,
        )
        expect(element(".transcript-panel").textContent).toContain("B-only")
      },
    )
    it("keeps live evidence from an early handoff without borrowing the old archive or effort", async () => {
      vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [archived] })
      const pending = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
      await mountAndResume()
      const oldSelection = { ...restored, state: { ...restored.state, model: initialModel } }
      await emit("pty-selection", oldSelection)
      await emit("pty-session", handoff)
      await emit("pty-session", { ...handoff, session, toolApprovalScope: 1 })
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      await act(async () =>
        send({
          kind: "modelChange",
          activity: null,
          model: selected.model,
          toolApprovalScope: 2,
          selectorThrough: 110,
        }),
      )
      await act(async () => pending.resolve({ ...launch, restoringSelection: true }))
      await emit("pty-selection", oldSelection)
      const reportEffort = async (
        toolApprovalScope: number,
        selectorThrough: number,
        level: string,
      ) =>
        act(async () => {
          send({
            kind: "thinkingLevelChange",
            activity: null,
            thinkingLevel: level,
            configuredThinkingLevel: level,
            toolApprovalScope,
            selectorThrough,
          })
          scheduler.flush()
        })
      await reportEffort(1, 5_000_100, "high")
      expect(pair()).toEqual([selected.model, ""])
      expect(effort().disabled).toBe(true)
      await reportEffort(2, 120, "low")
      expect(pair()).toEqual([selected.model, "low"])
      expect(element(".session-item.is-selected .workspace-session-model").textContent).toBe(
        "Actual",
      )
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(api.switchTerminal).not.toHaveBeenCalled()
    })
    const primaryPin = () => element<HTMLButtonElement>(".primary-provider-pin")
    const expectSavedPair = () => {
      expect(pair()).toEqual(["", ""])
      expect(model().selectedOptions[0].textContent).toBe("Actual (из истории)")
      expect(element(".session-saved-preview").textContent).toBe(
        `Сохранённая модель: ${selected.model} · Высокий`,
      )
      expect(effort().selectedOptions[0].textContent).toBe("Высокий")
      expect(element(".workspace-session-model").textContent).toBe("Actual (из истории)")
      expect(model().disabled).toBe(false)
      expect(effort().disabled).toBe(true)
      expect(primaryPin().disabled).toBe(true)
    }
    it("replaces a stale large saved model and effort with the selected branch pair", async () => {
      const fixture = catalog()
      fixture.models[0].thinking = ["low", "medium", "high", "max"]
      vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        sessions: [{ ...archived, thinkingLevel: "max", configuredThinkingLevel: "max" }],
      })
      await mountAndResume()
      await emit("pty-selection", restored)
      expectSavedPair()
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(api.switchTerminal).not.toHaveBeenCalled()
    })
    it.each(["before", "after"])(
      "restores a large saved session %s launch ACK without guessing the catalogue default",
      async (order) => {
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [archived] })
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await act(async () => root.render(<App />))
        expect(container.querySelector(".hero-saved-model button:not(:disabled)")).toBeNull()
        await act(async () => element('[title="Продолжить сессию"]').click())
        if (order === "before") await emit("pty-selection", restored)
        await act(async () => pending.resolve({ ...launch, restoringSelection: true }))
        if (order === "after") {
          expect(pair()).toEqual(["", ""])
          expect(model().disabled).toBe(false)
          expect(effort().disabled).toBe(true)
          expect(element<HTMLButtonElement>(".primary-provider-pin").disabled).toBe(true)
          await choose(effort(), "high")
          await emit("pty-selection", { ...restored, scope: 2 })
          await emit("pty-selection", {
            ...restored,
            identity: { ...restored.identity, createdAt: "different" },
          })
          expect(pair()).toEqual(["", ""])
          await emit("pty-selection", restored)
        }
        expectSavedPair()
        expect(model().title).toBe("Сохранённая модель")
        await choose(effort(), "low")
        await act(async () => primaryPin().click())
        expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
        expect(api.switchTerminal).not.toHaveBeenCalled()
        expect(api.startTerminal).toHaveBeenCalledTimes(1)
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          ...selected,
          terminalId: started.terminalId,
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
          sessionPath: session.filePath,
          verifiedThrough: 5_000_100,
        })
        // A saved choice need not be the live one. Choosing it explicitly
        // sends just the absolute selector, with no Shift+Tab assumptions.
        await choose(model(), selected.model)
        expect(api.switchTerminal).toHaveBeenCalledExactlyOnceWith(
          started.terminalId,
          selected.model,
          null,
          expect.any(Array),
          null,
          null,
          null,
          false,
          1,
          0,
        )
        await emit("pty-selection", restored)
        expect(pair()).toEqual([selected.model, "low"])
      },
    )
    it.each(["modelChange", "thinkingLevelChange"] as const)(
      "does not combine an isolated %s with the large saved preview",
      async (kind) => {
        vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [archived] })
        await mountAndResume()
        await emit("pty-selection", restored)
        const scheduler = runtimeScheduler()
        const send = async (patch: Partial<PtyRuntimeEvent>) => {
          await act(async () => {
            runtimeInput()({ activity: null, toolApprovalScope: 1, ...patch })
            scheduler.flush()
          })
        }
        const modelEvent = { kind: "modelChange" as const, model: selected.model }
        const effortEvent = {
          kind: "thinkingLevelChange" as const,
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
        }
        await send({
          ...(kind === "modelChange" ? modelEvent : effortEvent),
          selectorThrough: 5_000_100,
        })
        await emit("pty-selection", restored)
        expect(pair()).toEqual([kind === "modelChange" ? selected.model : "", ""])
        expect(primaryPin().disabled).toBe(true)
        expect(effort().disabled).toBe(true)
        await choose(effort(), "medium")
        expect(api.switchTerminal).not.toHaveBeenCalled()
        if (kind === "thinkingLevelChange") {
          expectSavedPair()
          await send({ ...modelEvent, selectorThrough: 5_000_200 })
          expect(effort().disabled).toBe(true)
          expect(primaryPin().disabled).toBe(true)
        }
        await send({ ...effortEvent, selectorThrough: 5_000_300 })
        expect(pair()).toEqual([selected.model, "low"])
        expect(element(".workspace-session-model").textContent).toBe("Actual")
        expect(effort().disabled).toBe(false)
        expect(primaryPin().disabled).toBe(false)
        vi.mocked(api.switchTerminal).mockResolvedValueOnce({
          ...selected,
          terminalId: launch.terminalId,
          sessionPath: session.filePath,
          verifiedThrough: 5_000_400,
        })
        await choose(effort(), "high")
        expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(1, 7)).toEqual([
          selected.model,
          "high",
          expect.any(Array),
          selected.model,
          "low",
          "low",
        ])
        if (kind === "modelChange") {
          vi.mocked(api.setTerminalPrimaryProviderPin).mockResolvedValueOnce({
            ...launch,
            terminalId: "terminal-2",
            toolApprovalScope: 3,
          })
          await act(async () => primaryPin().click())
          expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledTimes(1)
          await emit("pty-selection", restored)
        } else {
          await send({ ...effortEvent, selectorThrough: 120, selectorGeneration: 1 })
        }
        expect(pair()).toEqual(["", ""])
        expect(effort().disabled).toBe(true)
        expect(primaryPin().disabled).toBe(true)
        expect(element(".workspace-session-model").textContent).not.toBe("Initial")
      },
    )
    it.each(["before", "after"])(
      "rejects a partial large saved discovery %s launch ACK",
      async (order) => {
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await start()
        if (order === "after") await act(async () => pending.resolve(launch))
        await emit("pty-session", { ...binding, selectorBinding: "restored", session: archived })
        if (order === "before") await act(async () => pending.resolve(launch))
        expect(pair()).toEqual(["", ""])
        expect(model().disabled).toBe(false)
        expect(effort().disabled).toBe(true)
        expect(primaryPin().disabled).toBe(true)
        expect(element(".workspace-session-model").textContent).not.toBe("Initial")
      },
    )
    it.each(["prepublication", "batched", "changed session"])(
      "ignores a stale large saved session after %s",
      async (order) => {
        const pending = deferred<TerminalStarted>()
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          sessions: [{ ...archived, model: null, thinkingLevel: null }],
        })
        vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
        await mountAndResume()
        if (order !== "prepublication") await act(async () => pending.resolve(launch))
        const scheduler = runtimeScheduler()
        if (order === "changed session") {
          await emit("pty-selection", {
            kind: "invalidated",
            terminalId: launch.terminalId,
            scope: 1,
          })
          await emit("pty-session", {
            ...binding,
            selectorBinding: "handoff",
            session: { ...session, id: "next", filePath: "new.jsonl" },
          })
        } else {
          await act(async () =>
            runtimeInput()({
              kind: "modelChange",
              model: initialModel,
              activity: null,
              toolApprovalScope: 1,
              selectorThrough: 5_000_100,
            }),
          )
        }
        await emit("pty-selection", restored)
        if (order === "prepublication") await act(async () => pending.resolve(launch))
        await act(async () => scheduler.flush())
        expect(pair()).toEqual([order === "changed session" ? "" : initialModel, ""])
        expect(effort().disabled).toBe(true)
        expect(api.switchTerminal).not.toHaveBeenCalled()
      },
    )
    it("allows an absolute model choice with no effort or source while large saved state is unknown", async () => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        sessions: [{ ...archived, model: null, thinkingLevel: null }],
      })
      await mountAndResume()
      expect(pair()).toEqual(["", ""])
      vi.mocked(api.switchTerminal).mockResolvedValueOnce({
        ...selected,
        terminalId: launch.terminalId,
        model: initialModel,
        sessionPath: session.filePath,
        verifiedThrough: 5_000_100,
      })
      await choose(model(), initialModel)
      expect(vi.mocked(api.switchTerminal).mock.calls[0]?.slice(1, 7)).toEqual([
        initialModel,
        null,
        expect.any(Array),
        null,
        null,
        null,
      ])
      await emit("pty-selection", restored)
      expect(pair()).toEqual([initialModel, "high"])
    })
    it.each(["explicit", "automatic"])(
      "does not replay a startup snapshot over %s resume",
      async (mode) => {
        if (mode === "explicit") {
          vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [session] })
          await mountAndResume()
        } else {
          await start()
          await emit("pty-session", { ...binding, selectorBinding: "restored" })
        }
        await emit("pty-selection", { ...observation, scope: mode === "explicit" ? 1 : 2 })
        expect(pair()).toEqual(["", ""])
        expect(model().selectedOptions[0].textContent).toBe("Initial (из истории)")
        expect(effort().disabled).toBe(true)
        const scheduler = runtimeScheduler()
        const scope = mode === "explicit" ? 1 : 2
        await act(async () => {
          runtimeInput()({
            kind: "thinkingLevelChange",
            thinkingLevel: "low",
            toolApprovalScope: scope,
            selectorThrough: 120,
          })
          scheduler.flush()
        })
        expect(effort().disabled).toBe(true)
        await act(async () => {
          runtimeInput()({
            kind: "modelChange",
            model: selected.model,
            toolApprovalScope: scope,
            selectorThrough: 130,
          })
          runtimeInput()({
            kind: "thinkingLevelChange",
            thinkingLevel: "high",
            toolApprovalScope: scope,
            selectorThrough: 140,
          })
          scheduler.flush()
        })
        expect(pair()).toEqual([selected.model, "high"])
        expect(api.switchTerminal).not.toHaveBeenCalled()
      },
    )
  })

  it.each([false, true])(
    "uses the new session file’s explicit effort state after rebind (prior reset: %s)",
    async (priorReset) => {
      const fixture = config("Initial")
      fixture.models[0].thinking = ["medium", "persistent"]
      vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
      await mountAndResume()
      const scheduler = runtimeScheduler()
      await act(async () => {
        runtimeInput()({
          kind: "thinkingLevelChange",
          activity: null,
          thinkingLevel: priorReset ? null : "persistent",
          configuredThinkingLevel: priorReset ? null : "persistent",
        })
        scheduler.flush()
      })
      const before = element<HTMLSelectElement>(".session-thinking-select")
      expect(before.disabled).toBe(priorReset)
      expect(before.value).toBe(priorReset ? "" : "persistent")

      // An old event was received before the bind, but its frame has not run.
      await act(async () => {
        runtimeInput()({
          kind: "thinkingLevelChange",
          activity: null,
          thinkingLevel: priorReset ? null : "persistent",
          configuredThinkingLevel: priorReset ? null : "persistent",
        })
      })
      const emitSession = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        emitSession({
          event: "pty-session",
          id: 2,
          payload: {
            terminalId: started.terminalId,
            session: {
              ...bootstrap.sessions[0],
              id: "rebound-session",
              filePath: "C:/fixture/project/rebound.jsonl",
              model: "provider/Initial",
              thinkingLevel: priorReset ? "medium" : null,
              configuredThinkingLevel: priorReset ? "medium" : null,
              thinkingReset: priorReset ? undefined : true,
            },
          },
        }),
      )
      await act(async () => scheduler.flush())
      const after = element<HTMLSelectElement>(".session-thinking-select")
      expect(after.disabled).toBe(!priorReset)
      expect(after.value).toBe(priorReset ? "medium" : "")
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(api.switchTerminal).not.toHaveBeenCalled()
    },
  )

  it("does not apply an old switch response to a newly bound history", async () => {
    const fixture = config("Initial")
    fixture.models[0].thinking = ["medium", "persistent"]
    vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
    await mountAndResume()
    const switchResult = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
    vi.mocked(api.switchTerminal).mockReturnValueOnce(switchResult.promise)
    await act(async () => {
      const thinking = element<HTMLSelectElement>(".session-thinking-select")
      thinking.value = "persistent"
      thinking.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(api.switchTerminal).toHaveBeenCalledTimes(1)

    const emitSession = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      emitSession({
        event: "pty-session",
        id: 2,
        payload: {
          terminalId: started.terminalId,
          session: {
            ...bootstrap.sessions[0],
            id: "rebound-session",
            filePath: "C:/fixture/project/rebound.jsonl",
            model: "provider/Initial",
            thinkingLevel: null,
            configuredThinkingLevel: null,
            thinkingReset: true,
          },
        },
      }),
    )
    await act(async () =>
      switchResult.resolve({
        terminalId: started.terminalId,
        model: "provider/Initial",
        modelRole: "default",
        thinkingLevel: "persistent",
        configuredThinkingLevel: "persistent",
        thinkingReset: false,
      }),
    )
    const thinking = element<HTMLSelectElement>(".session-thinking-select")
    expect(thinking.value).toBe("")
    expect(thinking.disabled).toBe(true)
    expect(element<HTMLSelectElement>(".session-model-select").disabled).toBe(false)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  })

  it.each(["global", "role"] as const)(
    "does not use the %s catalogue default as confirmed runtime state on a cold launch",
    async (source) => {
      const catalogue = deferred<OmpConfigSnapshot>()
      vi.mocked(api.loadOmpConfig).mockReturnValue(catalogue.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".new-session-button").click())
      expect(api.startTerminal).toHaveBeenCalledTimes(1)

      const fixture = config("Initial")
      fixture.defaultThinkingLevel = source === "global" ? "persistent" : "medium"
      if (source === "role") fixture.roles[0].selector += ":persistent"
      fixture.models[0].thinking = ["medium", "persistent"]
      fixture.models.push({
        ...fixture.models[0],
        id: "secondary",
        name: "Secondary",
        selector: "provider/secondary",
        thinking: ["medium"],
      })
      await act(async () => catalogue.resolve(fixture))
      const model = element<HTMLSelectElement>(".session-model-select")
      const thinking = element<HTMLSelectElement>(".session-thinking-select")
      expect(model.disabled).toBe(true)
      expect(thinking.disabled).toBe(true)
      expect(thinking.value).toBe("")
      await act(async () => {
        model.value = "provider/secondary"
        model.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(api.switchTerminal).not.toHaveBeenCalled()

      const scheduler = runtimeScheduler()
      await act(async () => {
        runtimeInput()({ kind: "modelChange", model: "provider/Initial", activity: null })
        scheduler.flush()
      })
      expect(model.disabled).toBe(true)
      expect(thinking.disabled).toBe(true)
      await act(async () => {
        runtimeInput()({
          kind: "thinkingLevelChange",
          activity: null,
          model: "provider/Initial",
          thinkingLevel: "persistent",
          configuredThinkingLevel: "persistent",
        })
        scheduler.flush()
      })
      expect(model.disabled).toBe(false)
      expect(thinking.disabled).toBe(false)
      expect(thinking.value).toBe("persistent")
    },
  )

  it.each([
    { order: "discovery-first", snapshotEnd: 100 },
    { order: "response-first", snapshotEnd: 100 },
    { order: "discovery-first", snapshotEnd: 300 },
    { order: "response-first", snapshotEnd: 300 },
  ])(
    "reconciles the first history and switch result ($order, $snapshotEnd)",
    async ({ order, snapshotEnd }) => {
      const fixture = config("Initial")
      fixture.defaultThinkingLevel = "persistent"
      fixture.models[0].thinking = ["medium", "persistent"]
      fixture.models.push({
        ...fixture.models[0],
        id: "secondary",
        name: "Secondary",
        selector: "provider/secondary",
        thinking: ["low", "medium", "max"],
      })
      vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
      await act(async () => root.render(<App />))
      await act(async () => element(".new-session-button").click())
      const switchResult = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
      vi.mocked(api.switchTerminal).mockReturnValueOnce(switchResult.promise)
      await act(async () => {
        const model = element<HTMLSelectElement>(".session-model-select")
        model.value = "provider/secondary"
        model.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(api.switchTerminal).toHaveBeenCalledTimes(1)

      const emitSession = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
      const firstPath = "C:/fixture/project/first-created.jsonl"
      const bind = () =>
        act(async () =>
          emitSession({
            event: "pty-session",
            id: 2,
            payload: {
              terminalId: started.terminalId,
              runtimeSnapshotEnd: snapshotEnd,
              session: {
                ...bootstrap.sessions[0],
                id: "first-created",
                filePath: firstPath,
                model: "provider/Initial",
                thinkingLevel: "persistent",
                configuredThinkingLevel: "persistent",
              },
            },
          }),
        )
      const runtime = {
        terminalId: started.terminalId,
        model: "provider/secondary",
        modelRole: "default",
        thinkingLevel: "medium",
        configuredThinkingLevel: "medium",
        thinkingReset: false,
        sessionPath: firstPath,
        verifiedThrough: 200,
      }
      const complete = () => act(async () => switchResult.resolve(runtime))
      if (order === "discovery-first") {
        await bind()
        expect(element<HTMLSelectElement>(".session-thinking-select").disabled).toBe(true)
        await complete()
      } else {
        await complete()
        await bind()
      }
      const model = element<HTMLSelectElement>(".session-model-select")
      const thinking = element<HTMLSelectElement>(".session-thinking-select")
      expect(model.value).toBe(snapshotEnd < 200 ? "provider/secondary" : "provider/Initial")
      expect(thinking.value).toBe(snapshotEnd < 200 ? "medium" : "persistent")
      expect(element<HTMLSelectElement>(".session-thinking-select").disabled).toBe(false)
      expect(api.startTerminal).toHaveBeenCalledTimes(1)

      const replacement = {
        ...started,
        terminalId: "restarted-after-first-binding",
        processId: 102,
      }
      vi.mocked(api.setTerminalPrimaryProviderPin).mockResolvedValueOnce(replacement)
      await act(async () => element(".primary-provider-pin").click())
      expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledTimes(1)
      expect(
        element(`[data-terminal-id="${replacement.terminalId}"]`).getAttribute(
          "data-runtime-model",
        ),
      ).toBe(snapshotEnd < 200 ? "provider/secondary" : "provider/Initial")
    },
  )

  it("classifies saved answers and visits in order even with held runtime frames", async () => {
    await mountAndResume()
    vi.mocked(api.startTerminal).mockResolvedValueOnce({
      ...started,
      terminalId: "terminal-2",
      processId: 102,
    })
    await act(async () => element(".new-tab-button").click())
    const [first, second] = container.querySelectorAll<HTMLButtonElement>(
      ".terminal-tab > button:first-child",
    )
    await act(async () => first.click())
    const scheduler = runtimeScheduler()
    const send = runtimeInput()
    const path = bootstrap.sessions[0].filePath

    await act(async () => {
      send({ savedAnswerPath: path })
      second.click()
    })
    expect(scheduler.active.size).toBeGreaterThan(0)
    expect(container.querySelector(".terminal-tab-new-answer")).toBeNull()
    await act(async () => scheduler.flush())
    expect(container.querySelector(".terminal-tab-new-answer")).toBeNull()

    await act(async () => {
      send({ savedAnswerPath: path })
      first.click()
      second.click()
      scheduler.flush()
    })
    expect(container.querySelector(".terminal-tab-new-answer")).toBeNull()

    await act(async () => send({ savedAnswerPath: path }))
    expect(container.querySelectorAll(".terminal-tab-new-answer")).toHaveLength(1)
    const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "pty-session")!
    const receive = subscription[1] as EventCallback<PtySessionEvent>
    await act(async () => {
      receive({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: "terminal-1",
          session: {
            ...bootstrap.sessions[0],
            id: "new-handoff",
            filePath: "C:/fixture/sessions/new-handoff.jsonl",
          },
        },
      })
      send({ savedAnswerPath: path })
      scheduler.flush()
    })
    expect(container.querySelector(".terminal-tab-new-answer")).toBeNull()
  })

  it.each([63, 64, 65, 129])(
    "runtime FIFO commits threshold batches with %s held-frame events",
    async (count) => {
      await mountAndResume()
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      await act(async () => {
        for (let i = 0; i < count; i++) send()
      })
      const pane = element('[data-terminal-id="terminal-1"]')
      expect(pane.getAttribute("data-response-version")).toBe(String(Math.floor(count / 64) * 64))
      expect(scheduler.cancel).toHaveBeenCalledTimes(Math.floor(count / 64))
      expect(scheduler.active.size).toBe(count % 64 ? 1 : 0)
      await act(async () => scheduler.flush())
      expect(pane.getAttribute("data-response-version")).toBe(String(count))
    },
  )

  it("runtime FIFO ignores stale cancelled frames without stealing the next frame", async () => {
    await mountAndResume()
    const scheduler = runtimeScheduler()
    const send = runtimeInput()
    await act(async () => {
      for (let i = 0; i < 64; i++) send()
    })
    const stale = scheduler.callbacks.get(8001)!
    expect(stale).toBeDefined()
    await act(async () => send({ activity: "thinking" }))
    await act(async () => stale(0))
    expect(element('[data-terminal-id="terminal-1"]').getAttribute("data-runtime-activity")).toBe(
      "idle",
    )
    await act(async () => send())
    expect([...scheduler.active]).toEqual([8002])
    await act(async () => scheduler.flush())
    expect(element('[data-terminal-id="terminal-1"]').getAttribute("data-response-version")).toBe(
      "65",
    )
    await act(async () => stale(1))
    expect(element('[data-terminal-id="terminal-1"]').getAttribute("data-response-version")).toBe(
      "65",
    )
  })

  it.each(["close", "unmount"] as const)(
    "runtime FIFO discards a pending error after %s",
    async (end) => {
      await mountAndResume()
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      await act(async () => {
        for (let i = 0; i < 64; i++) send()
      })
      await act(async () =>
        send({ kind: "modelError", activity: "error", errorMessage: "Obsolete synthetic error" }),
      )
      const pending = scheduler.callbacks.get(8002)!
      if (end === "close") await act(async () => element(".tab-close").click())
      else await act(async () => root.render(null))
      await act(async () => pending(0))
      expect(container.querySelector(".terminal-tab")).toBeNull()
      expect(container.querySelector(".incident-center-badge")).toBeNull()
      // Error toast is emitted on IPC receipt, outside the batched tab/incident path.
      // Closing must suppress stale tab/incidents, not retroactively erase that toast.
      if (end === "unmount") expect(scheduler.cancel).toHaveBeenCalledWith(8002)
    },
  )

  it("runtime FIFO matches ordinary per-frame tabs and incident history across mixed terminals", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1794930000000)
    async function scenario(hold: boolean) {
      await mountAndResume()
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        terminalId: "terminal-2",
        processId: 102,
      })
      await act(async () => element(".new-tab-button").click())
      const scheduler = runtimeScheduler()
      const send = runtimeInput()
      const events: Partial<PtyRuntimeEvent>[] = []
      for (let i = 0; i < 34; i++) {
        const terminalId = i % 2 ? "terminal-2" : "terminal-1"
        events.push(
          { terminalId, activity: "thinking" },
          {
            terminalId,
            kind: "modelError",
            activity: "error",
            errorMessage: "Synthetic quota",
            model: "provider/primary",
          },
          {
            terminalId,
            kind: "retryFallbackApplied",
            activity: "thinking",
            model: "provider/backup",
            fallbackFrom: "provider/primary",
            fallbackTo: "provider/backup",
            fallbackRole: "default",
          },
          { terminalId, activity: "idle" },
        )
      }
      if (hold)
        await act(async () => {
          for (const event of events) send(event)
        })
      else
        for (const event of events)
          await act(async () => {
            send(event)
            scheduler.flush()
          })
      await act(async () => scheduler.flush())
      const tabs = ["terminal-1", "terminal-2"].map((id) => {
        const pane = element(`[data-terminal-id="${id}"]`)
        return [
          pane.getAttribute("data-response-version"),
          pane.getAttribute("data-runtime-model"),
          pane.getAttribute("data-runtime-activity"),
        ]
      })
      expect(tabs).toEqual([
        ["34", "provider/backup", "idle"],
        ["34", "provider/backup", "idle"],
      ])
      await act(async () => element(".incident-center-trigger").click())
      await act(async () => element(".incident-filter button:nth-child(2)").click())
      const incidents = [...document.querySelectorAll(".incident-row")].map((row) => ({
        classes: row.className,
        text: row.textContent,
      }))
      expect(incidents.length).toBeGreaterThan(0)
      expect(incidents.some((row) => row.classes.includes("is-modelError"))).toBe(true)
      expect(incidents.some((row) => row.classes.includes("is-fallback"))).toBe(true)
      await act(async () => root.render(null))
      vi.mocked(listen).mockClear()
      vi.mocked(api.startTerminal).mockClear()
      vi.mocked(api.startTerminal).mockResolvedValue(started)
      return { tabs, incidents }
    }
    const ordinary = await scenario(false)
    const held = await scenario(true)
    expect(held).toEqual(ordinary)
  })

  it.each(["en", "ru"] as const)(
    "names the selected Home resume target after choosing an older session (%s)",
    async (language) => {
      const latest = { ...bootstrap.sessions[0], updatedAt: 2 }
      const older = {
        ...latest,
        id: "session-older",
        title: "Older synthetic session",
        filePath: "C:/fixture/sessions/older.jsonl",
        updatedAt: 1,
      }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        sessions: [latest, older],
      })
      await act(async () => root.render(<App />))
      expect(element(".workspace-resume").textContent).toBe(
        language === "en" ? "Resume last" : "Продолжить последнюю",
      )
      const olderRow = [...container.querySelectorAll<HTMLElement>(".session-select")].find((row) =>
        row.textContent?.includes(older.title),
      )
      expect(olderRow).toBeDefined()
      await act(async () => olderRow!.click())
      expect(api.startTerminal).not.toHaveBeenCalled()
      const resume = element(".workspace-resume")
      const label = resume.textContent
      await act(async () => resume.click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        older.cwd,
        older.filePath,
        120,
        36,
        null,
        false,
      )
      expect(label).toBe(language === "en" ? "Resume selected" : "Продолжить выбранную")
    },
  )

  describe("session next steps: draft lifetime", () => {
    it.each(["refresh", "branch", "suspend", "project-hide-show", "project-switch"] as const)(
      "retains unsaved draft only for the same verified history after %s",
      async (kind) => {
        const fixture = workspacePayload("Alpha", "Beta")
        const [alpha, beta] = fixture.sessions
        const base = {
          ...fixture,
          settings: {
            ...fixture.settings,
            language: "en" as const,
            lastWorkspace: fixture.workspaces[0].path,
          },
        }
        let current = base
        vi.mocked(api.bootstrap).mockImplementation(async () => current)
        vi.mocked(api.addWorkspace).mockImplementation(async () => current)
        const snapshot: SessionTranscript = {
          session: alpha,
          entries: [
            {
              id: "m",
              role: "user",
              timestamp: alpha.createdAt,
              text: "Original user prompt",
              dialogueText: "Original user prompt",
              category: "dialogue",
            },
          ],
          updatedAt: 1,
          truncated: false,
          malformedRecords: 0,
          incompleteLastRecord: false,
          sourceIdentityVerified: true,
        }
        let reads = 0
        const next = deferred<SessionTranscript>()
        invokeMock.mockImplementation((command) => {
          if (command === "read_session_transcript") {
            reads++
            return reads === 2 && kind === "refresh" ? next.promise : Promise.resolve(snapshot)
          }
          if (command === "read_scoped_session_transcript") return Promise.resolve(snapshot)
          return undefined
        })
        expect(
          mutateNextSteps(null, { kind: "save", identity: alpha, text: "original saved" }),
        ).toBe("saved")
        const raw = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
        await act(async () => root.render(<App />))
        await act(async () => element(".workspace-continuation button[aria-label]").click())
        await act(async () => element(".next-step-trigger").click())
        const field = element<HTMLTextAreaElement>(".next-step-form textarea")
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
            field,
            "new unsaved review draft",
          )
          field.dispatchEvent(new Event("input", { bubbles: true }))
        })
        const receive = vi
          .mocked(listen)
          .mock.calls.filter(([event]) => event === "single-instance")
          .at(-1)![1] as EventCallback<SingleInstanceEvent>
        if (kind === "refresh") {
          await act(async () =>
            element(`.transcript-header button[title="${t("en", "transcriptRefresh")}"]`).click(),
          )
          expect(container.querySelector(".next-step-form")).toBeNull()
          await act(async () => next.resolve(snapshot))
        } else if (kind === "branch") {
          const branch = [
            ...container.querySelectorAll<HTMLButtonElement>(".transcript-filter button"),
          ].find((b) => b.textContent === t("en", "transcriptSavedBranch"))!
          expect(branch).toBeDefined()
          await act(async () => branch.click())
          expect(container.querySelector(".next-step-form")).toBeNull()
          const all = [
            ...container.querySelectorAll<HTMLButtonElement>(".transcript-filter button"),
          ].find((b) => b.textContent === t("en", "transcriptWithService"))!
          expect(all).toBeDefined()
          await act(async () => all.click())
        } else if (kind === "suspend") {
          await act(async () => element('[aria-label="Use text as project draft"]').click())
          expect(container.querySelector(".transcript-panel")?.closest("[inert]")).not.toBeNull()
          expect(container.querySelector(".next-step-form")).toBeNull()
          await act(async () => element('.project-prompt-draft [aria-label="Close"]').click())
          const discard = [
            ...container.querySelectorAll<HTMLButtonElement>(".project-prompt-draft button"),
          ].find((b) => b.textContent === "Close without saving")!
          expect(discard).toBeDefined()
          await act(async () => discard.click())
        } else if (kind === "project-hide-show") {
          current = { ...base, settings: { ...base.settings, hiddenWorkspaces: [alpha.cwd] } }
          await act(async () =>
            receive({
              event: "single-instance",
              id: 8801,
              payload: { workspace: null, error: null },
            }),
          )
          expect(container.querySelector(".next-step-form")).toBeNull()
          expect(container.querySelector(".next-step-preview")).toBeNull()
          current = base
          await act(async () =>
            receive({
              event: "single-instance",
              id: 8802,
              payload: { workspace: null, error: null },
            }),
          )
        } else {
          await act(async () =>
            receive({
              event: "single-instance",
              id: 8803,
              payload: { workspace: beta.cwd, error: null },
            }),
          )
          expect(element(".project-item.is-active").textContent).toContain("Beta")
        }
        expect(element(".transcript-header small").textContent).toBe(alpha.filePath)
        expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
        const remained = container.querySelector<HTMLTextAreaElement>(".next-step-form textarea")
        if (!remained) {
          expect(element(".next-step-preview").textContent).toBe("original saved")
          await act(async () => element(".next-step-trigger").click())
        }
        const after = element<HTMLTextAreaElement>(".next-step-form textarea").value
        expect({ open: !!remained, text: after }).toEqual({
          open: true,
          text: "new unsaved review draft",
        })
      },
    )
  })

  describe("session next steps", () => {
    it.each(["ru", "en", "zh"] as const)(
      "keeps the saved note preview in the reader modal's native Tab chain after cancelling (%s)",
      async (language) => {
        const history = bootstrap.sessions[0]
        const note = "界".repeat(240)
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          settings: { ...bootstrap.settings, language },
        })
        invokeMock.mockImplementation((cmd) =>
          cmd === "read_session_transcript"
            ? Promise.resolve({
                session: history,
                entries: [
                  {
                    id: "msg",
                    timestamp: history.createdAt,
                    role: "user",
                    category: "dialogue",
                    text: "Synthetic history",
                    dialogueText: "Synthetic history",
                  },
                ],
                sourceIdentityVerified: true,
                updatedAt: 1,
                truncated: false,
                malformedRecords: 0,
                incompleteLastRecord: false,
              } satisfies SessionTranscript)
            : undefined,
        )
        expect(mutateNextSteps(null, { kind: "save", identity: history, text: note })).toBe("saved")
        const raw = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
        await act(async () => root.render(<App />))
        await act(async () => element(".workspace-continuation button[aria-label]").click())
        const trigger = element(".next-step-trigger")
        await act(async () => {
          trigger.focus()
          trigger.click()
        })
        const field = element<HTMLTextAreaElement>(".next-step-form textarea")
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
            field,
            "Unsaved draft",
          )
          field.dispatchEvent(new Event("input", { bubbles: true }))
        })
        await act(async () => element(".next-step-form .secondary").click())
        expect(document.activeElement).toBe(trigger)
        const panel = element<HTMLElement>(".transcript-panel")
        const preview = element<HTMLElement>(".next-step-preview")
        const summary = element<HTMLElement>(".transcript-panel .session-details > summary")
        const reader = element<HTMLElement>(".transcript-scroll")
        const tab = async (target: HTMLElement, shiftKey = false) => {
          const event = new KeyboardEvent("keydown", {
            key: "Tab",
            shiftKey,
            bubbles: true,
            cancelable: true,
          })
          await act(async () => target.dispatchEvent(event))
          expect(event.defaultPrevented).toBe(false)
        }
        // Chromium can implicitly focus a plain overflow:auto scroller. JSDOM
        // does not do native Tab traversal, so simulate just the active node
        // and assert the REAL modal handler does not send it to a boundary.
        const implicitFocus = vi.spyOn(document, "activeElement", "get").mockReturnValue(preview)
        try {
          await tab(preview)
          await tab(preview, true)
        } finally {
          implicitFocus.mockRestore()
        }
        expect(preview.tabIndex).toBe(0)
        expect(preview.getAttribute("role")).toBe("group")
        expect(preview.getAttribute("aria-label")).toBe(t(language, "nextStepLabel"))
        expect(preview.textContent).toBe(note)
        const order = Array.from(
          panel.querySelectorAll<HTMLElement>(
            "button, input, select, textarea, a[href], summary, [tabindex], [contenteditable='true']",
          ),
        )
        const triggerIndex = order.indexOf(trigger)
        expect(triggerIndex).toBeGreaterThan(0)
        expect(order[triggerIndex + 1]).toBe(preview)
        expect(order.indexOf(summary)).toBeGreaterThan(triggerIndex + 1)
        expect(order.indexOf(reader)).toBeGreaterThan(order.indexOf(summary))
        // Each interior control leaves both directions to the browser. Actual
        // physical Tab/Shift+Tab + scroll are part of native acceptance.
        for (const control of [trigger, preview, summary, reader]) {
          control.focus()
          expect(document.activeElement).toBe(control)
          if (control !== reader) await tab(control)
          await tab(control, true)
          expect(document.activeElement).toBe(control)
        }
        expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
        expect(
          invokeMock.mock.calls.filter(([cmd]) => cmd === "read_session_transcript"),
        ).toHaveLength(1)
        expect(api.startTerminal).not.toHaveBeenCalled()
      },
    )

    it("retires an unsaved draft only when its active reader closes or changes identity", async () => {
      const original = bootstrap.sessions[0]
      let returned = original
      invokeMock.mockImplementation((cmd) =>
        cmd === "read_session_transcript"
          ? Promise.resolve({
              session: returned,
              entries: [],
              sourceIdentityVerified: true,
              updatedAt: 1,
              truncated: false,
              malformedRecords: 0,
              incompleteLastRecord: false,
            })
          : undefined,
      )
      expect(mutateNextSteps(null, { kind: "save", identity: original, text: "saved" })).toBe(
        "saved",
      )
      const raw = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
      await act(async () => root.render(<App />))
      const open = () =>
        act(async () => element(".workspace-continuation button[aria-label]").click())
      const edit = async (text: string) => {
        await act(async () => element(".next-step-trigger").click())
        const field = element<HTMLTextAreaElement>(".next-step-form textarea")
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
            field,
            text,
          )
          field.dispatchEvent(new Event("input", { bubbles: true }))
        })
        return field
      }
      await open()
      const invalid = await edit("invalid \u202e character")
      expect(invalid.getAttribute("aria-invalid")).toBe("true")
      expect(element<HTMLButtonElement>(".next-step-form .primary").disabled).toBe(true)
      const error = document.getElementById(invalid.id.replace(/-text$/, "-error"))
      expect(error?.textContent).toBe(t("ru", "nextStepInvalid"))
      await act(async () =>
        element(`.transcript-header button[title="${t("ru", "close")}"]`).click(),
      )
      await open()
      expect(container.querySelector(".next-step-form")).toBeNull()
      expect(element(".next-step-preview").textContent).toBe("saved")
      await edit("retire on identity change")
      returned = { ...original, id: "replacement" }
      await act(async () =>
        element(`.transcript-header button[title="${t("ru", "transcriptRefresh")}"]`).click(),
      )
      expect(container.querySelector(".next-step-form")).toBeNull()
      expect(container.querySelector(".next-step-preview")).toBeNull()
      expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
    })

    it.each(["editor", "done"] as const)(
      "refuses an observed foreign storage ABA during %s without losing the draft or original note",
      async (mode) => {
        const history = bootstrap.sessions[0]
        expect(mutateNextSteps(null, { kind: "save", identity: history, text: "original" })).toBe(
          "saved",
        )
        const rawA = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
        invokeMock.mockImplementation((cmd) =>
          cmd === "read_session_transcript"
            ? Promise.resolve({
                session: history,
                entries: [],
                sourceIdentityVerified: true,
                updatedAt: 1,
                truncated: false,
                malformedRecords: 0,
                incompleteLastRecord: false,
              })
            : undefined,
        )
        await act(async () => root.render(<App />))
        if (mode === "editor") {
          await act(async () => element(".workspace-continuation button[aria-label]").click())
          await act(async () => element(".next-step-trigger").click())
          const field = element<HTMLTextAreaElement>(".next-step-form textarea")
          await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
              field,
              "stale draft",
            )
            field.dispatchEvent(new Event("input", { bubbles: true }))
          })
        } else {
          await act(async () => element(".session-next-steps summary").click())
          await act(async () => element(".next-step-actions button[aria-expanded]").click())
        }
        await act(async () => {
          expect(mutateNextSteps(rawA, { kind: "save", identity: history, text: "foreign" })).toBe(
            "saved",
          )
          const rawB = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
          window.dispatchEvent(
            new StorageEvent("storage", {
              key: SESSION_NEXT_STEPS_KEY,
              oldValue: rawA,
              newValue: rawB,
            }),
          )
          localStorage.setItem(SESSION_NEXT_STEPS_KEY, rawA!)
          window.dispatchEvent(
            new StorageEvent("storage", {
              key: SESSION_NEXT_STEPS_KEY,
              oldValue: rawB,
              newValue: rawA,
            }),
          )
        })
        const writes = vi.spyOn(Storage.prototype, "setItem")
        await act(async () =>
          element(
            mode === "editor" ? ".next-step-form .primary" : ".next-step-confirm button",
          ).click(),
        )
        expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(rawA)
        expect(writes.mock.calls.filter(([key]) => key === SESSION_NEXT_STEPS_KEY)).toHaveLength(0)
        if (mode === "editor") {
          expect(element<HTMLTextAreaElement>(".next-step-form textarea").value).toBe("stale draft")
          expect(element(".next-step-feedback").textContent).toBe(t("ru", "nextStepsChanged"))
        } else {
          expect(element(".next-step-row").textContent).toContain("original")
          expect(element(".session-next-steps [role=status]").textContent).toBe(
            t("ru", "nextStepsChanged"),
          )
        }
      },
    )

    it.each(["denied", "invalid"] as const)(
      "withdraws stale visible title/text/path/read after %s mutation and offers actual reload",
      async (mode) => {
        const history = bootstrap.sessions[0]
        expect(
          mutateNextSteps(null, { kind: "save", identity: history, text: "Private note canary" }),
        ).toBe("saved")
        const original = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
        await act(async () => root.render(<App />))
        await act(async () => element(".session-next-steps summary").click())
        await act(async () => element(".next-step-actions button[aria-expanded]").click())
        const get = Storage.prototype.getItem
        const denial =
          mode === "denied"
            ? vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
                this: Storage,
                key: string,
              ) {
                if (key === SESSION_NEXT_STEPS_KEY) throw new Error("denied")
                return get.call(this, key)
              })
            : null
        if (mode === "invalid") localStorage.setItem(SESSION_NEXT_STEPS_KEY, "invalid record")
        await act(async () => element(".next-step-confirm button").click())
        expect(container.querySelector(".next-step-row")).toBeNull()
        expect(element(".session-next-steps").textContent).not.toContain("Private note canary")
        expect(element(".session-next-steps").textContent).not.toContain(history.filePath)
        const refresh = [
          ...container.querySelectorAll<HTMLButtonElement>(".session-next-steps button"),
        ].find((button) => button.textContent === t("ru", "refresh"))!
        expect(refresh).toBeDefined()
        denial?.mockRestore()
        expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(
          mode === "denied" ? original : "invalid record",
        )
        if (mode === "invalid") localStorage.setItem(SESSION_NEXT_STEPS_KEY, original!)
        await act(async () => refresh.click())
        expect(element(".next-step-row").textContent).toContain("Private note canary")
        expect(element<HTMLButtonElement>(".next-step-actions > button").disabled).toBe(false)
      },
    )

    it("keeps editor draft and actual readback after an uncertain completed write; never repeats it against the old revision", async () => {
      const history = bootstrap.sessions[0]
      expect(mutateNextSteps(null, { kind: "save", identity: history, text: "original" })).toBe(
        "saved",
      )
      invokeMock.mockImplementation((cmd) =>
        cmd === "read_session_transcript"
          ? Promise.resolve({
              session: history,
              entries: [],
              sourceIdentityVerified: true,
              updatedAt: 1,
              truncated: false,
              malformedRecords: 0,
              incompleteLastRecord: false,
            })
          : undefined,
      )
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-continuation button[aria-label]").click())
      await act(async () => element(".next-step-trigger").click())
      const field = element<HTMLTextAreaElement>(".next-step-form textarea")
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          field,
          "uncertain draft",
        )
        field.dispatchEvent(new Event("input", { bubbles: true }))
      })
      let reads = 0
      const get = Storage.prototype.getItem
      const readback = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (key === SESSION_NEXT_STEPS_KEY && ++reads === 2) throw new Error("uncertain readback")
        return get.call(this, key)
      })
      const writes = vi.spyOn(Storage.prototype, "setItem")
      await act(async () => element(".next-step-form .primary").click())
      readback.mockRestore()
      expect(field.value).toBe("uncertain draft")
      expect(element(".next-step-feedback").textContent).toBe(t("ru", "nextStepsUnavailable"))
      expect(readNextSteps().notes[0].text).toBe("uncertain draft")
      await act(async () => element(".next-step-form .primary").click())
      expect(field.value).toBe("uncertain draft")
      expect(element(".next-step-feedback").textContent).toBe(t("ru", "nextStepsChanged"))
      expect(writes.mock.calls.filter(([key]) => key === SESSION_NEXT_STEPS_KEY)).toHaveLength(1)
    })

    it("does not offer an editor from a loaded header-only history even with stale catalog messages", async () => {
      invokeMock.mockImplementation((cmd) =>
        cmd === "read_session_transcript"
          ? Promise.resolve({
              session: { ...bootstrap.sessions[0], hasMessages: false },
              entries: [],
              sourceIdentityVerified: true,
              updatedAt: 1,
              truncated: false,
              malformedRecords: 0,
              incompleteLastRecord: false,
            })
          : undefined,
      )
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-continuation button[aria-label]").click())
      expect(container.querySelector(".next-step-trigger")).toBeNull()
      expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBeNull()
    })

    it.each(["ru", "en", "zh"] as const)(
      "opens pinned reference sessions across projects only on explicit Read, with exact pin navigation (%s)",
      async (language) => {
        const fixture = workspacePayload("Alpha", "Beta")
        fixture.sessions.forEach((session) => {
          session.id = "same-id"
          session.title = "Same title"
        })
        const [alpha, beta] = fixture.sessions
        const pinA = makeReferenceMark(alpha, "a")!,
          pinB = makeReferenceMark(beta, "b")!,
          pinA2 = makeReferenceMark(alpha, "b")!
        const raw = JSON.stringify([pinA, pinB, pinA2])
        localStorage.setItem(referenceMarksKey, raw)
        const legacyKey = "omp-desktop:transcript-bookmarks-v1"
        const legacy = JSON.stringify([pinA])
        localStorage.setItem(legacyKey, legacy)
        const writes = vi.spyOn(Storage.prototype, "setItem")
        const complete = {
          ...fixture,
          settings: { ...fixture.settings, language, lastWorkspace: alpha.cwd },
        }
        let current = complete
        let substitute = false
        vi.mocked(api.bootstrap).mockImplementation(async () => current)
        invokeMock.mockImplementation((command, args) => {
          if (command !== "read_session_transcript") return undefined
          const session = fixture.sessions.find((candidate) => candidate.filePath === args.path)
          if (!session) throw new Error("unexpected history")
          return Promise.resolve({
            session: substitute ? alpha : session,
            entries: ["a", "b"].map((id) => ({
              id,
              role: "assistant",
              text: `Private ${session.cwd} ${id}`,
              dialogueText: `Private ${session.cwd} ${id}`,
              category: "dialogue",
              timestamp: session.createdAt,
              bookmarkable: true,
            })),
            sourceIdentityVerified: true,
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          } satisfies SessionTranscript)
        })
        await act(async () => root.render(<App />))
        const shelf = () => element<HTMLElement>(".reference-session-shelf")
        const disclosure = () => element<HTMLButtonElement>(".reference-session-shelf > button")
        const rows = () => [
          ...shelf().querySelectorAll<HTMLLIElement>(".reference-session-list li"),
        ]
        const read = (index: number) => rows()[index].querySelector("button")!
        const reads = () =>
          invokeMock.mock.calls.filter(([name]) => name === "read_session_transcript")
        const close = async () =>
          act(async () =>
            element(`.transcript-header button[title="${t(language, "close")}"]`).click(),
          )
        expect(rows()).toHaveLength(0)
        expect(reads()).toHaveLength(0)
        await act(async () => disclosure().click())
        expect(rows()).toHaveLength(2)
        expect(rows()[0].textContent).toContain(alpha.filePath)
        expect(rows()[0].textContent).toContain(
          t(language, "referenceSessionsCount").replace("{count}", "2"),
        )
        expect(rows()[1].textContent).toContain(beta.filePath)
        expect(shelf().textContent).not.toContain("Private")
        expect(reads()).toHaveLength(0)
        await act(async () => read(1).click())
        expect(reads()).toEqual([
          [
            "read_session_transcript",
            {
              path: beta.filePath,
              expectedIdentity: { id: beta.id, cwd: beta.cwd, createdAt: beta.createdAt },
            },
            undefined,
          ],
        ])
        expect(element(".transcript-header small").textContent).toBe(beta.filePath)
        expect(element(".project-item.is-active").textContent).toContain("Alpha")
        expect(container.querySelector(".transcript-reread-button")).toBeNull()
        const select = element<HTMLSelectElement>(".transcript-reference-bar select")
        expect(select.options.length).toBe(2)
        expect(select.options[1].value).toBe(referenceMarkKey(pinB))
        expect(select.options[1].textContent).toContain(`Private ${beta.cwd} b`)
        const jump = () => element<HTMLButtonElement>(".transcript-reference-bar button")
        expect(jump().disabled).toBe(true)
        await act(async () => {
          select.value = referenceMarkKey(pinB)
          select.dispatchEvent(new Event("change", { bubbles: true }))
        })
        expect(jump().disabled).toBe(false)
        await act(async () => jump().click())
        expect(document.activeElement?.textContent).toContain(`Private ${beta.cwd} b`)
        expect(document.activeElement?.getAttribute("data-virtual-index")).toBe("1")
        expect(reads()).toHaveLength(1)
        await close()
        expect(document.activeElement).toBe(read(1))
        substitute = true
        await act(async () => read(1).click())
        expect(element(".transcript-panel").textContent).toContain(
          t(language, "referenceSessionsReadFailed"),
        )
        expect(element(".transcript-panel").textContent).not.toContain(`Private ${beta.cwd}`)
        // The existing chooser may display the pin's expected identity, but a
        // failed read cannot preview another history or enable a jump.
        const failedSelect = element<HTMLSelectElement>(".transcript-reference-bar select")
        await act(async () => {
          failedSelect.value = referenceMarkKey(pinB)
          failedSelect.dispatchEvent(new Event("change", { bubbles: true }))
        })
        expect(jump().disabled).toBe(true)
        await close()
        substitute = false
        const refresh = async () =>
          act(async () => {
            const receive = vi
              .mocked(listen)
              .mock.calls.filter(([event]) => event === "single-instance")
              .at(-1)![1] as EventCallback<SingleInstanceEvent>
            await receive({
              event: "single-instance",
              id: 8001,
              payload: { workspace: null, error: null },
            })
          })
        for (const hidden of [
          { ...complete, settings: { ...complete.settings, hiddenWorkspaces: [beta.cwd] } },
          { ...complete, workspaces: [complete.workspaces[0]] },
          { ...complete, sessions: [alpha] },
          { ...complete, sessions: [alpha, beta, { ...beta, id: "replacement" }] },
        ]) {
          current = hidden
          await refresh()
          expect(rows()).toHaveLength(1)
          expect(shelf().outerHTML).not.toContain(beta.filePath)
          expect(shelf().outerHTML).not.toContain(beta.cwd)
          expect(shelf().textContent).toContain(
            t(language, "referenceSessionsMissing").replace("{count}", "1"),
          )
          expect(reads()).toHaveLength(2)
        }
        current = complete
        await refresh()
        expect(rows()).toHaveLength(2)
        await act(async () => root.unmount())
        root = createRoot(container)
        await act(async () => root.render(<App />))
        expect(rows()).toHaveLength(0)
        await act(async () => disclosure().click())
        expect(rows()).toHaveLength(2)
        expect(reads()).toHaveLength(2)
        expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
        expect(localStorage.getItem(legacyKey)).toBe(legacy)
        expect(
          writes.mock.calls.filter(([key]) =>
            [referenceMarksKey, legacyKey, SESSION_NEXT_STEPS_KEY].includes(key),
          ),
        ).toHaveLength(0)
        expect(api.startTerminal).not.toHaveBeenCalled()
        expect(api.deleteSession).not.toHaveBeenCalled()
        expect(
          invokeMock.mock.calls.some(([cmd]) =>
            /terminal|clipboard|delete_session|rename_session/i.test(cmd),
          ),
        ).toBe(false)
      },
    )

    it.each(["hidden", "duplicateFolder"] as const)(
      "closes a restricted reference reader when the target loses catalog scope during a pending read (%s)",
      async (mode) => {
        const fixture = workspacePayload("Alpha", "Beta")
        const [alpha, beta] = fixture.sessions
        const complete = {
          ...fixture,
          settings: { ...fixture.settings, language: "en" as const, lastWorkspace: alpha.cwd },
        }
        const mark = makeReferenceMark(beta, "b")!
        const raw = JSON.stringify([mark])
        localStorage.setItem(referenceMarksKey, raw)
        let current = complete
        vi.mocked(api.bootstrap).mockImplementation(async () => current)
        const pending = deferred<SessionTranscript>()
        invokeMock.mockImplementation((command) =>
          command === "read_session_transcript" ? pending.promise : undefined,
        )
        await act(async () => root.render(<App />))
        const disclosure = element(".reference-session-shelf > button")
        const scrollDisclosure = vi.fn()
        disclosure.scrollIntoView = scrollDisclosure
        await act(async () => disclosure.click())
        await act(async () => element(".reference-session-list li button").click())
        expect(scrollDisclosure).not.toHaveBeenCalled()
        expect(container.querySelector(".transcript-panel")).not.toBeNull()
        expect(
          invokeMock.mock.calls.filter(([name]) => name === "read_session_transcript"),
        ).toHaveLength(1)
        current =
          mode === "hidden"
            ? { ...complete, settings: { ...complete.settings, hiddenWorkspaces: [beta.cwd] } }
            : {
                ...complete,
                workspaces: [
                  ...complete.workspaces,
                  { ...complete.workspaces[1], key: "duplicate", name: "duplicate" },
                ],
              }
        const receive = vi
          .mocked(listen)
          .mock.calls.filter(([event]) => event === "single-instance")
          .at(-1)![1] as EventCallback<SingleInstanceEvent>
        await act(async () =>
          receive({
            event: "single-instance",
            id: 8002,
            payload: { workspace: null, error: null },
          }),
        )
        expect(container.querySelector(".transcript-panel")).toBeNull()
        await act(async () =>
          pending.resolve({
            session: beta,
            entries: [
              {
                id: "b",
                role: "assistant",
                text: "Private late reply",
                dialogueText: "Private late reply",
                category: "dialogue",
                timestamp: beta.createdAt,
                bookmarkable: true,
              },
            ],
            sourceIdentityVerified: true,
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          }),
        )
        expect(container.querySelector(".transcript-panel")).toBeNull()
        expect(container.textContent).not.toContain("Private late reply")
        expect(document.activeElement).toBe(element(".reference-session-shelf > button"))
        expect(scrollDisclosure).toHaveBeenCalledExactlyOnceWith({ block: "nearest" })
        expect(element(".reference-session-shelf").outerHTML).not.toContain(beta.filePath)
        expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
        expect(api.startTerminal).not.toHaveBeenCalled()
      },
    )

    it.each(["removed", "hidden", "offline", "invalid", "denied"] as const)(
      "keeps empty Home pinned references available for neutral status and Refresh (%s)",
      async (mode) => {
        const fixture = workspacePayload("Private Alpha", "Private Beta")
        fixture.sessions.forEach((session, index) => {
          session.id = `private-${index}`
        })
        const marks = fixture.sessions.map((session) => makeReferenceMark(session, "ref")!)
        const raw = JSON.stringify(marks)
        const seed = mode === "invalid" ? "broken pin storage" : raw
        localStorage.setItem(referenceMarksKey, seed)
        const hidden = mode === "hidden"
        const workspaces =
          mode === "offline"
            ? fixture.workspaces.map((item) => ({
                ...item,
                favorite: true,
                favoriteUnavailable: true,
                pinned: false,
              }))
            : []
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...fixture,
          workspaces,
          sessions: mode === "removed" ? [] : fixture.sessions,
          settings: {
            ...fixture.settings,
            language: "en",
            lastWorkspace: null,
            hiddenWorkspaces: hidden ? fixture.workspaces.map((item) => item.path) : [],
          },
        })
        const real = Storage.prototype.getItem
        let denied = mode === "denied"
        const reads = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
          this: Storage,
          key: string,
        ) {
          if (denied && key === referenceMarksKey) throw Error("denied")
          return real.call(this, key)
        })
        const writes = vi.spyOn(Storage.prototype, "setItem")
        await act(async () => root.render(<App />))
        expect(container.querySelector(".empty-workspace")).not.toBeNull()
        const panel = element<HTMLElement>(
          ".empty-workspace .project-saved-history .reference-session-shelf",
        )
        const disclosure = element<HTMLButtonElement>(".reference-session-shelf > button")
        expect(disclosure.getAttribute("aria-expanded")).toBe("false")
        expect(panel.querySelector(".reference-session-list")).toBeNull()
        await act(async () => disclosure.click())
        if (mode === "invalid" || mode === "denied") {
          expect(panel.textContent).toContain(t("en", "referenceSessionsUnavailable"))
          const refresh = [...panel.querySelectorAll<HTMLButtonElement>("button")].find(
            (button) => button.textContent === t("en", "refresh"),
          )!
          expect(refresh).toBeDefined()
          expect(writes.mock.calls.filter(([key]) => key === referenceMarksKey)).toHaveLength(0)
          // Recovery is an external fixture change, not a browsing write.
          if (mode === "invalid") {
            localStorage.setItem(referenceMarksKey, raw)
            writes.mockClear()
          }
          denied = false
          await act(async () => refresh.click())
          expect(document.activeElement).toBe(disclosure)
        }
        expect(panel.textContent).toContain(
          t("en", "referenceSessionsMissing").replace("{count}", String(marks.length)),
        )
        for (const session of fixture.sessions) {
          expect(panel.outerHTML).not.toContain(session.title)
          expect(panel.outerHTML).not.toContain(session.cwd)
          expect(panel.outerHTML).not.toContain(session.filePath)
        }
        expect(panel.querySelector(".reference-session-list")).toBeNull()
        expect(
          invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript"),
        ).toHaveLength(0)
        expect(api.startTerminal).not.toHaveBeenCalled()
        expect(api.deleteSession).not.toHaveBeenCalled()
        expect(writes.mock.calls.filter(([key]) => key === referenceMarksKey)).toHaveLength(0)
        expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
        reads.mockRestore()
      },
    )

    it("keeps empty Home pinned references after the selected project disappears", async () => {
      const fixture = workspacePayload("Private Alpha")
      fixture.sessions[0].id = "private-alpha"
      const [session] = fixture.sessions
      const full = {
        ...fixture,
        settings: { ...fixture.settings, language: "en" as const, lastWorkspace: session.cwd },
      }
      let current: BootstrapPayload = full
      vi.mocked(api.bootstrap).mockImplementation(async () => current)
      const raw = JSON.stringify([makeReferenceMark(session, "a")])
      localStorage.setItem(referenceMarksKey, raw)
      const writes = vi.spyOn(Storage.prototype, "setItem")
      await act(async () => root.render(<App />))
      const originalPanel = element<HTMLElement>(".reference-session-shelf")
      const originalDisclosure = element(".reference-session-shelf > button")
      await act(async () => originalDisclosure.click())
      expect(element(".reference-session-list li").textContent).toContain(session.filePath)
      current = {
        ...full,
        workspaces: [],
        sessions: [],
        settings: { ...full.settings, lastWorkspace: null, hiddenWorkspaces: [session.cwd] },
      }
      const receive = vi
        .mocked(listen)
        .mock.calls.filter(([event]) => event === "single-instance")
        .at(-1)![1] as EventCallback<SingleInstanceEvent>
      await act(async () =>
        receive({ event: "single-instance", id: 8003, payload: { workspace: null, error: null } }),
      )
      expect(container.querySelector(".empty-workspace")).not.toBeNull()
      const panel = element<HTMLElement>(".empty-workspace .reference-session-shelf")
      const disclosure = panel.querySelector<HTMLButtonElement>("button")!
      expect(panel).toBe(originalPanel)
      expect(disclosure).toBe(originalDisclosure)
      expect(disclosure.getAttribute("aria-expanded")).toBe("true")
      expect(panel.textContent).toContain(
        t("en", "referenceSessionsMissing").replace("{count}", "1"),
      )
      expect(panel.outerHTML).not.toContain(session.filePath)
      expect(panel.outerHTML).not.toContain(session.cwd)
      expect(panel.outerHTML).not.toContain(session.title)
      expect(panel.querySelector(".reference-session-list")).toBeNull()
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript"),
      ).toHaveLength(0)
      expect(writes.mock.calls.filter(([key]) => key === referenceMarksKey)).toHaveLength(0)
      expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
      expect(api.startTerminal).not.toHaveBeenCalled()
    })

    it("keeps global pinned references focus across an external project selection while the reader stays open", async () => {
      const fixture = workspacePayload("Alpha", "Beta")
      const [alpha, beta] = fixture.sessions
      const complete = {
        ...fixture,
        settings: { ...fixture.settings, language: "en" as const, lastWorkspace: alpha.cwd },
      }
      vi.mocked(api.bootstrap).mockResolvedValue(complete)
      vi.mocked(api.addWorkspace).mockResolvedValue(complete)
      const raw = JSON.stringify([makeReferenceMark(alpha, "ref")])
      localStorage.setItem(referenceMarksKey, raw)
      const legacyKey = "omp-desktop:transcript-bookmarks-v1"
      const legacy = JSON.stringify([
        makeReferenceMark(alpha, "ref"),
        makeReferenceMark(beta, "ref"),
      ])
      localStorage.setItem(legacyKey, legacy)
      const writes = vi.spyOn(Storage.prototype, "setItem")
      invokeMock.mockImplementation((command, args) =>
        command === "read_session_transcript"
          ? Promise.resolve({
              session: args.path === beta.filePath ? beta : alpha,
              entries: [
                {
                  id: "ref",
                  role: "assistant",
                  text: "Alpha reference",
                  dialogueText: "Alpha reference",
                  category: "dialogue",
                  timestamp: alpha.createdAt,
                  bookmarkable: true,
                },
              ],
              sourceIdentityVerified: true,
              updatedAt: 1,
              truncated: false,
              malformedRecords: 0,
              incompleteLastRecord: false,
            } satisfies SessionTranscript)
          : undefined,
      )
      await act(async () => root.render(<App />))
      const localBefore = element(".project-bookmarks:not(.reference-session-shelf) > button")
      await act(async () => localBefore.click())
      expect(localBefore.getAttribute("aria-expanded")).toBe("true")
      const shelf = element<HTMLElement>(".reference-session-shelf")
      const disclosure = element(".reference-session-shelf > button")
      await act(async () => disclosure.click())
      const read = element(".reference-session-list li button")
      const scrollRead = vi.fn()
      const scrollDisclosure = vi.fn()
      read.scrollIntoView = scrollRead
      disclosure.scrollIntoView = scrollDisclosure
      const home = element<HTMLElement>(".workspace-home")
      await act(async () => {
        read.focus()
        read.click()
      })
      const receive = vi
        .mocked(listen)
        .mock.calls.filter(([event]) => event === "single-instance")
        .at(-1)![1] as EventCallback<SingleInstanceEvent>
      expect(element(".transcript-header small").textContent).toBe(alpha.filePath)
      home.scrollTop = 500
      await act(async () =>
        receive({
          event: "single-instance",
          id: 8004,
          payload: { workspace: beta.cwd, error: null },
        }),
      )
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      expect(element(".transcript-header small").textContent).toBe(alpha.filePath)
      expect(home.scrollTop).toBe(0)
      expect(scrollRead).not.toHaveBeenCalled()
      expect(scrollDisclosure).not.toHaveBeenCalled()
      await act(async () => element('.transcript-header button[title="Close"]').click())
      expect(document.activeElement).toBe(read)
      expect(scrollRead).toHaveBeenCalledExactlyOnceWith({ block: "nearest" })
      expect(scrollDisclosure).not.toHaveBeenCalled()
      expect(element(".reference-session-shelf")).toBe(shelf)
      expect(element(".reference-session-shelf > button")).toBe(disclosure)
      expect(disclosure.getAttribute("aria-expanded")).toBe("true")
      expect(element(".reference-session-list li button")).toBe(read)
      const localAfter = element(".project-bookmarks:not(.reference-session-shelf) > button")
      expect(localAfter).not.toBe(localBefore)
      expect(localAfter.getAttribute("aria-expanded")).toBe("false")
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript"),
      ).toEqual([
        [
          "read_session_transcript",
          {
            path: alpha.filePath,
            expectedIdentity: { id: alpha.id, cwd: alpha.cwd, createdAt: alpha.createdAt },
          },
          undefined,
        ],
      ])
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(
        writes.mock.calls.filter(([key]) => key === referenceMarksKey || key === legacyKey),
      ).toHaveLength(0)
      expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
      expect(localStorage.getItem(legacyKey)).toBe(legacy)
      // A separate ordinary reader does not own the shelf's restore target.
      const normalRead = element(".workspace-continuation button[aria-label]")
      await act(async () => {
        normalRead.focus()
        normalRead.click()
      })
      expect(element(".transcript-header small").textContent).toBe(beta.filePath)
      await act(async () => element('.transcript-header button[title="Close"]').click())
      expect(document.activeElement).toBe(normalRead)
      expect(scrollRead).toHaveBeenCalledTimes(1)
      expect(scrollDisclosure).not.toHaveBeenCalled()
    })

    it.each(["ru", "en", "zh"] as const)(
      "keeps next steps in two exact histories, reloads, hides unavailable entries and reads only the selected history (%s)",
      async (language) => {
        const fixture = workspacePayload("Alpha", "Beta")
        fixture.sessions.forEach((session) => {
          session.id = "same-id"
          session.title = "Same title"
        })
        const [alpha, beta] = fixture.sessions
        const complete = {
          ...fixture,
          settings: { ...fixture.settings, language, lastWorkspace: fixture.workspaces[0].path },
        }
        let current = complete
        vi.mocked(api.bootstrap).mockImplementation(async () => current)
        invokeMock.mockImplementation((command, args) => {
          if (command !== "read_session_transcript") return undefined
          const session = fixture.sessions.find((candidate) => candidate.filePath === args.path)
          if (!session) throw new Error("unexpected history")
          return Promise.resolve({
            session,
            entries: [
              {
                id: "msg",
                role: "user",
                text: `History ${session.cwd}`,
                dialogueText: `History ${session.cwd}`,
                category: "dialogue",
                timestamp: session.createdAt,
              },
            ],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
            sourceIdentityVerified: true,
          } satisfies SessionTranscript)
        })
        await act(async () => root.render(<App />))
        const close = async () =>
          act(async () =>
            element(`.transcript-header button[title="${t(language, "close")}"]`).click(),
          )
        const edit = async (text: string) => {
          const trigger = element(".next-step-trigger")
          await act(async () => {
            trigger.focus()
            trigger.click()
          })
          const input = element<HTMLTextAreaElement>(".next-step-form textarea")
          await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
              input,
              text,
            )
            input.dispatchEvent(new Event("input", { bubbles: true }))
          })
          return input
        }
        const openHistory = async () =>
          act(async () => element(".workspace-continuation button[aria-label]").click())
        await openHistory()
        expect(element(".next-step-trigger").textContent).toBe(t(language, "nextStepAdd"))
        const firstText = "Alpha: проверить импорт <literal>"
        await edit(firstText)
        await act(async () => element(".next-step-form .primary").click())
        expect(document.activeElement).toBe(element(".next-step-trigger"))
        expect(element(".next-step-preview").textContent).toBe(firstText)
        await close()
        await act(async () => element('.project-item[aria-label^="Beta,"]').click())
        await openHistory()
        const secondText = "Beta: 比较输出"
        await edit(secondText)
        await act(async () => element(".next-step-form .primary").click())
        await close()
        const raw = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
        expect(readNextSteps().notes.map((note) => note.text)).toEqual([firstText, secondText])
        await act(async () => root.unmount())
        root = createRoot(container)
        await act(async () => root.render(<App />))
        const panel = element<HTMLDetailsElement>(".session-next-steps")
        await act(async () => panel.querySelector("summary")!.click())
        expect(panel.querySelectorAll(".next-step-row")).toHaveLength(2)
        expect(panel.textContent).toContain(firstText)
        expect(panel.textContent).toContain(secondText)
        const row = (index: number) =>
          panel.querySelectorAll<HTMLLIElement>(".next-step-row")[index]
        const read = (index: number) =>
          row(index).querySelector<HTMLButtonElement>(".next-step-actions > button")!
        invokeMock.mockClear()
        await act(async () => read(1).click())
        expect(invokeMock).toHaveBeenLastCalledWith(
          "read_session_transcript",
          {
            path: beta.filePath,
            expectedIdentity: { id: beta.id, cwd: beta.cwd, createdAt: beta.createdAt },
          },
          undefined,
        )
        expect(element(".transcript-header small").textContent).toBe(beta.filePath)
        expect(element(".next-step-preview").textContent).toBe(secondText)
        expect(container.querySelector(".transcript-reread-button")).toBeNull()
        await close()
        expect(document.activeElement).toBe(read(1))
        // A same-ID history in another project cannot replace the original row.
        const refresh = async () =>
          act(async () => {
            const receive = vi
              .mocked(listen)
              .mock.calls.filter(([event]) => event === "single-instance")
              .at(-1)![1] as EventCallback<SingleInstanceEvent>
            await receive({
              event: "single-instance",
              id: 1212,
              payload: { workspace: null, error: null },
            })
          })
        current = { ...complete, workspaces: [complete.workspaces[0]], sessions: [alpha, beta] }
        await refresh()
        const hidden = row(1)
        expect(hidden.textContent).not.toContain(secondText)
        expect(hidden.textContent).not.toContain(beta.filePath)
        expect(hidden.textContent).not.toContain(beta.cwd)
        expect(hidden.textContent).toContain(
          t(language, "nextStepUnavailableRow").replace("{number}", "2"),
        )
        expect(read(1).disabled).toBe(true)
        expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
        current = { ...complete, settings: { ...complete.settings, hiddenWorkspaces: [beta.cwd] } }
        await refresh()
        expect(row(1).textContent).not.toContain(secondText)
        expect(read(1).disabled).toBe(true)
        current = { ...complete, sessions: [alpha] }
        await refresh()
        expect(row(1).textContent).not.toContain(secondText)
        expect(read(1).disabled).toBe(true)
        current = complete
        await refresh()
        expect(row(1).textContent).toContain(secondText)
        expect(read(1).disabled).toBe(false)
        const done = row(1).querySelectorAll<HTMLButtonElement>(".next-step-actions > button")[1]
        await act(async () => done.click())
        expect(document.activeElement).toBe(done)
        const confirm = () => row(1).querySelector<HTMLButtonElement>(".next-step-confirm button")!
        const cancel = () =>
          row(1).querySelectorAll<HTMLButtonElement>(".next-step-confirm button")[1]
        await act(async () => cancel().click())
        expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
        await act(async () => done.click())
        await act(async () => confirm().click())
        expect(readNextSteps().notes.map((note) => note.text)).toEqual([firstText])
        expect(document.activeElement).toBe(panel.querySelector("summary"))
        expect(api.startTerminal).not.toHaveBeenCalled()
        expect(api.deleteSession).not.toHaveBeenCalled()
        expect(api.saveSettingsBundle).not.toHaveBeenCalled()
        expect(
          invokeMock.mock.calls.some(([cmd]) =>
            /terminal|clipboard|delete_session|rename_session/i.test(cmd),
          ),
        ).toBe(false)
      },
    )

    it("keeps editor text after a stale save or storage failure and never overwrites an external update", async () => {
      const session = bootstrap.sessions[0]
      invokeMock.mockImplementation((command) =>
        command === "read_session_transcript"
          ? Promise.resolve({
              session,
              entries: [],
              updatedAt: 1,
              truncated: false,
              malformedRecords: 0,
              incompleteLastRecord: false,
              sourceIdentityVerified: true,
            })
          : undefined,
      )
      expect(mutateNextSteps(null, { kind: "save", identity: session, text: "original" })).toBe(
        "saved",
      )
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-continuation button[aria-label]").click())
      await act(async () => element(".next-step-trigger").click())
      const field = element<HTMLTextAreaElement>(".next-step-form textarea")
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          field,
          "my new draft",
        )
        field.dispatchEvent(new Event("input", { bubbles: true }))
      })
      const raw = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
      const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("quota")
      })
      await act(async () => element(".next-step-form .primary").click())
      quota.mockRestore()
      expect(field.value).toBe("my new draft")
      expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(raw)
      expect(element(".next-step-feedback").textContent).toBe(t("ru", "nextStepsUnavailable"))
      expect(mutateNextSteps(raw, { kind: "save", identity: session, text: "external" })).toBe(
        "saved",
      )
      const external = localStorage.getItem(SESSION_NEXT_STEPS_KEY)
      await act(async () =>
        window.dispatchEvent(
          new StorageEvent("storage", { key: SESSION_NEXT_STEPS_KEY, newValue: external }),
        ),
      )
      await act(async () => element(".next-step-form .primary").click())
      expect(field.value).toBe("my new draft")
      expect(element(".next-step-feedback").textContent).toBe(t("ru", "nextStepsChanged"))
      expect(localStorage.getItem(SESSION_NEXT_STEPS_KEY)).toBe(external)
      await act(async () => {
        field.focus()
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
        )
      })
      expect(container.querySelector(".next-step-form")).toBeNull()
      expect(container.querySelector(".transcript-panel")).not.toBeNull()
      expect(document.activeElement).toBe(element(".next-step-trigger"))
      expect(element(".next-step-preview").textContent).toBe("external")
      expect(api.startTerminal).not.toHaveBeenCalled()
    })
  })

  describe("saved work tabs across restart", () => {
    const panel = ".saved-work-tabs"
    const overview = `button[aria-label="${t("ru", "workspaceOverview")}"]`
    const actions = `${panel} .saved-work-tabs-actions button`
    const rows = () => [
      ...container.querySelectorAll<HTMLButtonElement>(`${panel} .saved-work-tabs-resume`),
    ]

    const alphaStamp = "windows:1:2:3"
    const betaStamp = "windows:1:5:6"

    beforeEach(() => {
      clearSavedWorkTabs()
      localStorage.removeItem(NAMED_WORK_SETS_KEY)
      vi.mocked(api.captureSavedWorkTabStamps).mockResolvedValue([alphaStamp, betaStamp])
    })
    afterEach(() => {
      clearSavedWorkTabs()
      localStorage.removeItem(NAMED_WORK_SETS_KEY)
    })

    it("saves exact history links across projects and opens only the row picked after remount", async () => {
      const projects = workspacePayload("Alpha", "Beta")
      for (const session of projects.sessions) session.id = "shared-id"
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      const [alpha, beta] = projects.sessions
      vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...started, cwd: alpha.cwd })
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        terminalId: "second",
        cwd: beta.cwd,
      })
      await act(async () => root.render(<App />))
      await act(async () => element('.project-item[aria-label^="Alpha,"]').click())
      await act(async () => element(".workspace-continuation .workspace-resume").click())
      await act(async () => element('.project-item[aria-label^="Beta,"]').click())
      await act(async () => element(`button[title="${t("ru", "resumeSession")}"]`).click())
      await act(async () => element(overview).click())
      expect(element(actions).textContent).toContain("(2)")
      await act(async () => element(actions).click())
      expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual([
        `${t("ru", "savedWorkTabsFocus")}: Alpha session · ${alpha.cwd}`,
        `${t("ru", "savedWorkTabsFocus")}: Beta session · ${beta.cwd}`,
      ])
      expect(rows().every((row) => !row.disabled)).toBe(true)
      await act(async () => rows()[0].click())
      expect(element(".terminal-tab.is-active").textContent).toContain(alpha.title)
      expect(api.startTerminal).toHaveBeenCalledTimes(2)
      expect(invokeMock.mock.calls.some(([command]) => command === "write_terminal")).toBe(false)
      expect(api.captureSavedWorkTabStamps).toHaveBeenCalledExactlyOnceWith([
        {
          id: alpha.id,
          cwd: alpha.cwd,
          filePath: alpha.filePath,
          createdAt: alpha.createdAt,
          terminalId: started.terminalId,
        },
        {
          id: beta.id,
          cwd: beta.cwd,
          filePath: beta.filePath,
          createdAt: beta.createdAt,
          terminalId: "second",
        },
      ])
      expect(api.startTerminal).toHaveBeenCalledTimes(2)

      await act(async () => root.unmount())
      root = createRoot(container)
      vi.mocked(api.startTerminal).mockClear()
      await act(async () => root.render(<App />))
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(rows()).toHaveLength(2)
      expect(rows()[1].getAttribute("aria-label")).toBe(
        `${t("ru", "savedWorkTabsOpen")}: Beta session · ${beta.cwd}`,
      )
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        terminalId: "returned-beta",
        cwd: beta.cwd,
      })
      await act(async () => rows()[1].click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        beta.cwd,
        beta.filePath,
        120,
        36,
        null,
        false,
        null,
        undefined,
        { id: beta.id, cwd: beta.cwd, createdAt: beta.createdAt, fileStamp: betaStamp },
      )
      expect(invokeMock.mock.calls.some(([command]) => command === "write_terminal")).toBe(false)
    })

    it("selects a named work set after restart and resumes only its exact saved generation", async () => {
      const projects = workspacePayload("Alpha", "Beta")
      for (const session of projects.sessions) session.id = "same-id"
      const [alpha, beta] = projects.sessions
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      const identity = (session: SessionSummary, fileStamp: string) => {
        const { id, filePath, cwd, createdAt } = session
        return { id, filePath, cwd, createdAt, fileStamp }
      }
      expect(saveWorkTabs([identity(alpha, alphaStamp)])).toBe("saved")
      const legacy = localStorage.getItem("omp-desktop:saved-work-tabs-v2")
      expect(
        mutateNamedWorkSets(null, {
          kind: "create",
          name: "Alpha work",
          tabs: [identity(alpha, alphaStamp)],
        }).status,
      ).toBe("saved")
      expect(
        mutateNamedWorkSets(localStorage.getItem(NAMED_WORK_SETS_KEY), {
          kind: "create",
          name: "Beta work",
          tabs: [identity(beta, betaStamp)],
        }).status,
      ).toBe("saved")
      const snapshot = localStorage.getItem(NAMED_WORK_SETS_KEY)
      await act(async () => root.render(<App />))
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(rows()).toHaveLength(1)
      expect(rows()[0].textContent).toContain(alpha.cwd)
      const select = element<HTMLSelectElement>(`${panel} .named-work-sets-select`)
      await act(async () => {
        select.value = "2"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(rows()).toHaveLength(1)
      expect(rows()[0].textContent).toContain(beta.cwd)
      expect(api.startTerminal).not.toHaveBeenCalled()
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        terminalId: "returned-beta-set",
        cwd: beta.cwd,
      })
      await act(async () => rows()[0].click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        beta.cwd,
        beta.filePath,
        120,
        36,
        null,
        false,
        null,
        undefined,
        { id: beta.id, cwd: beta.cwd, createdAt: beta.createdAt, fileStamp: betaStamp },
      )
      expect(invokeMock.mock.calls.some(([command]) => command === "write_terminal")).toBe(false)
      expect(api.captureSavedWorkTabStamps).not.toHaveBeenCalled()
      expect(localStorage.getItem("omp-desktop:saved-work-tabs-v2")).toBe(legacy)
      expect(localStorage.getItem(NAMED_WORK_SETS_KEY)).toBe(snapshot)
    })

    it.each(["ordinary", "title whitespace", "folder whitespace", "path whitespace"] as const)(
      "distinguishes saved histories in the %s case before opening or removing one",
      async (variant) => {
        const projects = workspacePayload("Alpha", "Beta")
        const [alpha, beta] = projects.sessions
        alpha.title = "Monthly review"
        alpha.filePath = "C:/fixture/sessions/Working Draft.jsonl"
        if (variant === "folder whitespace") alpha.cwd = "C:/fixture/Alpha project"
        const twin = {
          ...alpha,
          id: "another-id",
          title: variant === "title whitespace" ? "Monthly  review" : alpha.title,
          cwd: variant === "folder whitespace" ? "C:/fixture/Alpha  project" : alpha.cwd,
          filePath:
            variant === "path whitespace"
              ? "C:/fixture/sessions/Working  Draft.jsonl"
              : "C:/fixture/sessions/Second.jsonl",
        }
        const other = { ...beta, title: alpha.title }
        const missing = { ...alpha, filePath: `${alpha.filePath}.hidden.jsonl` }
        vi.mocked(api.bootstrap).mockResolvedValue({ ...projects, sessions: [twin, other, alpha] })
        expect(
          saveWorkTabs([alpha, twin, other, missing].map((s) => ({ ...s, fileStamp: alphaStamp }))),
        ).toBe("saved")
        await act(async () => root.render(<App />))
        const [a, b, separate, hidden] = rows()
        const removeButton = (row: HTMLButtonElement) =>
          row.parentElement!.querySelector<HTMLButtonElement>(".saved-work-tabs-remove")!
        for (const [row, session, position] of [
          [a, alpha, 1],
          [b, twin, 2],
        ] as const) {
          const order = `В списке: ${position}`
          expect(row.textContent).toContain(order)
          expect(row.getAttribute("aria-label")).toContain(order)
          expect(removeButton(row).getAttribute("aria-label")).toContain(order)
          expect(row.textContent).toContain(session.filePath)
          expect(row.getAttribute("aria-label")).toContain(session.filePath)
          expect(removeButton(row).getAttribute("aria-label")).toContain(session.filePath)
        }
        expect(separate.textContent).not.toContain(other.filePath)
        expect(hidden.disabled).toBe(true)
        expect(hidden.parentElement!.outerHTML).not.toContain(missing.filePath)
        expect(hidden.parentElement!.outerHTML).not.toContain(missing.cwd)
        expect(api.startTerminal).not.toHaveBeenCalled()
        expect(api.captureSavedWorkTabStamps).not.toHaveBeenCalled()
        await act(async () => {
          removeButton(a).focus()
          removeButton(a).click()
        })
        expect(document.activeElement).toBe(element(`${panel} h2`))
        const [remaining] = rows()
        expect(remaining.textContent).toBe(twin.title + twin.cwd)
        expect(remaining.getAttribute("aria-label")).not.toContain(twin.filePath)
        expect(removeButton(remaining).getAttribute("aria-label")).not.toContain(twin.filePath)
        expect(readSavedWorkTabs().tabs.map((s) => s.filePath)).toEqual([
          twin.filePath,
          other.filePath,
          missing.filePath,
        ])
        expect(api.deleteSession).not.toHaveBeenCalled()
        expect(api.startTerminal).not.toHaveBeenCalled()
        await act(async () => remaining.click())
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          twin.cwd,
          twin.filePath,
          120,
          36,
          null,
          false,
          null,
          undefined,
          { id: twin.id, cwd: twin.cwd, createdAt: twin.createdAt, fileStamp: alphaStamp },
        )
      },
    )

    it("removes one unavailable saved tab and retains the other after remount", async () => {
      const projects = workspacePayload("Alpha", "Beta")
      const [alpha, beta] = projects.sessions
      vi.mocked(api.bootstrap).mockResolvedValue({ ...projects, sessions: [alpha] })
      expect(
        saveWorkTabs([
          { ...alpha, fileStamp: alphaStamp },
          { ...beta, fileStamp: betaStamp },
        ]),
      ).toBe("saved")
      await act(async () => root.render(<App />))
      const remove = element(`${panel} li:nth-child(2) .saved-work-tabs-remove`)
      await act(async () => {
        remove.focus()
        remove.click()
      })
      expect(document.activeElement).toBe(element(`${panel} h2`))
      expect(rows()).toHaveLength(1)
      expect(rows()[0].textContent).toContain(alpha.title)
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(api.deleteSession).not.toHaveBeenCalled()
      expect(invokeMock.mock.calls.some(([cmd]) => /terminal/.test(cmd))).toBe(false)
      await act(async () => root.unmount())
      root = createRoot(container)
      await act(async () => root.render(<App />))
      expect(rows()).toHaveLength(1)
      expect(rows()[0].textContent).toContain(alpha.title)
    })

    it("preserves the previous complete list when native verification fails", async () => {
      const previous = { ...bootstrap.sessions[0], fileStamp: alphaStamp }
      expect(saveWorkTabs([previous])).toBe("saved")
      await mountAndResume()
      await act(async () => element(overview).click())
      vi.mocked(api.captureSavedWorkTabStamps).mockRejectedValueOnce(new Error("No file identity"))
      await act(async () => element(actions).click())
      expect(element(`${panel} [role="alert"]`).textContent).toBe(
        t("ru", "savedWorkTabsVerificationFailed"),
      )
      const { id, filePath, cwd, createdAt, fileStamp } = previous
      expect(readSavedWorkTabs()).toEqual({
        status: "ready",
        tabs: [{ id, filePath, cwd, createdAt, fileStamp }],
      })
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
    })

    it("shows no project name or launch when discovery no longer confirms the saved identity", async () => {
      const projects = workspacePayload("Alpha", "Beta")
      const [alpha, beta] = projects.sessions
      const alias = {
        ...alpha,
        cwd: "C:/fixture/Alpha-alias",
        id: "aliased",
        filePath: "C:/fixture/sessions/aliased.jsonl",
        title: "Visible through alias",
      }
      const hidden = {
        ...beta,
        cwd: alpha.cwd,
      }
      expect(
        saveWorkTabs([
          { ...alias, fileStamp: "windows:1:7:8" },
          { ...alpha, fileStamp: alphaStamp },
          { ...hidden, fileStamp: betaStamp },
        ]),
      ).toBe("saved")
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...projects,
        workspaces: [projects.workspaces[0], { ...projects.workspaces[1], directoryMissing: true }],
        sessions: [alias, { ...alpha, createdAt: "2026-11-30T05:00:00Z" }, hidden],
      })
      await act(async () => root.render(<App />))
      expect(rows().map((row) => row.textContent)).toEqual([
        `${alias.title}${alias.cwd}`,
        t("ru", "savedWorkTabsMissing"),
        t("ru", "savedWorkTabsMissing"),
      ])
      expect(rows().map((row) => row.disabled)).toEqual([false, true, true])
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () => {
        element(actions).focus()
        element(actions).click()
      })
      expect(rows()).toHaveLength(0)
      expect(document.activeElement).toBe(element(`${panel} h2`))
      expect(element(`${panel} [role="status"]`).textContent).toBe(t("ru", "savedWorkTabsCleared"))
      expect(api.deleteSession).not.toHaveBeenCalled()
    })
  })

  describe("recently closed saved tabs", () => {
    const control = `button[aria-label="${t("ru", "reopenClosedSession")}"]`
    const open = async () => {
      await act(async () => element(control).click())
      await act(async () => element(".recently-closed-session:enabled").click())
    }

    it("waits for native close acknowledgement, then resumes the file without sending input", async () => {
      const close = deferred<api.SavedTerminalClose>()
      invokeMock.mockImplementation((command: string) =>
        command === "close_saved_terminal" ? close.promise : Promise.resolve(undefined),
      )
      await mountAndResume()
      expect(container.querySelector(control)).toBeNull()
      await act(async () => element(".tab-close").click())
      expect(container.querySelector(control)).toBeNull()
      expect(container.querySelector(".terminal-tab")).not.toBeNull()
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      await act(async () => close.resolve({ confirmedExit: true, independentFailure: null }))
      expect(container.querySelector(".terminal-tab")).toBeNull()
      const original = bootstrap.sessions[0]
      const restarted = { ...started, terminalId: "terminal-reopened", processId: 103 }
      vi.mocked(api.startTerminal).mockResolvedValueOnce(restarted)
      await open()
      expect(api.startTerminal).toHaveBeenCalledTimes(2)
      expect(api.startTerminal).toHaveBeenLastCalledWith(
        original.cwd,
        original.filePath,
        120,
        36,
        null,
        false,
        null,
        undefined,
        { id: original.id, cwd: original.cwd, createdAt: original.createdAt },
      )
      expect(element('[data-terminal-id="terminal-reopened"]').dataset.active).toBe("true")
      expect(invokeMock.mock.calls.some(([command]) => command === "write_terminal")).toBe(false)
      expect(container.querySelector(control)).toBeNull()
    })

    it("can pick an older closed session without opening the newer one", async () => {
      const projects = workspacePayload("Alpha", "Beta")
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      await act(async () => root.render(<App />))
      for (const [index, label] of ["Alpha", "Beta"].entries()) {
        const session = projects.sessions[index]
        vi.mocked(api.startTerminal).mockResolvedValueOnce({
          ...started,
          terminalId: `original-${label}`,
          cwd: session.cwd,
        })
        await act(async () => element(`.project-item[aria-label^="${label},"]`).click())
        await act(async () => element(".workspace-continuation .workspace-resume").click())
        await act(async () => element(".tab-close").click())
      }
      expect(api.startTerminal).toHaveBeenCalledTimes(2)
      await act(async () => element(control).click())
      expect(api.startTerminal).toHaveBeenCalledTimes(2)
      const rows = [...container.querySelectorAll<HTMLButtonElement>(".recently-closed-session")]
      expect(rows).toHaveLength(2)
      expect(rows[0].textContent).toContain("Beta")
      expect(rows[1].textContent).toContain("Alpha")
      act(() =>
        element(".recently-closed-dialog").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      )
      expect(container.querySelector(".recently-closed-dialog")).toBeNull()
      expect(document.activeElement).toBe(element(control))
      await act(async () => element(control).click())
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        terminalId: "only-alpha-reopened",
        cwd: projects.sessions[0].cwd,
      })
      await act(async () =>
        container.querySelectorAll<HTMLButtonElement>(".recently-closed-session")[1].click(),
      )
      expect(api.startTerminal).toHaveBeenCalledTimes(3)
      expect(vi.mocked(api.startTerminal).mock.lastCall?.[1]).toBe(projects.sessions[0].filePath)
      await act(async () => element(control).click())
      expect(container.querySelectorAll(".recently-closed-session")).toHaveLength(1)
      expect(element(".recently-closed-session").textContent).toContain("Beta")
      expect(api.startTerminal).toHaveBeenCalledTimes(3)
    })

    it("does not remember a cancelled or failed close", async () => {
      invokeMock.mockImplementation((command: string) =>
        command === "close_saved_terminal"
          ? Promise.reject(new Error("Synthetic close failure"))
          : Promise.resolve(undefined),
      )
      await mountAndResume()
      vi.mocked(confirm).mockResolvedValueOnce(false)
      await act(async () => element(".tab-close").click())
      expect(invokeMock.mock.calls.some(([command]) => command === "close_saved_terminal")).toBe(
        false,
      )
      expect(container.querySelector(control)).toBeNull()
      await act(async () => element(".tab-close").click())
      expect(container.textContent).toContain("Synthetic close failure")
      expect(container.querySelector(".terminal-tab")).not.toBeNull()
      expect(container.querySelector(control)).toBeNull()
    })

    it("retains the terminal’s original identity if the saved file is replaced before close", async () => {
      await mountAndResume()
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        sessions: [{ ...bootstrap.sessions[0], createdAt: "2026-11-30T05:00:00Z" }],
      })
      await act(async () => element(`button[title="${t("ru", "refresh")}"]`).click())
      await act(async () => element(".tab-close").click())
      await act(async () => element(control).click())
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(container.textContent).toContain(t("ru", "reopenClosedSessionUnavailable"))
      expect(element(".recently-closed-session").disabled).toBe(true)
    })

    it("keeps a failed reopen available rather than opening a new blank session", async () => {
      await mountAndResume()
      await act(async () => element(".tab-close").click())
      vi.mocked(api.startTerminal).mockRejectedValueOnce(new Error("Synthetic unavailable session"))
      await open()
      expect(container.textContent).toContain("Synthetic unavailable session")
      expect(container.querySelector(".terminal-tab")).toBeNull()
      expect(element(control).disabled).toBe(false)
      expect(api.startTerminal).toHaveBeenCalledTimes(2)
      expect(vi.mocked(api.startTerminal).mock.lastCall?.[1]).toBe(bootstrap.sessions[0].filePath)
    })

    it("does not reactivate the old project terminal after newer project navigation", async () => {
      const projects = workspacePayload("Alpha", "Beta")
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      await act(async () => root.render(<App />))
      await act(async () => element('.project-item[aria-label^="Alpha,"]').click())
      await act(async () => element(".workspace-continuation .workspace-resume").click())
      await act(async () => element(".tab-close").click())
      const pending = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
      await open()
      await act(async () => element('.project-item[aria-label^="Beta,"]').click())
      await act(async () =>
        pending.resolve({
          ...started,
          terminalId: "old-project-reopen",
          cwd: projects.workspaces[0].path,
        }),
      )
      expect(element('[data-terminal-id="old-project-reopen"]').dataset.active).toBe("false")
      expect(element(".workspace-home h1").textContent).toBe("Beta")
    })

    it("dismisses a finalized wait error without offering to reopen the session", async () => {
      invokeMock.mockResolvedValue({ confirmedExit: false, independentFailure: null })
      await mountAndResume()
      await act(async () => element(".tab-close").click())
      expect(container.querySelector(".terminal-tab")).toBeNull()
      expect(container.querySelector(control)).toBeNull()
      expect(container.textContent).toContain(t("ru", "savedSessionClosedWithoutReopen"))
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
    })

    it("does not remember a closed new tab without a saved session", async () => {
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-heading .workspace-new").click())
      await act(async () => element(".tab-close").click())
      expect(container.querySelector(control)).toBeNull()
    })
  })

  it.each([0, 20])("opens a matching transcript past %i newer same-day sessions", async (count) => {
    const session = { ...bootstrap.sessions[0], updatedAt: new Date(2026, 2, 8, 12).getTime() }
    const newer = Array.from({ length: count }, (_, i) => ({
      ...session,
      id: "newer-" + i,
      filePath: "/synthetic/newer-" + i + ".jsonl",
      updatedAt: session.updatedAt + i + 1,
    }))
    const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
    const fixture = workspacePayload("Fixture", "Other")
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...fixture,
      workspaces: [bootstrap.workspaces[0], fixture.workspaces[1]],
      sessions: [...newer, session, fixture.sessions[1]],
      settings: { ...fixture.settings, language: "en" },
    })
    if (count)
      vi.mocked(api.searchProjectDialogue).mockResolvedValueOnce({
        hits: [],
        scannedSessions: count,
        partialSessions: 0,
        skippedSessions: 0,
      })
    vi.mocked(api.searchProjectDialogue).mockResolvedValueOnce({
      hits: [
        {
          path: session.filePath,
          role: "assistant",
          excerpt: "Fixed checksum after restart",
          anchor,
        },
      ],
      scannedSessions: 1,
      partialSessions: 1,
      skippedSessions: 0,
    })
    invokeMock.mockImplementation(async (command: string, args: unknown) => {
      if (command === "read_session_transcript") {
        expect(args).toEqual({
          path: session.filePath,
          dialogueAnchor: anchor,
          projectDialogueScope: {
            workspacePath: session.cwd,
            sessionId: session.id,
            cwd: session.cwd,
            createdAt: session.createdAt,
          },
        })
        return {
          session,
          entries: [
            {
              id: "fixture-entry",
              timestamp: "",
              role: "assistant",
              text: "Fixed checksum after restart",
              dialogueText: "Fixed checksum after restart",
              category: "dialogue",
            },
          ],
          updatedAt: 1,
          truncated: false,
          malformedRecords: 0,
          incompleteLastRecord: false,
          matchedEntryIndex: 0,
        } as SessionTranscript
      }
      return undefined
    })
    await act(async () => root.render(<App />))
    const trigger = element(".project-dialogue-trigger")
    await act(async () => trigger.click())
    const input = element<HTMLInputElement>(".project-dialogue input[type=search]")
    expect(document.activeElement).toBe(input)
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "checksum",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => element(".project-dialogue button[type=submit]").click())
    if (count) {
      expect(api.searchProjectDialogue).toHaveBeenCalledExactlyOnceWith(
        session.cwd,
        [...newer].reverse().map(({ filePath: path, id: sessionId }) => ({ path, sessionId })),
        "checksum",
      )
      expect(container.querySelector(".project-dialogue-hit")).toBeNull()
      const more = [
        ...container.querySelectorAll<HTMLButtonElement>(".project-dialogue button"),
      ].find((button) => button.textContent === "Search more (1)")
      expect(more, "reach the 21st session updated on the same day").toBeDefined()
      await act(async () => more!.click())
      expect(document.activeElement).toBe(input)
    }
    expect(api.searchProjectDialogue).toHaveBeenCalledTimes(count ? 2 : 1)
    expect(api.searchProjectDialogue).toHaveBeenLastCalledWith(
      session.cwd,
      [{ path: session.filePath, sessionId: session.id }],
      "checksum",
    )
    expect(element(".project-dialogue-results").textContent).toContain("Partial: 1")
    await act(async () => element(".project-dialogue-hit").click())
    expect(container.querySelector(".project-dialogue")).toBeNull()
    expect(element<HTMLInputElement>(".transcript-search-field input").value).toBe("checksum")
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("returns to the exact project message-search batch without replaying prior candidates", async () => {
    const fixture = workspacePayload("Fixture", "Other", "Hidden")
    const [current, other, hidden] = fixture.workspaces
    const rawQuery = "  checksum  "
    const query = rawQuery.trim()
    const date = "2026-03-08"
    const noon = new Date(2026, 2, 8, 12).getTime()
    const summary = (index: number, project: typeof current, updatedAt: number) => ({
      ...fixture.sessions[0],
      id: "history-" + index,
      title: index === 11 || index === 20 ? "Same title" : "History " + index,
      filePath: "/synthetic/history-" + index + ".jsonl",
      cwd: project.path,
      projectKey: project.key,
      createdAt: new Date(Date.UTC(2026, 2, 8, 0, index)).toISOString(),
      updatedAt,
    })
    const sessions = Array.from({ length: 45 }, (_, index) =>
      summary(index, index % 2 === 0 ? current : other, noon + index * 1000),
    )
    const hitFixtures = [11, 20, 4].map((index) => ({
      session: sessions[index],
      text: "checksum result " + index,
      anchor: {
        byteOffset: String(100 + index * 16),
        rowSha256: index.toString(16).padStart(64, "0"),
      },
    }))
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...fixture,
      workspaces: [current, other],
      sessions: [
        ...sessions,
        summary(98, current, new Date(2026, 2, 9).getTime()),
        summary(99, hidden, noon + 99000),
      ],
      settings: { ...fixture.settings, language: "en" },
    })
    vi.mocked(api.searchProjectDialogue)
      .mockReset()
      .mockImplementation(async (_project, targets) => {
        const skipped = Number(targets.some(({ sessionId }) => sessionId === sessions[22].id))
        return {
          hits: targets.flatMap(({ path }) => {
            const hit = hitFixtures.find(({ session }) => session.filePath === path)
            return hit
              ? [{ path, role: "assistant" as const, excerpt: hit.text, anchor: hit.anchor }]
              : []
          }),
          scannedSessions: targets.length - skipped,
          partialSessions: Number(targets.some(({ sessionId }) => sessionId === sessions[20].id)),
          skippedSessions: skipped,
        }
      })
    const readArgs = (hit: (typeof hitFixtures)[number]) => ({
      path: hit.session.filePath,
      dialogueAnchor: hit.anchor,
      projectDialogueScope: {
        workspacePath: hit.session.cwd,
        sessionId: hit.session.id,
        cwd: hit.session.cwd,
        createdAt: hit.session.createdAt,
      },
    })
    invokeMock.mockImplementation(async (command: string, args: unknown) => {
      if (command !== "read_session_transcript") return undefined
      const hit = hitFixtures.find(
        ({ session }) => session.filePath === (args as { path: string }).path,
      )
      expect(hit, "read only one of the exact searched histories").toBeDefined()
      expect(args).toEqual(readArgs(hit!))
      return {
        session: hit!.session,
        entries: [
          {
            id: "fixture-entry",
            timestamp: "",
            role: "assistant",
            text: hit!.text,
            dialogueText: hit!.text,
            category: "dialogue",
          },
        ],
        updatedAt: hit!.session.updatedAt,
        truncated: false,
        malformedRecords: 0,
        incompleteLastRecord: false,
        matchedEntryIndex: 0,
      } as SessionTranscript
    })
    const fieldValue = (field: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value)
      field.dispatchEvent(new Event("input", { bubbles: true }))
    }
    const searchCalls = () => vi.mocked(api.searchProjectDialogue).mock.calls
    const readCalls = () =>
      invokeMock.mock.calls
        .filter(([command]) => command === "read_session_transcript")
        .map(([, args]) => args)
    const batch = (high: number, low: number) =>
      [current, other].map((project) => [
        project.path,
        Array.from({ length: high - low + 1 }, (_, index) => sessions[high - index])
          .filter((session) => session.projectKey === project.key)
          .map(({ filePath: path, id: sessionId }) => ({ path, sessionId })),
        query,
      ])
    const more = (count: number) => {
      const button = [
        ...container.querySelectorAll<HTMLButtonElement>(".project-dialogue button"),
      ].find((candidate) => candidate.textContent === `Search more (${count})`)
      expect(button, `Search more only the next ${count} histories`).toBeDefined()
      return button!
    }
    const hitButton = (hit: (typeof hitFixtures)[number]) => {
      const button = [
        ...container.querySelectorAll<HTMLButtonElement>(".project-dialogue-hit"),
      ].find((candidate) => candidate.textContent?.includes(hit.text))
      expect(button, hit.text).toBeDefined()
      return button!
    }
    const state = () => ({
      query: element<HTMLInputElement>(".project-dialogue input[type=search]").value,
      date: element<HTMLInputElement>(".project-dialogue input[type=date]").value,
      scope: element<HTMLSelectElement>(".project-dialogue select").value,
      results: element(".project-dialogue-results").textContent,
    })
    const counts = () => ({
      search: searchCalls().length,
      read: readCalls().length,
      ipc: invokeMock.mock.calls.length,
      settings: vi.mocked(api.saveSettingsBundle).mock.calls.length,
      selection: vi.mocked(api.saveWorkspaceSelection).mock.calls.length,
      launch: vi.mocked(api.startTerminal).mock.calls.length,
    })
    const [first, second, last] = hitFixtures
    const read = async (hit: typeof first) => {
      const button = hitButton(hit)
      button.focus()
      await act(async () => button.click())
      expect(container.querySelector(".project-dialogue")).toBeNull()
      expect(element(".transcript-panel").textContent).toContain(hit.text)
      expect(element<HTMLInputElement>(".transcript-search-field input").value).toBe(query)
      expect(element(".topbar-context").textContent).toContain(current.name)
      expect(api.startTerminal).not.toHaveBeenCalled()
    }
    const back = async (hit: typeof first, previous: ReturnType<typeof state>) => {
      const before = counts()
      const button = [
        ...element(".transcript-panel").querySelectorAll<HTMLButtonElement>("button"),
      ].find((candidate) => candidate.textContent?.trim() === "Back to search results")
      expect(
        button,
        "a successfully opened project message-search hit must offer Back to search results",
      ).toBeDefined()
      await act(async () => button!.click())
      expect(container.querySelector(".transcript-panel")).toBeNull()
      expect(container.querySelectorAll('[aria-modal="true"]')).toHaveLength(1)
      expect(state()).toEqual(previous)
      expect(document.activeElement).toBe(hitButton(hit))
      expect(element(".topbar-context").textContent).toContain(current.name)
      expect(counts()).toEqual(before)
    }
    await act(async () => root.render(<App />))
    await act(async () => element(".project-dialogue-trigger").click())
    await act(async () => {
      const scope = element<HTMLSelectElement>(".project-dialogue select")
      scope.value = "__all-visible-projects__"
      scope.dispatchEvent(new Event("change", { bubbles: true }))
      fieldValue(element<HTMLInputElement>(".project-dialogue input[type=search]"), rawQuery)
      fieldValue(element<HTMLInputElement>(".project-dialogue input[type=date]"), date)
    })
    expect(searchCalls()).toHaveLength(0)
    await act(async () => element(".project-dialogue button[type=submit]").click())
    expect(searchCalls()).toEqual(batch(44, 25))
    expect(container.querySelector(".project-dialogue-hit")).toBeNull()
    await act(async () => more(20).click())
    expect(searchCalls()).toEqual([...batch(44, 25), ...batch(24, 5)])
    expect(container.querySelectorAll(".project-dialogue-hit")).toHaveLength(2)
    const previous = state()
    expect(previous).toMatchObject({ query: rawQuery, date, scope: "__all-visible-projects__" })
    expect(previous.results).toContain(t("en", "projectDialogueBatch").replace("{count}", "40"))
    expect(previous.results).toContain("Searched: 19. Partial: 1. Skipped: 1.")
    expect(previous.results).toContain(first.text)
    expect(previous.results).toContain(second.text)
    expect(readCalls()).toHaveLength(0)
    await read(first)
    expect(readCalls()).toEqual([readArgs(first)])
    expect(searchCalls()).toEqual([...batch(44, 25), ...batch(24, 5)])
    await back(first, previous)
    await read(second)
    expect(readCalls()).toEqual([readArgs(first), readArgs(second)])
    await back(second, previous)
    await act(async () => more(5).click())
    expect(searchCalls()).toEqual([...batch(44, 25), ...batch(24, 5), ...batch(4, 0)])
    expect(searchCalls().flatMap(([, targets]) => targets)).toHaveLength(45)
    expect(readCalls()).toEqual([readArgs(first), readArgs(second)])
    expect(container.querySelectorAll(".project-dialogue-hit")).toHaveLength(1)
    await read(last)
    expect(readCalls()).toEqual([readArgs(first), readArgs(second), readArgs(last)])
    const beforeClose = counts()
    await act(async () => element('.transcript-panel button[title="Close"]').click())
    await act(async () => element(".project-dialogue-trigger").click())
    expect(state()).toEqual({ query: "", date: "", scope: current.key, results: "" })
    expect(counts()).toEqual(beforeClose)
  })

  it.each([
    "filter-refresh",
    "late-read",
    "stale-anchor",
    "live-date",
    "hidden-active",
    "removed-earlier-project",
    "removed-earlier-project-escape",
    "rebound-earlier-project",
    "date-crossed",
    "replaced-batch-session",
    "ambiguous-batch-path",
    "project-aba",
    "unrelated-same-path-reader",
    "escape-close",
  ] as const)(
    "keeps a project message-search return scoped to its exact reader (%s)",
    async (mode) => {
      const fixture = workspacePayload("Fixture", "Other", "Earlier")
      const [current, other, earlier] = fixture.workspaces
      const noon = new Date(2026, 2, 8, 12).getTime()
      const first = { ...fixture.sessions[0], updatedAt: noon, title: "Current match" }
      const second = { ...fixture.sessions[1], updatedAt: noon + 1, title: "Other match" }
      const previous = Array.from({ length: 20 }, (_, index) => ({
        ...fixture.sessions[2],
        id: "previous-" + index,
        filePath: "/synthetic/previous-" + index + ".jsonl",
        updatedAt: noon + 100 + index,
      }))
      const hits = [
        {
          session: first,
          anchor: { byteOffset: "42", rowSha256: "a".repeat(64) },
          text: "checksum current",
        },
        {
          session: second,
          anchor: { byteOffset: "84", rowSha256: "b".repeat(64) },
          text: "checksum other",
        },
      ]
      const initial: BootstrapPayload = {
        ...fixture,
        sessions: [...previous, first, second],
        settings: { ...fixture.settings, language: "en" },
      }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      vi.mocked(api.searchProjectDialogue)
        .mockReset()
        .mockImplementation(async (_project, targets) => ({
          hits: targets.flatMap(({ path }) => {
            const hit = hits.find(({ session }) => session.filePath === path)
            return hit
              ? [{ path, role: "assistant" as const, excerpt: hit.text, anchor: hit.anchor }]
              : []
          }),
          scannedSessions: targets.length,
          partialSessions: 0,
          skippedSessions: 0,
        }))
      const selected = mode === "unrelated-same-path-reader" ? hits[0] : hits[1]
      const pending = deferred<SessionTranscript>()
      const result = {
        session: selected.session,
        entries: [
          {
            id: "match",
            timestamp: "",
            role: "assistant",
            text: selected.text,
            dialogueText: selected.text,
            category: "dialogue",
          },
        ],
        updatedAt: selected.session.updatedAt,
        truncated: false,
        malformedRecords: 0,
        incompleteLastRecord: false,
        matchedEntryIndex: 0,
      } as SessionTranscript
      invokeMock.mockImplementation(async (command: string) => {
        if (command !== "read_session_transcript") return undefined
        if (mode === "stale-anchor")
          throw new Error("[project_dialogue_match_stale] synthetic changed row")
        return mode === "late-read" ? pending.promise : result
      })
      const readCalls = () =>
        invokeMock.mock.calls
          .filter(([command]) => command === "read_session_transcript")
          .map(([, args]) => args)
      const expectedRead = {
        path: selected.session.filePath,
        dialogueAnchor: selected.anchor,
        projectDialogueScope: {
          workspacePath: selected.session.cwd,
          sessionId: selected.session.id,
          cwd: selected.session.cwd,
          createdAt: selected.session.createdAt,
        },
      }
      const fieldValue = (field: HTMLInputElement, value: string) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          field,
          value,
        )
        field.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const searchInput = () => element<HTMLInputElement>(".project-dialogue input[type=search]")
      const dateInput = () => element<HTMLInputElement>(".project-dialogue input[type=date]")
      const selectedHit = () =>
        [...container.querySelectorAll<HTMLButtonElement>(".project-dialogue-hit")].find((button) =>
          button.textContent?.includes(selected.text),
        )!
      const back = () =>
        [...container.querySelectorAll<HTMLButtonElement>(".transcript-panel button")].find(
          (button) => button.textContent?.trim() === "Back to search results",
        )
      const next = () =>
        [...container.querySelectorAll<HTMLButtonElement>(".project-dialogue button")].find(
          (button) => button.textContent === "Search more (2)",
        )!
      const searchCount = () =>
        vi.mocked(api.searchProjectDialogue).mock.calls.flatMap(([, targets]) => targets).length
      await act(async () => root.render(<App />))
      await act(async () => element(".project-dialogue-trigger").click())
      await act(async () => {
        const field = element<HTMLSelectElement>(".project-dialogue select")
        field.value = "__all-visible-projects__"
        field.dispatchEvent(new Event("change", { bubbles: true }))
        fieldValue(searchInput(), "checksum")
        fieldValue(dateInput(), "2026-03-08")
      })
      await act(async () => element(".project-dialogue button[type=submit]").click())
      expect(searchCount()).toBe(20)
      await act(async () => next().click())
      expect(searchCount()).toBe(22)
      expect(container.querySelectorAll(".project-dialogue-hit")).toHaveLength(2)
      if (mode === "live-date") {
        const date = dateInput()
        const validity = vi
          .spyOn(date, "validity", "get")
          .mockReturnValue({ ...date.validity, badInput: true })
        try {
          await act(async () => selectedHit().click())
          expect(readCalls()).toHaveLength(0)
          expect(container.querySelector(".transcript-panel")).toBeNull()
          expect(container.querySelector(".project-dialogue-hit")).toBeNull()
          expect(date.getAttribute("aria-invalid")).toBe("true")
        } finally {
          validity.mockRestore()
        }
        return
      }

      await act(async () => selectedHit().click())
      expect(readCalls()).toEqual([expectedRead])
      expect(container.querySelector(".project-dialogue")).toBeNull()
      expect(
        back(),
        "linked reader has explicit Back even when loading or the anchor is stale",
      ).toBeDefined()
      if (mode === "filter-refresh") {
        await act(async () =>
          fieldValue(element<HTMLInputElement>(".transcript-search-field input"), "different"),
        )
        await act(async () =>
          element(`.transcript-panel button[title="${t("en", "transcriptRefresh")}"]`).click(),
        )
        expect(readCalls()).toEqual([
          expectedRead,
          { path: expectedRead.path, projectDialogueScope: expectedRead.projectDialogueScope },
        ])
        expect(back()).toBeDefined()
      }
      if (mode === "filter-refresh" || mode === "late-read" || mode === "stale-anchor") {
        const before = invokeMock.mock.calls.length
        await act(async () => back()!.click())
        expect(searchInput().value).toBe("checksum")
        expect(dateInput().value).toBe("2026-03-08")
        expect(element<HTMLSelectElement>(".project-dialogue select").value).toBe(
          "__all-visible-projects__",
        )
        expect(searchCount()).toBe(22)
        expect(invokeMock.mock.calls).toHaveLength(before)
        expect(document.activeElement).toBe(selectedHit())
        const query = searchInput()
        query.focus()
        const repeatSpace = new KeyboardEvent("keydown", {
          key: " ",
          repeat: true,
          bubbles: true,
          cancelable: true,
        })
        act(() => query.dispatchEvent(repeatSpace))
        expect(repeatSpace.defaultPrevented).toBe(false)
        selectedHit().focus()
        for (const key of ["Enter", " "]) {
          const event = new KeyboardEvent("keydown", {
            key,
            repeat: true,
            bubbles: true,
            cancelable: true,
          })
          act(() => selectedHit().dispatchEvent(event))
          expect(event.defaultPrevented).toBe(true)
        }
        expect(invokeMock.mock.calls).toHaveLength(before)
        if (mode === "late-read") {
          await act(async () => pending.resolve(result))
          expect(container.querySelector(".transcript-panel")).toBeNull()
          expect(document.activeElement).toBe(selectedHit())
          expect(invokeMock.mock.calls).toHaveLength(before)
        }
        if (mode === "stale-anchor") {
          await act(async () => selectedHit().click())
          expect(readCalls()).toEqual([expectedRead, expectedRead])
        }
        expect(api.startTerminal).not.toHaveBeenCalled()
        return
      }

      if (mode === "escape-close") {
        const event = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
        await act(async () => element(".transcript-panel").dispatchEvent(event))
        expect(event.defaultPrevented).toBe(true)
      } else if (mode === "project-aba") {
        await act(async () => element('button.project-item[aria-label^="Other,"]').click())
        await act(async () => element('button.project-item[aria-label^="Fixture,"]').click())
        expect(element(".topbar-context").textContent).toContain(current.name)
      } else if (mode === "unrelated-same-path-reader") {
        const rows = [...container.querySelectorAll<HTMLElement>(".session-item")].filter(
          (row) =>
            row.querySelector(".session-select")?.getAttribute("aria-label") ===
            selected.session.title,
        )
        expect(rows, "the current project's exact session row").toHaveLength(1)
        const ordinaryRead = rows[0].querySelector<HTMLButtonElement>(".session-transcript")
        expect(ordinaryRead).not.toBeNull()
        expect(ordinaryRead!.disabled).toBe(false)
        await act(async () => ordinaryRead!.click())
        expect(readCalls()).toEqual([expectedRead, { path: expectedRead.path }])
        expect(element(".transcript-panel").textContent).toContain(selected.text)
        expect(element(".transcript-header small").getAttribute("title")).toBe(expectedRead.path)
        expect(element<HTMLInputElement>(".transcript-search-field input").value).toBe("")
        expect(back()).toBeUndefined()
      } else {
        const nextPayload: BootstrapPayload = {
          ...initial,
          workspaces:
            mode === "hidden-active"
              ? [current, earlier]
              : mode === "removed-earlier-project" || mode === "removed-earlier-project-escape"
                ? [current, other]
                : mode === "rebound-earlier-project"
                  ? [current, other, { ...earlier, path: "C:/fixture/Rebound" }]
                  : initial.workspaces,
          sessions:
            mode === "date-crossed"
              ? initial.sessions.map((session) =>
                  session.id === first.id
                    ? { ...session, updatedAt: new Date(2026, 2, 9).getTime() }
                    : session,
                )
              : mode === "replaced-batch-session"
                ? initial.sessions.map((session) =>
                    session.id === first.id ? { ...session, id: "replacement" } : session,
                  )
                : mode === "ambiguous-batch-path"
                  ? [
                      ...initial.sessions,
                      {
                        ...first,
                        id: "ambiguous",
                        cwd: "C:/fixture/Unrelated",
                        createdAt: "2026-03-08T01:00:00Z",
                      },
                    ]
                  : initial.sessions,
        }
        vi.mocked(api.bootstrap).mockResolvedValue(nextPayload)
        await act(async () => element('button[title="Refresh list"]').click())
        if (mode === "hidden-active")
          expect(container.querySelector(".transcript-panel")).toBeNull()
        if (mode === "ambiguous-batch-path")
          expect(container.querySelector(".transcript-panel")).not.toBeNull()
      }
      expect(back()).toBeUndefined()
      expect(container.querySelector(".project-dialogue")).toBeNull()
      if (container.querySelector(".transcript-panel")) {
        const close = element('.transcript-panel button[title="Close"]')
        close.focus()
        if (mode === "removed-earlier-project-escape") {
          const event = new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
          await act(async () => close.dispatchEvent(event))
          expect(event.defaultPrevented).toBe(true)
        } else {
          await act(async () => close.click())
        }
        if (mode === "removed-earlier-project" || mode === "removed-earlier-project-escape") {
          expect(document.activeElement).toBe(element(".project-dialogue-trigger"))
        }
      }
      await act(async () => element(".project-dialogue-trigger").click())
      expect(searchInput().value).toBe("")
      expect(dateInput().value).toBe("")
      expect(container.querySelector(".project-dialogue-hit")).toBeNull()
      expect(searchCount()).toBe(22)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("finds an older message by the session's last local update without lifting the scan limit", async () => {
    const fixture = workspacePayload("Fixture", "Other", "Hidden")
    const [current, other, hidden] = fixture.workspaces
    const end = new Date(2026, 2, 9).getTime()
    const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
    const now = fixture.sessions[0]
    const summary = (index: number, project: typeof current, updatedAt: number) => ({
      ...now,
      id: "history-" + index,
      filePath: "/synthetic/history-" + index + ".jsonl",
      title: "History " + index,
      projectKey: project.key,
      cwd: project.path,
      updatedAt,
    })
    const desired = summary(237, other, end - 1)
    const nextDay = summary(238, current, end)
    const hiddenSession = summary(239, hidden, end - 1)
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...fixture,
      workspaces: [current, other],
      sessions: [
        ...Array.from({ length: 237 }, (_, index) =>
          summary(index, index % 2 ? current : other, end + (index < 197 ? index + 1 : -index)),
        ),
        desired,
        nextDay,
        hiddenSession,
      ],
      settings: { ...fixture.settings, language: "en" },
    })
    const phrase = "Recovered an older checksum"
    const olderMessageInNewSession = "Ancient note in a recently updated session"
    const messages = new Map([
      [desired.filePath, { text: phrase, timestamp: "2025-01-02T03:04:05Z" }],
      [
        "/synthetic/history-196.jsonl",
        { text: olderMessageInNewSession, timestamp: "2024-01-02T03:04:05Z" },
      ],
    ])
    vi.mocked(api.searchProjectDialogue).mockImplementation(async (_project, targets, query) => ({
      hits: targets.flatMap(({ path }) => {
        const message = messages.get(path)
        return message?.text.includes(query)
          ? [{ path, role: "assistant", excerpt: message.text, anchor }]
          : []
      }),
      scannedSessions: targets.length,
      partialSessions: 0,
      skippedSessions: 0,
    }))
    invokeMock.mockImplementation(async (command: string) =>
      command === "read_session_transcript"
        ? ({
            session: desired,
            entries: [
              {
                id: "fixture-entry",
                timestamp: messages.get(desired.filePath)!.timestamp,
                role: "assistant",
                text: phrase,
                dialogueText: phrase,
                category: "dialogue",
              },
            ],
            updatedAt: desired.updatedAt,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
            matchedEntryIndex: 0,
          } as SessionTranscript)
        : undefined,
    )
    const fieldValue = (field: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value)
      field.dispatchEvent(new Event("input", { bubbles: true }))
    }
    const scanned = () =>
      vi.mocked(api.searchProjectDialogue).mock.calls.flatMap(([, targets]) => targets)
    const search = () => element<HTMLButtonElement>(".project-dialogue button[type=submit]")
    await act(async () => root.render(<App />))
    await act(async () => element(".project-dialogue-trigger").click())
    const query = element<HTMLInputElement>(".project-dialogue input[type=search]")
    const date = element<HTMLInputElement>(".project-dialogue input[type=date]")
    expect(document.activeElement).toBe(query)
    expect(date.labels?.[0]?.textContent).toBe("Updated on or before")
    expect(date.value).toBe("")
    await act(async () => {
      const scope = element<HTMLSelectElement>(".project-dialogue select")
      scope.value = "__all-visible-projects__"
      scope.dispatchEvent(new Event("change", { bubbles: true }))
      fieldValue(query, "older checksum")
    })
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    await act(async () => search().click())
    expect(
      scanned()
        .map(({ sessionId }) => sessionId)
        .sort(),
    ).toEqual(Array.from({ length: 20 }, (_, index) => "history-" + (196 - index)).sort())
    expect(container.querySelector(".project-dialogue-hit")).toBeNull()

    vi.mocked(api.searchProjectDialogue).mockClear()
    await act(async () => fieldValue(date, "2026-03-08"))
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    expect(element(".project-dialogue-results").textContent).not.toContain("No matches")
    await act(async () => search().click())
    const paths = scanned().map(({ path }) => path)
    expect(paths).toHaveLength(20)
    expect(paths).toContain(desired.filePath)
    expect(paths).not.toContain(nextDay.filePath)
    expect(paths).not.toContain(hiddenSession.filePath)
    expect(element(".project-dialogue-hit").textContent).toContain(other.name)

    vi.mocked(api.searchProjectDialogue).mockClear()
    // A native segmented date can be incomplete while its value is still empty.
    const validity = vi.spyOn(date, "validity", "get").mockReturnValue({
      ...date.validity,
      badInput: true,
    })
    try {
      date.value = ""
      expect(date.getAttribute("aria-invalid")).toBe("false")
      expect(search().disabled).toBe(false)
      await act(async () => search().click())
      expect(date.getAttribute("aria-invalid")).toBe("true")
      expect(search().disabled).toBe(true)
      expect(container.querySelector(".project-dialogue-hit")).toBeNull()
      await act(async () => search().click())
      expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    } finally {
      validity.mockRestore()
    }

    const clear = [
      ...container.querySelectorAll<HTMLButtonElement>(".project-dialogue button"),
    ].find((button) => button.textContent === "Clear date")!
    await act(async () => clear.click())
    expect(date.value).toBe("")
    expect(date.getAttribute("aria-invalid")).toBe("false")
    expect(document.activeElement).toBe(date)
    expect(search().disabled).toBe(false)
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    await act(async () => fieldValue(query, olderMessageInNewSession))
    date.value = "2026-03-08"
    await act(async () => search().click())
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    await act(async () => search().click())
    expect(container.querySelector(".project-dialogue-hit")).toBeNull()
    await act(async () => fieldValue(query, "older checksum"))
    await act(async () => search().click())
    act(() => {
      query.focus()
      query.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    })
    expect(document.activeElement).toBe(element(".project-dialogue-hit"))
    // jsdom does not implement the default action of Enter on a focused button.
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(invokeMock).toHaveBeenCalledWith(
      "read_session_transcript",
      expect.objectContaining({
        path: desired.filePath,
        dialogueAnchor: anchor,
        projectDialogueScope: {
          workspacePath: other.path,
          sessionId: desired.id,
          cwd: other.path,
          createdAt: desired.createdAt,
        },
      }),
      undefined,
    )
    expect(element<HTMLInputElement>(".transcript-search-field input").value).toBe("older checksum")
    expect(element(".topbar-context").textContent).toContain(current.name)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each(["visible", "hide-while-reading", "hide-after-reading"] as const)(
    "reconciles an explicit other project without changing the current project (%s)",
    async (scenario) => {
      const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
      const fixture = workspacePayload("Fixture", "Other", "Hidden")
      const currentProject = bootstrap.workspaces[0]
      const session = fixture.sessions[1]
      const initial: BootstrapPayload = {
        ...fixture,
        workspaces: [currentProject, fixture.workspaces[1]],
        sessions: [bootstrap.sessions[0], session, fixture.sessions[2]],
        settings: { ...fixture.settings, language: "en" },
      }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      const pending = deferred<SessionTranscript>()
      vi.mocked(api.searchProjectDialogue).mockResolvedValueOnce({
        hits: [
          {
            path: session.filePath,
            role: "assistant",
            excerpt: "Fixed checksum after restart",
            anchor,
          },
        ],
        scannedSessions: 1,
        partialSessions: 1,
        skippedSessions: 0,
      })
      const result: SessionTranscript = {
        session,
        entries: [
          {
            id: "fixture-entry",
            timestamp: "",
            role: "assistant",
            text: "Fixed checksum after restart",
            dialogueText: "Fixed checksum after restart",
            category: "dialogue",
          },
        ],
        updatedAt: 1,
        truncated: false,
        malformedRecords: 0,
        incompleteLastRecord: false,
        matchedEntryIndex: 0,
      }
      invokeMock.mockImplementation(async (command: string, args: unknown) => {
        if (command === "read_session_transcript") {
          expect(args).toEqual({
            path: session.filePath,
            dialogueAnchor: anchor,
            projectDialogueScope: {
              workspacePath: session.cwd,
              sessionId: session.id,
              cwd: session.cwd,
              createdAt: session.createdAt,
            },
          })
          return scenario === "hide-while-reading" ? pending.promise : result
        }
        return undefined
      })
      await act(async () => root.render(<App />))
      const trigger = element(".project-dialogue-trigger")
      await act(async () => trigger.click())
      const input = element<HTMLInputElement>(".project-dialogue input[type=search]")
      expect(document.activeElement).toBe(input)
      expect(element(".desktop-navigation-trigger").getAttribute("aria-disabled")).toBe("true")
      const select = element<HTMLSelectElement>(".project-dialogue select")
      expect(select.value).toBe(currentProject.key)
      expect(Array.from(select.options, (option) => option.textContent?.trim())).toEqual([
        `${currentProject.name} (${currentProject.path})`,
        `${fixture.workspaces[1].name} (${fixture.workspaces[1].path})`,
        t("en", "projectDialogueAllVisible"),
      ])
      await act(async () => {
        select.value = fixture.workspaces[1].key
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(api.searchProjectDialogue).not.toHaveBeenCalled()
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "checksum",
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await act(async () => element(".project-dialogue button[type=submit]").click())
      expect(api.searchProjectDialogue).toHaveBeenCalledExactlyOnceWith(
        session.cwd,
        [{ path: session.filePath, sessionId: session.id }],
        "checksum",
      )
      expect(element(".project-dialogue-results").textContent).toContain("Partial: 1")
      await act(async () => element(".project-dialogue-hit").click())
      expect(container.querySelector(".project-dialogue")).toBeNull()
      if (scenario !== "hide-while-reading") {
        expect(element<HTMLInputElement>(".transcript-search-field input").value).toBe("checksum")
      }
      expect(container.querySelector(".transcript-reread-button")).toBeNull()
      if (scenario !== "visible") {
        vi.mocked(api.bootstrap).mockResolvedValue({ ...initial, workspaces: [currentProject] })
        await act(async () => element('button[title="Refresh list"]').click())
        expect(container.querySelector(".transcript-panel")).toBeNull()
        if (scenario === "hide-while-reading") {
          await act(async () => pending.resolve(result))
          expect(container.querySelector(".transcript-panel")).toBeNull()
        }
      }
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(element(".topbar-context").textContent).toContain(currentProject.name)
    },
  )

  it("discards a project search result received after the dialog has closed", async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.searchProjectDialogue>>>()
    vi.mocked(api.searchProjectDialogue).mockReturnValueOnce(pending.promise)
    await act(async () => root.render(<App />))
    const trigger = element(".project-dialogue-trigger")
    await act(async () => trigger.click())
    const input = element<HTMLInputElement>(".project-dialogue input[type=search]")
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "fixture",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => element(".project-dialogue button[type=submit]").click())
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(document.activeElement).toBe(trigger)
    await act(async () =>
      pending.resolve({
        hits: [
          {
            path: bootstrap.sessions[0].filePath,
            role: "user",
            excerpt: "fixture stale words",
            anchor: { byteOffset: "42", rowSha256: "a".repeat(64) },
          },
        ],
        scannedSessions: 1,
        partialSessions: 0,
        skippedSessions: 0,
      }),
    )
    await act(async () => trigger.click())
    expect(element<HTMLInputElement>(".project-dialogue input[type=search]").value).toBe("")
    expect(container.querySelector(".project-dialogue-hit")).toBeNull()
  })

  it.each(["ctrlKey", "metaKey"] as const)(
    "keeps a running terminal open on Shift + %s + W but handles plain close",
    async (modifier) => {
      await mountAndResume()
      vi.mocked(confirm).mockResolvedValue(false)
      const dispatchClose = async (shiftKey: boolean) => {
        const event = new KeyboardEvent("keydown", {
          code: "KeyW",
          [modifier]: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        })
        await act(async () => element(".app-shell").dispatchEvent(event))
        return event.defaultPrevented
      }

      expect(await dispatchClose(true)).toBe(false)
      expect(confirm).not.toHaveBeenCalled()
      expect(container.querySelectorAll(".terminal-tab")).toHaveLength(1)
      expect(await dispatchClose(false)).toBe(true)
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(container.querySelectorAll(".terminal-tab")).toHaveLength(1)
    },
  )

  it("opens the selected project overview without closing its running terminal", async () => {
    await mountAndResume()
    const pane = element(".terminal-pane")
    await act(async () => element(".workspace-overview-button").click())
    expect(container.querySelector(".workspace-home h1")?.textContent).toBe("Fixture")
    expect(element(".terminal-pane")).toBe(pane)
    expect(container.querySelector(".terminal-pane.is-active")).toBeNull()
    expect(invokeMock.mock.calls.some(([command]) => command === "close_terminal")).toBe(false)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    await act(async () =>
      element(".workspace-overview-button").dispatchEvent(
        new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true }),
      ),
    )
    expect(confirm).not.toHaveBeenCalled()
    await act(async () => element(".terminal-tab > button").click())
    expect(container.querySelector(".workspace-home")).toBeNull()
    expect(element(".terminal-pane.is-active")).toBe(pane)
  })

  it("resumes the existing session from overview without starting a second process", async () => {
    await mountAndResume()
    await act(async () => element(".workspace-overview-button").click())
    await act(async () => element(".workspace-resume").click())
    expect(container.querySelector(".workspace-home")).toBeNull()
    expect(container.querySelectorAll(".terminal-tab")).toHaveLength(1)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  })

  it("returns to a newly launched session from overview and blocks overview while launching", async () => {
    await mountAndResume()
    await act(async () => element(".workspace-overview-button").click())
    const pending = deferred<TerminalStarted>()
    vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
    await act(async () => element(".workspace-new").click())
    expect(element(".workspace-overview-button").disabled).toBe(true)
    await act(async () =>
      pending.resolve({ ...started, terminalId: "terminal-overview-new", processId: 202 }),
    )
    expect(container.querySelector(".workspace-home")).toBeNull()
    expect(container.querySelectorAll(".terminal-tab")).toHaveLength(2)
    expect(api.startTerminal).toHaveBeenCalledTimes(2)
  })

  it("blocks Home resume during launch and restores it after a failed launch", async () => {
    const pending = deferred<TerminalStarted>()
    vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-resume").click())
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    expect(element<HTMLButtonElement>(".workspace-resume").disabled).toBe(true)
    expect(element<HTMLButtonElement>(".workspace-continuation button[aria-label]").disabled).toBe(
      false,
    )
    await act(async () => element(".workspace-resume").click())
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    await act(async () => pending.reject(new Error("Synthetic launch failure")))
    expect(element<HTMLButtonElement>(".workspace-resume").disabled).toBe(false)
    expect(element<HTMLButtonElement>(".workspace-continuation button[aria-label]").disabled).toBe(
      false,
    )
    expect(container.querySelector(".terminal-tab")).toBeNull()
    await act(async () => element(".workspace-resume").click())
    expect(api.startTerminal).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll(".terminal-tab")).toHaveLength(1)
  })

  it.each(["other", "current", "round-trip", "session"] as const)(
    "keeps an explicit %s tab choice when a pending terminal starts",
    async (choice) => {
      await mountAndResume()
      const second = { ...started, terminalId: "terminal-2", processId: 102 }
      vi.mocked(api.startTerminal).mockResolvedValueOnce(second)
      await act(async () => element(".new-tab-button").click())
      const firstPane = element('[data-terminal-id="terminal-1"]')
      const secondPane = element('[data-terminal-id="terminal-2"]')
      const pending = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
      await act(async () => element(".new-tab-button").click())
      const tabSelector = ".terminal-tab > button:first-child"
      const tabButtons = [...container.querySelectorAll<HTMLButtonElement>(tabSelector)]
      expect(tabButtons).toHaveLength(2)
      expect(tabButtons.every((button) => !button.disabled)).toBe(true)
      if (choice === "session") {
        await act(async () => element(".session-select").click())
      } else {
        await act(async () => tabButtons[choice === "current" ? 1 : 0].click())
        if (choice === "round-trip") await act(async () => tabButtons[1].click())
      }
      const expected = choice === "current" || choice === "round-trip" ? secondPane : firstPane
      expect(expected.getAttribute("data-active")).toBe("true")
      await act(async () =>
        pending.resolve({ ...started, terminalId: "terminal-3", processId: 103 }),
      )
      expect(container.querySelectorAll(".terminal-tab")).toHaveLength(3)
      expect(element('[data-terminal-id="terminal-1"]')).toBe(firstPane)
      expect(element('[data-terminal-id="terminal-2"]')).toBe(secondPane)
      expect(expected.getAttribute("data-active")).toBe("true")
      const thirdPane = element('[data-terminal-id="terminal-3"]')
      expect(thirdPane.getAttribute("data-active")).toBe("false")
      expect(api.startTerminal).toHaveBeenCalledTimes(3)
      expect(invokeMock.mock.calls.some(([command]) => command === "close_terminal")).toBe(false)
      const thirdTab = container.querySelectorAll<HTMLButtonElement>(tabSelector)[2]
      await act(async () => thirdTab.click())
      expect(thirdPane.getAttribute("data-active")).toBe("true")
    },
  )

  it("still activates a pending launch after its early session discovery", async () => {
    await mountAndResume()
    const pending = deferred<TerminalStarted>()
    vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
    await act(async () => element(".new-tab-button").click())
    const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "pty-session")
    expect(subscription).toBeDefined()
    const receive = subscription![1] as EventCallback<PtySessionEvent>
    const discovered = {
      ...bootstrap.sessions[0],
      id: "early-session",
      title: "Early synthetic session",
      filePath: "C:/fixture/sessions/early.jsonl",
    }
    await act(async () =>
      receive({
        event: "pty-session",
        id: 1,
        payload: { terminalId: "terminal-2", session: discovered },
      }),
    )
    await act(async () => pending.resolve({ ...started, terminalId: "terminal-2", processId: 102 }))
    expect(element('[data-terminal-id="terminal-2"]').getAttribute("data-active")).toBe("true")
    expect(element(".terminal-tab.is-active").textContent).toContain(discovered.title)
    expect(api.startTerminal).toHaveBeenCalledTimes(2)
  })

  it.each(["other", "round-trip"] as const)(
    "preserves %s workspace navigation during early launch discovery",
    async (choice) => {
      const projects = workspacePayload("Alpha", "Beta")
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      const pending = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(pending.promise)
      await act(async () => root.render(<App />))
      await act(async () => element('.project-item[aria-label^="Alpha,"]').click())
      await act(async () => element(".workspace-new").click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        "C:/fixture/Alpha",
        null,
        120,
        36,
        null,
        false,
      )
      await act(async () => element('.project-item[aria-label^="Beta,"]').click())
      const target = choice === "round-trip" ? "Alpha" : "Beta"
      if (choice === "round-trip")
        await act(async () => element('.project-item[aria-label^="Alpha,"]').click())
      await act(async () => element(`.session-select[aria-label="${target} session"]`).click())
      const search = element<HTMLInputElement>(".project-sessions .search-box input")
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          search,
          target,
        )
        search.dispatchEvent(new Event("input", { bubbles: true }))
      })
      expect(search.value).toBe(target)
      expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
        `${target} session`,
      )
      const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "pty-session")!
      const receive = subscription[1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 1,
          payload: { terminalId: "terminal-Alpha", session: projects.sessions[0] },
        }),
      )
      expect(element(".project-item.is-active").textContent).toContain(target)
      expect(search.value).toBe(target)
      expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
        `${target} session`,
      )
      await act(async () =>
        pending.resolve({ ...started, terminalId: "terminal-Alpha", cwd: "C:/fixture/Alpha" }),
      )
      expect(search.value).toBe(target)
      expect(api.startTerminal).toHaveBeenCalledTimes(1)
      expect(container.querySelectorAll(".terminal-tab")).toHaveLength(1)
      expect(invokeMock.mock.calls.some(([command]) => command === "close_terminal")).toBe(false)
    },
  )

  it.each(["rail", "external"] as const)(
    "preserves %s workspace search across discoveries from active and background terminals",
    async (navigation) => {
      const projects = workspacePayload("Alpha", "Beta")
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      vi.mocked(api.addWorkspace).mockResolvedValue(projects)
      vi.mocked(api.startTerminal)
        .mockResolvedValueOnce({ ...started, terminalId: "old-Alpha", cwd: "C:/fixture/Alpha" })
        .mockResolvedValueOnce({ ...started, terminalId: "active-Alpha", cwd: "C:/fixture/Alpha" })
      await act(async () => root.render(<App />))
      await act(async () => element('.project-item[aria-label^="Alpha,"]').click())
      await act(async () => element(".workspace-new").click())
      await act(async () => element(".new-tab-button").click())
      if (navigation === "rail") {
        await act(async () => element('.project-item[aria-label^="Beta,"]').click())
      } else {
        await act(async () => requestWorkspace("Beta"))
      }
      await act(async () => element('.session-select[aria-label="Beta session"]').click())
      const search = element<HTMLInputElement>(".project-sessions .search-box input")
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          search,
          "Beta",
        )
        search.dispatchEvent(new Event("input", { bubbles: true }))
      })
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
      for (const terminalId of ["old-Alpha", "active-Alpha"]) {
        const refresh = deferred<BootstrapPayload>()
        vi.mocked(api.bootstrap).mockReturnValueOnce(refresh.promise)
        await act(async () =>
          receive({
            event: "pty-session",
            id: 1,
            payload: { terminalId, session: projects.sessions[0] },
          }),
        )
        expect(search.value).toBe("Beta")
        const labels = container.querySelectorAll(".terminal-tab-label")
        expect(labels[terminalId === "old-Alpha" ? 0 : 1]?.textContent).toBe("Alpha session")
        expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
          "Beta session",
        )
        await act(async () =>
          terminalId === "old-Alpha"
            ? refresh.resolve(projects)
            : refresh.reject(new Error("Synthetic discovery refresh failure")),
        )
        expect(search.value).toBe("Beta")
        expect(element(".project-item.is-active").textContent).toContain("Beta")
        expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
          "Beta session",
        )
      }
      expect(element('[data-terminal-id="active-Alpha"]').getAttribute("data-active")).toBe("true")
      expect(container.textContent).toContain("Synthetic discovery refresh failure")
      expect(api.startTerminal).toHaveBeenCalledTimes(2)
      expect(invokeMock.mock.calls.some(([command]) => command === "close_terminal")).toBe(false)
      await act(async () => element('.session-select[aria-label="Beta session"]').click())
      expect(search.value).toBe("")
    },
  )

  it("keeps normal discovery navigation for equivalent Windows workspace paths", async () => {
    const projects = workspacePayload("Alpha")
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    await act(async () => root.render(<App />))
    const search = element<HTMLInputElement>(".project-sessions .search-box input")
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "Alpha",
      )
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receive({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: "equivalent",
          session: { ...projects.sessions[0], cwd: "c:/FIXTURE/alpha/" },
        },
      }),
    )
    expect(search.value).toBe("")
    expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
      "Alpha session",
    )
  })

  it.each(["stale", "fresh", "two-titles", "no-title"] as const)(
    "preserves a newer live title when discovery refresh settles with %s snapshot",
    async (snapshot) => {
      const projects = workspacePayload("Alpha")
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        cwd: "C:/fixture/Alpha",
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-new").click())
      const refresh = deferred<BootstrapPayload>()
      vi.mocked(api.bootstrap).mockReturnValueOnce(refresh.promise)
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            toolApprovalScope: 1,
            session: projects.sessions[0],
          },
        }),
      )
      const receiveTitle = vi
        .mocked(listen)
        .mock.calls.find(
          ([event]) => event === "pty-session-title",
        )![1] as EventCallback<PtySessionTitleEvent>
      const titles =
        snapshot === "no-title"
          ? []
          : snapshot === "two-titles"
            ? ["Earlier live title", "New synthetic title"]
            : ["New synthetic title"]
      for (const title of titles) {
        await act(async () =>
          receiveTitle({
            event: "pty-session-title",
            id: 2,
            payload: {
              ...titleSource(projects.sessions[0]),
              terminalId: started.terminalId,
              title,
            },
          }),
        )
      }
      const expectedTitle = snapshot === "no-title" ? "Alpha session" : "New synthetic title"
      expect(element(".terminal-tab-label").textContent).toBe(expectedTitle)
      expect(
        container.querySelector(`.session-select[aria-label="${expectedTitle}"]`),
      ).not.toBeNull()
      await act(async () =>
        refresh.resolve({
          ...projects,
          sessions: [
            {
              ...projects.sessions[0],
              title: snapshot === "fresh" ? "New synthetic title" : "Alpha session",
            },
          ],
        }),
      )
      expect(element(".terminal-tab-label").textContent).toBe(expectedTitle)
      expect(
        container.querySelector(`.session-select[aria-label="${expectedTitle}"]`),
      ).not.toBeNull()
    },
  )

  it("preserves a manual title saved while discovery refresh is pending", async () => {
    const projects = workspacePayload("Alpha")
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    vi.mocked(api.startTerminal).mockResolvedValueOnce({
      ...started,
      toolApprovalScope: 1,
      cwd: "C:/fixture/Alpha",
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-new").click())
    const refresh = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(refresh.promise)
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receive({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          toolApprovalScope: 1,
          session: projects.sessions[0],
        },
      }),
    )
    invokeMock.mockResolvedValue({
      ...projects,
      sessions: projects.sessions.map((session) => ({
        ...session,
        title: "Manual synthetic title",
        pinnedTitle: "Manual synthetic title",
      })),
    })
    await act(async () =>
      element(`[title="${t(projects.settings.language, "editFixedTitle")}"]`).click(),
    )
    const input = element<HTMLInputElement>(".session-rename")
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Manual synthetic title",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    )
    expect(element(".terminal-tab-label").textContent).toBe("Manual synthetic title")
    expect(
      container.querySelector(`.session-select[aria-label="Manual synthetic title"]`),
    ).not.toBeNull()
    await act(async () => refresh.resolve(projects))
    expect(element(".terminal-tab-label").textContent).toBe("Manual synthetic title")
    expect(
      container.querySelector(`.session-select[aria-label="Manual synthetic title"]`),
    ).not.toBeNull()
    const receiveTitle = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "pty-session-title",
      )![1] as EventCallback<PtySessionTitleEvent>
    await act(async () =>
      receiveTitle({
        event: "pty-session-title",
        id: 2,
        payload: {
          ...titleSource(projects.sessions[0]),
          terminalId: started.terminalId,
          title: "Later generated title",
        },
      }),
    )
    expect(element(".terminal-tab-label").textContent).toBe("Manual synthetic title")
    expect(
      container.querySelector(`.session-select[aria-label="Manual synthetic title"]`),
    ).not.toBeNull()
  })

  it.each(["absent", "replaced", "alias-replaced", "duplicated", "late-receipt"] as const)(
    "trusts the native catalog before overlaying the live row (%s)",
    async (mode) => {
      const initial = workspacePayload("Alpha"),
        a = initial.sessions[0]
      const b = {
        ...a,
        filePath: "C:/fixture/sessions/B.jsonl",
        id: "new-id-B",
        title: "Sibling title",
        pinnedTitle: null,
      }
      const raw = mode === "alias-replaced" ? { ...b, filePath: "C:/physical-root/B.jsonl" } : b
      const rows = (sessions: typeof initial.sessions) => ({ ...initial, sessions })
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        cwd: a.cwd,
        toolApprovalScope: 1,
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-resume").click())
      const pin = () => element<HTMLButtonElement>(".tab-pin"),
        heading = () => element(".terminal-tab-label").textContent
      const discover = deferred<BootstrapPayload>(),
        write = deferred<BootstrapPayload>()
      vi.mocked(api.bootstrap).mockReturnValueOnce(discover.promise)
      const receive = <T,>(name: string) =>
        vi.mocked(listen).mock.calls.find(([ev]) => ev === name)![1] as EventCallback<T>
      await act(async () =>
        receive<PtySessionEvent>("pty-session")({
          event: "pty-session",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            session: raw,
            toolApprovalScope: 2,
            selectorBinding: "handoff",
            ...(raw !== b && { titleIdentity: titleSource(b).sourceIdentity }),
          },
        }),
      )
      if (mode === "late-receipt") {
        invokeMock.mockReturnValueOnce(write.promise)
        await act(async () => pin().click())
      }
      await act(async () =>
        discover.resolve(
          rows(
            mode === "absent" || mode === "late-receipt"
              ? []
              : mode === "duplicated"
                ? [b, { ...b }]
                : [{ ...b, createdAt: "changed-date" }],
          ),
        ),
      )
      expect(pin().disabled).toBe(true)
      await act(async () => pin().click())
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "set_session_title_pin")).toHaveLength(
        mode === "late-receipt" ? 1 : 0,
      )
      await act(async () =>
        receive<PtySessionTitleEvent>("pty-session-title")({
          event: "pty-session-title",
          id: 2,
          payload: {
            ...titleSource(b, 2),
            terminalId: started.terminalId,
            title: "Late title",
            sessionPath: raw.filePath,
          },
        }),
      )
      if (mode === "late-receipt")
        await act(async () =>
          write.resolve(rows([{ ...b, pinnedTitle: "Late pin", title: "Late pin" }])),
        )
      expect(heading()).toBe(b.title)
      expect(pin().getAttribute("aria-pressed")).toBe("false")
      vi.mocked(api.bootstrap).mockResolvedValue(rows([b]))
      await act(async () =>
        element('button[title="' + t(initial.settings.language, "refresh") + '"]').click(),
      )
      expect(pin().disabled).toBe(false)
    },
  )

  it.each([
    "linux-canonical-cwd",
    "fresh-root",
    "history-unpin",
    "handoff-root",
    "early-root",
    "unproved",
    "wrong-header",
    "conflict",
    "ambiguous",
  ] as const)("pins the catalog spelling proven by the native binding (%s)", async (mode) => {
    const initial = workspacePayload("Alpha")
    initial.runtime = { ...initial.runtime, platform: "linux", sessionRoot: "/alias/sessions" }
    initial.workspaces[0] = { ...initial.workspaces[0], path: "/project-link" }
    const a = (initial.sessions[0] = {
      ...initial.sessions[0],
      filePath: "/alias/sessions/A.jsonl",
      cwd: "/project-link",
    })
    const b = {
      ...a,
      filePath: "/alias/sessions/B.jsonl",
      id: "new-id-B",
      title: "Sibling title",
      pinnedTitle: null,
    }
    const raw = { ...b, filePath: "/real/sessions/B.jsonl" }
    const rows = (sessions: typeof initial.sessions) => ({ ...initial, sessions })
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    const start = {
        ...started,
        cwd: mode === "linux-canonical-cwd" ? "/real-project" : a.cwd,
        toolApprovalScope: 99,
      },
      launch = deferred<TerminalStarted>()
    if (mode === "early-root") vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
    else vi.mocked(api.startTerminal).mockResolvedValueOnce(start)
    await act(async () => root.render(<App />))
    await act(async () =>
      element(mode === "fresh-root" ? ".workspace-new" : ".workspace-resume").click(),
    )
    const pin = () => element<HTMLButtonElement>(".tab-pin"),
      heading = () => element(".terminal-tab-label").textContent
    const receive = <T,>(name: string) =>
      vi.mocked(listen).mock.calls.find(([ev]) => ev === name)![1] as EventCallback<T>
    if (mode === "linux-canonical-cwd") {
      expect(pin().disabled).toBe(false)
      invokeMock.mockResolvedValueOnce(rows([{ ...a, pinnedTitle: a.title }]))
      await act(async () => pin().click())
      expect(invokeMock.mock.calls.find(([cmd]) => cmd === "set_session_title_pin")?.[1]).toEqual({
        path: a.filePath,
        title: a.title,
        expectedIdentity: { id: a.id, cwd: a.cwd, createdAt: a.createdAt },
      })
      return
    }
    vi.mocked(api.bootstrap).mockResolvedValue(rows([b]))
    const proof =
      mode === "unproved"
        ? {}
        : {
            titleIdentity: titleSource(mode === "wrong-header" ? { ...b, createdAt: "changed" } : b)
              .sourceIdentity,
          }
    await act(async () =>
      receive<PtySessionEvent>("pty-session")({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          session: raw,
          toolApprovalScope: 100,
          selectorBinding: mode === "fresh-root" ? "fresh" : "handoff",
          ...proof,
        },
      }),
    )
    if (mode === "early-root") await act(async () => launch.resolve(start))
    if (mode === "conflict" || mode === "ambiguous") {
      vi.mocked(api.bootstrap).mockResolvedValue(
        rows(mode === "conflict" ? [{ ...b, createdAt: "changed" }] : [raw, b]),
      )
      await act(async () =>
        element('button[title="' + t(initial.settings.language, "refresh") + '"]').click(),
      )
      expect(heading()).toBe(b.title)
      expect(pin().disabled).toBe(true)
      return
    }
    const emit = async (catalog: typeof b) =>
      await act(async () =>
        receive<PtySessionTitleEvent>("pty-session-title")({
          event: "pty-session-title",
          id: 2,
          payload: {
            terminalId: started.terminalId,
            title: "Verified title",
            scope: 100,
            sessionPath: raw.filePath,
            sourceIdentity: titleSource(catalog).sourceIdentity,
          },
        }),
      )
    await emit(mode === "wrong-header" ? { ...b, createdAt: "changed" } : b)
    if (mode === "unproved" || mode === "wrong-header") {
      expect(pin().disabled).toBe(true)
      await act(async () => pin().click())
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "set_session_title_pin")).toBe(false)
      expect(heading()).toBe(b.title)
      return
    }
    expect(heading()).toBe("Verified title")
    expect(pin().disabled).toBe(false)
    invokeMock.mockResolvedValueOnce(
      rows([{ ...b, title: "Verified title", pinnedTitle: "Verified title" }]),
    )
    await act(async () => pin().click())
    expect(invokeMock.mock.calls.find(([cmd]) => cmd === "set_session_title_pin")?.[1]).toEqual({
      path: b.filePath,
      title: "Verified title",
      expectedIdentity: { id: b.id, cwd: b.cwd, createdAt: b.createdAt },
    })
    expect(pin().getAttribute("aria-pressed")).toBe("true")
    if (mode === "history-unpin") {
      // The visible raw row stays a legacy row action. Native returned the
      // confirmed catalog spelling, which must also unpin the live watcher.
      invokeMock.mockResolvedValueOnce(rows([b]))
      await act(async () => element(".session-pin").click())
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "set_session_title_pin")[1]?.[1],
      ).toEqual({ path: raw.filePath, title: null })
      expect(pin().getAttribute("aria-pressed")).toBe("false")
      expect(heading()).toBe(b.title)
      await emit(b)
      expect(heading()).toBe("Verified title")
    }
  })

  it.each([
    "replace-before-start",
    "changed-id-before-start",
    "handoff-before-start",
    "canonical-windows-cwd",
    "direct-proven-root",
    "direct-replaced-root",
    "windows-alias-replacement",
    "retired-watcher",
    "wrong-path",
    "wrong-scope",
    "missing-source",
    "changed-header",
    "wrong-source-path",
    "unknown-header",
    "current-watcher",
    "title-in-handoff-batch",
  ] as const)("keeps the title bound through resume and watcher handoff (%s)", async (mode) => {
    const initial = workspacePayload("Alpha"),
      a = initial.sessions[0]
    const b = {
      ...a,
      filePath: "C:/fixture/sessions/B.jsonl",
      id: "new-id-B",
      title: "Sibling title",
      pinnedTitle: null,
    }
    const c = {
      ...a,
      createdAt: "2033-01-02T03:04:05Z",
      title: "New journal",
      pinnedTitle: "Replacement pin",
    }
    const early = mode.endsWith("before-start")
    const launch = deferred<TerminalStarted>()
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    const start = {
      ...started,
      cwd: mode === "canonical-windows-cwd" ? a.cwd.toLowerCase() : a.cwd,
      toolApprovalScope: 99,
    }
    if (early) vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
    else vi.mocked(api.startTerminal).mockResolvedValueOnce(start)
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-resume").click())
    const pin = () => element<HTMLButtonElement>(".tab-pin")
    const heading = () => element(".terminal-tab-label").textContent
    if (mode === "direct-proven-root" || mode === "direct-replaced-root") {
      const receive = vi
        .mocked(listen)
        .mock.calls.find(
          ([ev]) => ev === "pty-session-title",
        )![1] as EventCallback<PtySessionTitleEvent>
      await act(async () =>
        receive({
          event: "pty-session-title",
          id: 2,
          payload: {
            terminalId: started.terminalId,
            title: "Verified physical file",
            ...titleSource(mode === "direct-proven-root" ? a : c, 99),
            sessionPath: "C:/physical-root/Alpha.jsonl",
          },
        }),
      )
      expect(heading()).toBe(mode === "direct-proven-root" ? "Verified physical file" : a.title)
      return
    }
    if (mode === "canonical-windows-cwd") {
      expect(pin().disabled).toBe(false)
      invokeMock.mockResolvedValueOnce(initial)
      await act(async () => pin().click())
      expect(invokeMock.mock.calls[0].slice(0, 2)).toEqual([
        "set_session_title_pin",
        {
          path: a.filePath,
          title: a.title,
          expectedIdentity: { id: a.id, cwd: a.cwd, createdAt: a.createdAt },
        },
      ])
      return
    }
    const candidate =
      mode === "replace-before-start"
        ? c
        : mode === "changed-id-before-start"
          ? { ...c, id: "replacement" }
          : mode === "windows-alias-replacement"
            ? { ...c, id: "replacement", filePath: a.filePath.toLowerCase() }
            : b
    vi.mocked(api.bootstrap).mockResolvedValue({ ...initial, sessions: [candidate] })
    const handoff = vi
      .mocked(listen)
      .mock.calls.find(([ev]) => ev === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () => {
      handoff({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          session: candidate,
          toolApprovalScope: 100,
          selectorBinding: "handoff",
        },
      })
      if (mode === "title-in-handoff-batch") {
        const receive = vi
          .mocked(listen)
          .mock.calls.find(
            ([ev]) => ev === "pty-session-title",
          )![1] as EventCallback<PtySessionTitleEvent>
        receive({
          event: "pty-session-title",
          id: 2,
          payload: {
            terminalId: started.terminalId,
            title: "Immediate title",
            ...titleSource(b, 100),
          },
        })
      }
    })
    if (early) await act(async () => launch.resolve(start))
    if (candidate !== b) {
      expect(heading()).toBe(a.title)
      expect(pin().disabled).toBe(true)
      expect(pin().getAttribute("aria-pressed")).toBe("false")
      return
    }
    if (mode === "title-in-handoff-batch") {
      expect(heading()).toBe("Immediate title")
      expect(pin().disabled).toBe(false)
      return
    }
    expect(heading()).toBe(b.title)
    expect(pin().disabled).toBe(false)
    if (mode === "handoff-before-start") return
    const source =
      mode === "missing-source"
        ? {}
        : {
            sourceIdentity:
              mode === "unknown-header"
                ? null
                : titleSource(
                    mode === "changed-header"
                      ? { ...b, createdAt: a.createdAt + "0" }
                      : mode === "wrong-source-path"
                        ? { ...b, filePath: a.filePath }
                        : b,
                  ).sourceIdentity,
            sessionPath:
              mode === "wrong-path" || mode === "retired-watcher" ? a.filePath : b.filePath,
            scope: mode === "wrong-scope" || mode === "retired-watcher" ? 99 : 100,
          }
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([ev]) => ev === "pty-session-title")![1] as EventCallback<
      Partial<PtySessionTitleEvent>
    >
    await act(async () =>
      receive({
        event: "pty-session-title",
        id: 2,
        payload: { terminalId: started.terminalId, title: "Automatic title", ...source },
      }),
    )
    expect(heading()).toBe(mode === "current-watcher" ? "Automatic title" : b.title)
  })

  it.each([
    "invalid-title",
    "foreign-row",
    "same-id-pty-old-receipt",
    "ordinary-write-after-scan",
  ] as const)("keeps title updates bound across live events and receipts: %s", async (mode) => {
    const initial = workspacePayload("Alpha"),
      a = initial.sessions[0]
    const b = {
      ...a,
      filePath: "C:/fixture/sessions/B.jsonl",
      title: "Sibling title",
      pinnedTitle: null,
    }
    const c = { ...a, createdAt: "2033-01-02T03:04:05Z", title: "New journal", pinnedTitle: null }
    const rows = (sessions: typeof initial.sessions) => ({ ...initial, sessions })
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.startTerminal).mockResolvedValueOnce({
      ...started,
      toolApprovalScope: 1,
      cwd: a.cwd,
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-resume").click())
    const pin = () => element<HTMLButtonElement>(".tab-pin"),
      heading = () => element(".terminal-tab-label").textContent
    const refresh = async () =>
      await act(async () =>
        element('button[title="' + t(initial.settings.language, "refresh") + '"]').click(),
      )
    const receive = <T,>(name: string) =>
      vi.mocked(listen).mock.calls.find(([ev]) => ev === name)![1] as EventCallback<T>
    const title = async (text: string) =>
      await act(async () =>
        receive<PtySessionTitleEvent>("pty-session-title")({
          event: "pty-session-title",
          id: 2,
          payload: { ...titleSource(a), terminalId: started.terminalId, title: text },
        }),
      )
    if (mode === "invalid-title") {
      vi.mocked(api.bootstrap).mockResolvedValueOnce(rows([c]))
      await refresh()
      expect(pin().disabled).toBe(true)
      expect(heading()).toBe(a.title)
      await title("New journal")
      expect(heading()).toBe(a.title)
      return
    }
    if (mode === "foreign-row") {
      vi.mocked(api.bootstrap).mockResolvedValueOnce(rows([a, b]))
      await refresh()
      await title("Title only for A")
      expect(
        [...container.querySelectorAll(".session-select")].map((e) => e.getAttribute("aria-label")),
      ).toContain("Sibling title")
      return
    }
    const discovery = deferred<BootstrapPayload>(),
      write = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(discovery.promise)
    if (mode === "ordinary-write-after-scan") await refresh()
    invokeMock.mockReturnValueOnce(write.promise)
    await act(async () => pin().click())
    expect(invokeMock.mock.calls.filter(([name]) => name === "set_session_title_pin")).toHaveLength(
      1,
    )
    if (mode === "same-id-pty-old-receipt") {
      await act(async () =>
        receive<PtySessionEvent>("pty-session")({
          event: "pty-session",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            session: c,
            toolApprovalScope: 100,
            selectorBinding: "handoff",
          },
        }),
      )
      expect(pin().disabled).toBe(true)
      await act(async () => write.resolve(rows([{ ...a, pinnedTitle: a.title }])))
      expect(pin().disabled).toBe(true)
      await act(async () => discovery.resolve(rows([c])))
      return
    }
    await act(async () => discovery.resolve(rows([a])))
    await act(async () => write.resolve(rows([{ ...a, pinnedTitle: a.title }])))
    expect(pin().getAttribute("aria-pressed")).toBe("true")
  })

  it.each([
    "first",
    "last",
    "unpin",
    "absent",
    "new-id",
    "new-date",
    "duplicate",
    "refresh-aba",
    "pty-replacement",
    "pty-replacement-id",
    "late-reply",
    "fresh",
    "rejected",
    "unbound",
  ] as const)("pins only the terminal tab's captured history: %s", async (mode) => {
    const initial = workspacePayload("Alpha")
    const a = initial.sessions[0]
    if (mode === "unbound") a.createdAt = ""
    if (mode === "unpin") a.title = a.pinnedTitle = "Own manual title"
    const b = {
      ...a,
      filePath: "C:/fixture/sessions/B.jsonl",
      title: "Other manual title",
      pinnedTitle: "Other manual title",
    }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...started, cwd: a.cwd })
    await act(async () => root.render(<App />))
    await act(async () =>
      element(mode === "fresh" ? ".workspace-new" : ".workspace-resume").click(),
    )
    if (mode === "fresh") {
      expect(container.querySelector(".tab-pin")).toBeNull()
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 1,
          payload: { terminalId: started.terminalId, session: a },
        }),
      )
    }
    const refresh = async (rows: typeof initial.sessions) => {
      vi.mocked(api.bootstrap).mockResolvedValueOnce({ ...initial, sessions: rows })
      await act(async () =>
        element('button[title="' + t(initial.settings.language, "refresh") + '"]').click(),
      )
    }
    const pin = () => element<HTMLButtonElement>(".tab-pin")
    const heading = () => element(".terminal-tab-label").textContent
    const writes = () => invokeMock.mock.calls.filter(([name]) => name === "set_session_title_pin")
    const before = pin()
    const replacement = {
      ...b,
      filePath: a.filePath,
      ...(["new-id", "pty-replacement-id"].includes(mode)
        ? { id: "replacement" }
        : { createdAt: "2030-01-01" }),
    }
    if (mode === "unbound") {
      expect(pin().disabled).toBe(true)
      await act(async () => pin().click())
      expect(writes()).toHaveLength(0)
      return
    }
    if (mode === "rejected") {
      invokeMock.mockRejectedValueOnce(new Error("Fixture write refused"))
      await act(async () => pin().click())
      expect(heading()).toBe(a.title)
      expect(pin().getAttribute("aria-pressed")).toBe("false")
      expect(container.textContent).toContain("Fixture write refused")
      expect(writes()).toHaveLength(1)
      return
    }
    if (mode === "pty-replacement" || mode === "pty-replacement-id") {
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 2,
          payload: { terminalId: started.terminalId, session: replacement },
        }),
      )
      expect(heading()).toBe(a.title)
      expect(pin().getAttribute("aria-pressed")).toBe("false")
      expect(pin().disabled).toBe(true)
      await act(async () => pin().click())
      expect(writes()).toHaveLength(0)
      await refresh([a])
      expect(pin().disabled).toBe(true)
      expect(heading()).toBe(a.title)
      vi.mocked(api.bootstrap).mockResolvedValueOnce({ ...initial, sessions: [b] })
      await act(async () =>
        receive({
          event: "pty-session",
          id: 3,
          payload: {
            terminalId: started.terminalId,
            session: b,
            toolApprovalScope: 30,
            selectorBinding: "handoff",
          },
        }),
      )
      expect(heading()).toBe(b.title)
      expect(pin().getAttribute("aria-pressed")).toBe("true")
      expect(pin().disabled).toBe(false)
      return
    }
    const rows =
      mode === "absent" || mode === "refresh-aba"
        ? [b]
        : mode === "new-id" || mode === "new-date"
          ? [replacement, b]
          : mode === "duplicate"
            ? [a, { ...a }]
            : mode === "first"
              ? [a, b]
              : [b, a]
    await refresh(rows)
    const blocked = ["absent", "new-id", "new-date", "duplicate", "refresh-aba"].includes(mode)
    if (blocked) {
      expect(heading()).toBe(a.title)
      expect(pin().getAttribute("aria-pressed")).toBe("false")
      expect(pin().disabled).toBe(true)
      await act(async () => pin().click())
      if (mode === "refresh-aba") {
        await refresh([b, a])
        expect(pin().disabled).toBe(false)
        expect(before.isConnected).toBe(false)
        await act(async () => before.click())
      }
      expect(writes()).toHaveLength(0)
      return
    }
    const title = a.pinnedTitle ? null : a.title
    const updated = { ...a, title: title ?? "Underlying title", pinnedTitle: title }
    const reply = deferred<BootstrapPayload>()
    invokeMock.mockReturnValueOnce(reply.promise)
    await act(async () => pin().click())
    if (mode === "late-reply") await refresh([replacement, b])
    await act(async () => reply.resolve({ ...initial, sessions: [b, updated] }))
    expect(writes()).toEqual([
      [
        "set_session_title_pin",
        {
          path: a.filePath,
          title,
          expectedIdentity: { id: a.id, cwd: a.cwd, createdAt: a.createdAt },
        },
        undefined,
      ],
    ])
    if (mode === "late-reply") {
      expect(pin().disabled).toBe(true)
      expect(heading()).toBe(a.title)
      expect(pin().getAttribute("aria-pressed")).toBe("false")
    } else {
      expect(heading()).toBe(updated.title)
      expect(pin().getAttribute("aria-pressed")).toBe(String(title !== null))
    }
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    expect(invokeMock.mock.calls.some(([name]) => name === "write_terminal")).toBe(false)
  })

  it.each(["unpin", "rejected-pin"] as const)(
    "preserves %s outcome across a pending discovery refresh",
    async (mode) => {
      const projects = workspacePayload("Alpha")
      if (mode === "unpin")
        projects.sessions[0] = {
          ...projects.sessions[0],
          title: "Pinned title",
          pinnedTitle: "Pinned title",
        }
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...started, cwd: "C:/fixture/Alpha" })
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-new").click())
      const refresh = deferred<BootstrapPayload>()
      vi.mocked(api.bootstrap).mockReturnValueOnce(refresh.promise)
      const receive = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 1,
          payload: { terminalId: started.terminalId, session: projects.sessions[0] },
        }),
      )
      if (mode === "unpin")
        invokeMock.mockResolvedValue({
          ...projects,
          sessions: projects.sessions.map((s) => ({
            ...s,
            title: "Underlying title",
            pinnedTitle: null,
          })),
        })
      else invokeMock.mockRejectedValue(new Error("Synthetic pin rejection"))
      await act(async () => element(".session-pin").click())
      const expected = mode === "unpin" ? "Underlying title" : "Alpha session"
      expect(element(".terminal-tab-label").textContent).toBe(expected)
      expect(element(".session-pin").getAttribute("aria-pressed")).toBe("false")
      await act(async () => refresh.resolve(projects))
      expect(element(".terminal-tab-label").textContent).toBe(expected)
      expect(element(".session-pin").getAttribute("aria-pressed")).toBe("false")
    },
  )

  it("keeps a newly added workspace when an older discovery refresh resolves", async () => {
    const initial = workspacePayload("Alpha")
    const added = workspacePayload("Alpha", "Beta")
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.addWorkspace).mockResolvedValue(added)
    vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...started, cwd: "C:/fixture/Alpha" })
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-new").click())
    const discovery = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(discovery.promise)
    const receiveSession = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receiveSession({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          session: initial.sessions[0],
        },
      }),
    )
    await act(async () => requestWorkspace("Beta"))
    expect(element(".project-item.is-active").textContent).toContain("Beta")
    await act(async () => element('.session-select[aria-label="Beta session"]').click())
    const search = element<HTMLInputElement>(".project-sessions .search-box input")
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "Beta",
      )
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => discovery.resolve(initial))
    expect(element(".project-item.is-active").textContent).toContain("Beta")
    expect(container.querySelectorAll(".project-item")).toHaveLength(2)
    expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
      "Beta session",
    )
    expect(search.value).toBe("Beta")
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  })

  function requestWorkspace(name: string) {
    const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "single-instance")
    expect(subscription).toBeDefined()
    const receive = subscription![1] as EventCallback<SingleInstanceEvent>
    receive({
      event: "single-instance",
      id: 1,
      payload: { workspace: `C:/fixture/${name}`, error: null },
    })
  }

  async function renameProject(name: string, replacement: string) {
    const row = element(`.project-item[aria-label^="${name},"]`).closest(".project-item-row")!
    await act(async () =>
      row.querySelector<HTMLButtonElement>('[title="Переименовать проект"]')!.click(),
    )
    act(() => {
      const input = element<HTMLInputElement>(".project-rename")
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        replacement,
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => element<HTMLInputElement>(".project-rename").blur())
  }

  function projectNames() {
    return [...container.querySelectorAll(".project-item strong")].map((item) => item.textContent)
  }

  async function openAndChangeSettings() {
    await act(async () => element(".runtime-pill").click())
    act(() => {
      const size = element<HTMLSelectElement>("#app-font-size")
      size.value = "18"
      size.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(element<HTMLButtonElement>(".settings-actions .primary").disabled).toBe(false)
  }

  const startupWarning = {
    requestedPath: "C:/fixture/missing",
    message: "Requested folder unavailable",
  }
  const warningPayload = { ...bootstrap, startupWorkspaceWarning: startupWarning }
  function recoveryAction(action: string) {
    return element<HTMLButtonElement>(`[data-startup-action="${action}"]`)
  }

  it.each(["ru", "en"] as const)(
    "skips project navigation to the named workspace region in %s without acting on it",
    async (language) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
      })
      await act(async () => root.render(<App />))
      const skip = element<HTMLAnchorElement>(".workspace-skip-link")
      const stage = element<HTMLElement>("#workspace-main")
      expect(skip.textContent).toBe(
        language === "ru" ? "Перейти к рабочей области" : "Skip to workspace",
      )
      expect(stage.getAttribute("aria-label")).toBe(
        language === "ru" ? "Рабочая область" : "Workspace",
      )
      expect(skip.getAttribute("href")).toBe("#workspace-main")
      expect(container.querySelector("a[href], button, input, select, textarea")).toBe(skip)
      expect(stage.tabIndex).toBe(-1)
      expect(container.querySelectorAll("#workspace-main")).toHaveLength(1)
      const originalHash = window.location.hash
      const project = element(".project-item.is-active")
      const focus = vi.spyOn(stage, "focus")
      vi.mocked(api.saveWorkspaceSelection).mockClear()
      invokeMock.mockClear()
      act(() => skip.focus())
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      })
      await act(async () => skip.dispatchEvent(click))
      expect(click.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(stage)
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(window.location.hash).toBe(originalHash)
      expect(element(".project-item.is-active")).toBe(project)
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
      expect(invokeMock).not.toHaveBeenCalled()
    },
  )

  it("clears all history filters from zero results and returns focus to search", async () => {
    const alpha = {
      ...bootstrap.sessions[0],
      title: "History Alpha",
      model: "alpha/model",
      updatedAt: Date.now(),
    }
    const bravo = {
      ...alpha,
      id: "session-2",
      title: "History Bravo",
      model: "bravo/model",
      filePath: "C:/fixture/sessions/session-2.jsonl",
    }
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      runtime: { ...bootstrap.runtime, language: "en" },
      settings: {
        ...bootstrap.settings,
        language: "en",
        railMode: "expanded",
        lastWorkspace: alpha.cwd,
      },
      sessions: [alpha, bravo],
    })
    await act(async () => root.render(<App />))
    const search = element<HTMLInputElement>('input[placeholder="Search sessions"]')
    const model = element<HTMLSelectElement>(".session-model-filter select")
    const date = element<HTMLSelectElement>(".session-date-filter select")
    expect(container.querySelector(".reset-session-filters")).toBeNull()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "Bravo",
      )
      search.dispatchEvent(new Event("input", { bubbles: true }))
      model.value = JSON.stringify(alpha.model)
      model.dispatchEvent(new Event("change", { bubbles: true }))
      date.value = "today"
      date.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(container.querySelectorAll(".session-select")).toHaveLength(0)
    const clear = element(".reset-session-filters")
    expect(clear.textContent).toBe("Clear filters")
    await act(async () => {
      clear.focus()
      clear.click()
    })
    expect(model.value).toBe("all")
    expect(date.value).toBe("all")
    expect(search.value).toBe("")
    expect(document.activeElement).toBe(search)
    expect(container.querySelectorAll(".session-select")).toHaveLength(2)
    expect(container.querySelector(".reset-session-filters")).toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("preserves combined search across auto-hide and clears filters on history selection", async () => {
    const one = { ...bootstrap.sessions[0], title: "Shared history Alpha", model: "alpha/model" }
    const two = {
      ...one,
      id: "session-2",
      title: "Shared history Bravo",
      model: "bravo/model",
      filePath: "C:/fixture/sessions/session-2.jsonl",
      updatedAt: 2,
    }
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      runtime: { ...bootstrap.runtime, language: "en" },
      settings: {
        ...bootstrap.settings,
        language: "en",
        railMode: "autoHide",
        lastWorkspace: one.cwd,
      },
      sessions: [one, two],
    })
    await act(async () => root.render(<App />))
    const openRail = () => act(() => element(".rail-open-folder").focus())
    const hits = () =>
      [...container.querySelectorAll(".session-select")]
        .map((x) => x.getAttribute("aria-label"))
        .sort()
    const model = () => element<HTMLSelectElement>(".session-model-filter select")
    const search = () => element<HTMLInputElement>('input[placeholder="Search sessions"]')
    openRail()
    expect(hits()).toEqual([one.title, two.title])
    const input = search()
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Shared history",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const selector = model()
    act(() => {
      selector.focus()
      selector.value = JSON.stringify(one.model)
      selector.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(search().value).toBe("Shared history")
    expect(model().value).toBe(JSON.stringify(one.model))
    expect(hits()).toEqual([one.title])
    const stage = element("#workspace-main")
    act(() => stage.focus())
    expect(document.activeElement).toBe(stage)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 380))
    })
    expect(container.querySelector(".session-model-filter")).toBeNull()
    openRail()
    expect(search().value).toBe("Shared history")
    expect(model().value).toBe(JSON.stringify(one.model))
    expect(hits()).toEqual([one.title])
    await act(async () => element<HTMLButtonElement>(".session-select").click())
    expect(search().value).toBe("")
    expect(model().value).toBe("all")
    expect(hits()).toEqual([one.title, two.title])
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each(["expanded", "collapsed", "autoHide"] as const)(
    "skips to an empty workspace with a %s project rail",
    async (railMode) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, railMode },
        workspaces: [],
        sessions: [],
      })
      await act(async () => root.render(<App />))
      const skip = element<HTMLAnchorElement>(".workspace-skip-link")
      await act(async () => skip.click())
      expect(document.activeElement).toBe(element("#workspace-main"))
      expect(container.querySelector(".empty-workspace")).not.toBeNull()
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
    },
  )

  describe("active tab project in the project switcher", () => {
    const alpha = "C:/fixture/Alpha"
    const beta = "C:/fixture/B/Twin"
    const gamma = "C:/fixture/C/Twin"
    const action = ".project-switcher-tab-project"
    const pick = (path: string) => element('.project-item[title*="' + path + '"]')
    const tab = (index: number) =>
      container.querySelectorAll<HTMLButtonElement>(".terminal-tab > button:first-child")[index]

    const keyEvent = (
      type: "keydown" | "keyup",
      target: HTMLElement,
      key: string,
      extra: KeyboardEventInit = {},
      asNativeFixture = true,
    ) => {
      const event = new KeyboardEvent(type, {
        key,
        code: key === "Enter" ? "Enter" : key === " " ? "Space" : "",
        bubbles: true,
        cancelable: true,
        ...extra,
      })
      if (asNativeFixture) shortcutInputFixtures.add(event)
      target.dispatchEvent(event)
      return event
    }
    const pointerEvent = (
      target: HTMLElement,
      type: string,
      extra: PointerEventInit = {},
      asNativeFixture = true,
    ) => {
      const event = new PointerEvent(type, {
        pointerId: 7,
        pointerType: "mouse",
        isPrimary: true,
        bubbles: true,
        cancelable: true,
        ...extra,
      })
      if (asNativeFixture) shortcutInputFixtures.add(event)
      target.dispatchEvent(event)
      return event
    }
    const press = (target: HTMLElement, key: string, extra?: KeyboardEventInit) =>
      keyEvent("keydown", target, key, extra)
    const release = (target: HTMLElement, key: string, extra?: KeyboardEventInit) =>
      keyEvent("keyup", target, key, extra)
    const clickAction = (target: HTMLElement, method: "click" | "Space") => {
      if (method === "Space") {
        expect(press(target, " ").defaultPrevented).toBe(false)
        expect(release(target, " ").defaultPrevented).toBe(false)
        // jsdom does not dispatch the native button click on Space keyup.
      }
      target.click()
    }
    const changeQuery = (input: HTMLInputElement, text: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    }
    const openSwitcher = async () => {
      await act(async () => element(".project-switcher-trigger").click())
      return element<HTMLInputElement>(".project-switcher input")
    }

    async function prepare({
      language = "ru",
      betaPath = beta,
      betaName = "Twin",
      cwd = betaPath === beta ? "C:\\fixture\\B\\Twin" : betaPath,
      readyBeta = true,
    }: {
      language?: BootstrapPayload["settings"]["language"]
      betaPath?: string
      betaName?: string
      cwd?: string
      readyBeta?: boolean
    } = {}) {
      const data = workspacePayload("Alpha", "Beta", "Gamma")
      data.settings = { ...data.settings, lastWorkspace: alpha, language }
      data.workspaces = data.workspaces.map((item, index) => {
        const path = [alpha, betaPath, gamma][index]
        return {
          ...item,
          path,
          key: path.toLowerCase(),
          name: ["Alpha", betaName, "Twin"][index],
          directoryMissing: false,
          favoriteUnavailable: false,
        }
      })
      data.sessions = data.sessions.map((session, index) => ({
        ...session,
        cwd: data.workspaces[index].path,
        projectKey: data.workspaces[index].key,
      }))
      vi.mocked(api.bootstrap).mockResolvedValue(data)
      vi.mocked(api.startTerminal)
        .mockResolvedValueOnce({ ...started, terminalId: "tab-beta", cwd })
        .mockResolvedValueOnce({
          ...started,
          terminalId: "tab-gamma",
          processId: 102,
          cwd: gamma,
        })
      await act(async () => root.render(<App />))
      await act(async () => pick(betaPath).click())
      await act(async () => element(".workspace-new").click())
      if (readyBeta) await act(async () => terminalReady.get("tab-beta")!("tab-beta"))
      await act(async () => pick(gamma).click())
      await act(async () => element(".new-tab-button").click())
      await act(async () => terminalReady.get("tab-gamma")!("tab-gamma"))
      await act(async () => pick(alpha).click())
      await act(async () => tab(0).click())
      expect(element('[data-terminal-id="tab-beta"]').dataset.active).toBe("true")
      expect(element(".project-item.is-active").title).toContain(alpha)
      return data
    }

    const applySnapshot = async (data: BootstrapPayload) => {
      vi.mocked(api.bootstrap).mockResolvedValue(data)
      const receive = vi
        .mocked(listen)
        .mock.calls.find(
          ([name]) => name === "single-instance",
        )![1] as EventCallback<SingleInstanceEvent>
      await act(async () =>
        receive({ event: "single-instance", id: 33, payload: { workspace: null, error: null } }),
      )
    }

    it.each(["rail", "switcher"])(
      "finds a pasted quoted Windows folder in the %s, then selects the stored project path",
      async (surface) => {
        await prepare()
        const input =
          surface === "rail"
            ? element<HTMLInputElement>(".project-search input")
            : await openSwitcher()
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => changeQuery(input, String.raw`"C:\fixture\C\Twin\"`))
        const choices = [
          ...container.querySelectorAll<HTMLButtonElement>(
            surface === "rail" ? ".project-item" : ".project-switcher-result",
          ),
        ]
        expect(choices.map((choice) => choice.querySelector("small")?.textContent)).toEqual([gamma])
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (surface === "rail") choices[0].click()
          else press(input, "Enter")
        })
        expect(element(".project-item.is-active").title).toContain(gamma)
        expect(save).toHaveBeenCalledExactlyOnceWith(gamma)
        expect(api.startTerminal).toHaveBeenCalledTimes(2)
      },
    )

    it.each(["rail", "switcher"])(
      "does not select a Unicode lookalike for a quoted path in the %s",
      async (surface) => {
        const stored = "D:/Work/Cafe\u0301/"
        await prepare({ betaPath: stored })
        const input =
          surface === "rail"
            ? element<HTMLInputElement>(".project-search input")
            : await openSwitcher()
        const selector = surface === "rail" ? ".project-item" : ".project-switcher-result"
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => changeQuery(input, '"D:/Work/Café/"'))
        if (surface === "switcher") await act(async () => press(input, "Enter"))
        expect(save).not.toHaveBeenCalled()
        expect(container.querySelector(selector)).toBeNull()
        await act(async () => changeQuery(input, '"d:/work/Cafe\u0301"'))
        if (surface === "switcher") await act(async () => press(input, "Enter"))
        expect(save).not.toHaveBeenCalled()
        expect(container.querySelector(selector)).toBeNull()
        // Drive letter case and a trailing separator do not change the folder.
        await act(async () => changeQuery(input, '"d:/Work/Cafe\u0301"'))
        const rows = [...container.querySelectorAll<HTMLButtonElement>(selector)]
        expect(rows.map((row) => row.querySelector("small")?.textContent)).toEqual([stored])
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (surface === "rail") rows[0].click()
          else press(input, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(stored)
        expect(api.startTerminal).toHaveBeenCalledTimes(2)
      },
    )

    it.each([
      ["ru", "Открыть проект активной вкладки: Twin"],
      ["en", "Open the active tab’s project: Twin"],
      ["zh", "打开当前标签页的项目：Twin"],
    ] as const)(
      "adds one separate exact-project command without changing search or focus in %s",
      async (language, label) => {
        await prepare({ language })
        const toolbar = element(".terminal-tabs").outerHTML
        const pane = element('[data-terminal-id="tab-beta"]')
        const input = await openSwitcher()
        const open = element(action)
        expect(open.closest(".project-switcher-results")).toBeNull()
        if (!open.closest(".project-switcher")) throw new Error("Missing dialog action")
        const controls = Array.from(
          open.closest(".project-switcher")!.querySelectorAll("button,input"),
        )
        expect(controls[controls.indexOf(input) - 1]).toBe(open)
        expect(open.getAttribute("aria-label")).toBe(label + " (" + beta + ")")
        expect(open.textContent).toContain(beta)
        expect(open.title).toBe(label + " (" + beta + ")")
        expect(document.activeElement).toBe(input)
        // Interior traversal stays with the WebView: Shift+Tab reaches the
        // preceding action and Tab from that action goes back to search.
        // jsdom does not execute the browser's default focus navigation.
        expect(press(input, "Tab", { shiftKey: true }).defaultPrevented).toBe(false)
        open.focus()
        expect(press(open, "Tab").defaultPrevented).toBe(false)
        input.focus()
        expect(element(".terminal-tabs").outerHTML).toBe(toolbar)
        const results = [...container.querySelectorAll(".project-switcher-result")]
        expect(results.map((result) => result.querySelector("small")?.textContent)).toEqual([
          alpha,
          beta,
          gamma,
        ])
        expect(results[0].getAttribute("aria-current")).toBe("true")
        await act(async () => press(input, "ArrowDown"))
        expect(document.activeElement).toBe(results[0])
        await act(async () => press(results[0] as HTMLElement, "ArrowUp"))
        expect(document.activeElement).toBe(input)
        await act(async () => press(input, "Enter"))
        expect(container.querySelector(".project-switcher")).not.toBeNull()
        await act(async () => changeQuery(input, gamma))
        expect(container.querySelectorAll(".project-switcher-result")).toHaveLength(1)
        await act(async () => press(input, "Enter", { isComposing: true }))
        expect(container.querySelector(".project-switcher")).not.toBeNull()
        await act(async () => press(input, "Enter"))
        expect(container.querySelector(".project-switcher")).toBeNull()
        expect(element(".project-item.is-active").title).toContain(gamma)
        expect(document.activeElement).toBe(element(".project-switcher-trigger"))
        expect(element('[data-terminal-id="tab-beta"]')).toBe(pane)
        expect(api.startTerminal).toHaveBeenCalledTimes(2)
      },
    )

    it.each(["click", "Enter", "Space"] as const)(
      "opens only the terminal's exact project by %s without replacing or writing to either terminal",
      async (method) => {
        await prepare()
        const pane = element('[data-terminal-id="tab-beta"]')
        const other = element('[data-terminal-id="tab-gamma"]')
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        if (method === "Enter") {
          await act(async () => {
            press(open, "Enter", { repeat: true })
            press(open, "Enter", { isComposing: true })
            press(open, "Enter", { keyCode: 229 } as KeyboardEventInit)
            press(open, "Enter", { ctrlKey: true })
          })
          expect(document.activeElement).toBe(open)
          expect(container.querySelector(".project-switcher")).not.toBeNull()
          expect(save).not.toHaveBeenCalled()
          await act(async () => {
            expect(press(open, "Enter").defaultPrevented).toBe(true)
            press(open, "Enter", { repeat: true })
            release(open, "Enter", { code: "NumpadEnter", location: 3 })
          })
          expect(document.activeElement).toBe(open)
          expect(element(".project-item.is-active").title).toContain(alpha)
          expect(save).not.toHaveBeenCalled()
          await act(async () => expect(release(open, "Enter").defaultPrevented).toBe(true))
        } else {
          await act(async () => clickAction(open, method))
        }
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
        expect(element(".project-item.is-active").title).toContain(beta)
        expect(element(".workspace-home h1").textContent).toBe("Twin")
        const main = element("#workspace-main")
        expect(document.activeElement).toBe(main)
        if (method === "Enter")
          expect(press(main, "Enter", { repeat: true }).defaultPrevented).toBe(false)
        expect(pane.dataset.active).toBe("false")
        expect(other.dataset.active).toBe("false")
        expect(container.querySelector(action)).toBeNull()
        expect(api.startTerminal).toHaveBeenCalledTimes(2)
        expect(
          invokeMock.mock.calls.filter(([name]) =>
            [
              "write_terminal",
              "write_terminal_binary",
              "close_terminal",
              "close_saved_terminal",
            ].includes(name),
          ),
        ).toEqual([])
        await act(async () => tab(0).click())
        expect(element('[data-terminal-id="tab-beta"]')).toBe(pane)
        expect(element('[data-terminal-id="tab-gamma"]')).toBe(other)
        expect(pane.dataset.active).toBe("true")
        const sameProjectInput = await openSwitcher()
        expect(container.querySelector(action)).toBeNull()
        await act(async () => press(sameProjectInput, "Escape"))
        expect(document.activeElement).toBe(element(".project-switcher-trigger"))
      },
    )

    it.each(["focus departure", "dismissal", "changed snapshot"] as const)(
      "cancels the new command's pending Enter on %s",
      async (edge) => {
        const data = await prepare()
        const input = await openSwitcher()
        const command = element(action)
        await act(async () => command.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => press(command, "Enter"))
        expect(save).not.toHaveBeenCalled()
        if (edge === "focus departure") {
          await act(async () => input.focus())
          await act(async () => command.focus())
        } else if (edge === "dismissal") {
          await act(async () => press(command, "Escape"))
        } else {
          const workspaces = data.workspaces.map((item) =>
            item.path === beta ? { ...item, name: "Twin renamed" } : item,
          )
          await applySnapshot({ ...data, workspaces })
          expect(element(action)).toBe(command)
          expect(command.title).toContain("Twin renamed")
        }
        await act(async () => release(command, "Enter"))
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        expect(api.startTerminal).toHaveBeenCalledTimes(2)
      },
    )

    it("cancels on window blur and recovers after a missed release and a fresh tap", async () => {
      await prepare()
      await openSwitcher()
      const command = element(action)
      await act(async () => command.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => press(command, "Enter"))
      expect(save).not.toHaveBeenCalled()
      await act(async () => window.dispatchEvent(new FocusEvent("blur")))
      await act(async () => window.dispatchEvent(new FocusEvent("focus")))
      expect(element(".project-item.is-active").title).toContain(alpha)
      // No release reached Desktop. A click or apparent repeat cannot commit.
      await act(async () => {
        command.click()
        press(command, "Enter", { repeat: true })
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => expect(release(command, "Enter").defaultPrevented).toBe(true))
      expect(save).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(command)
      await act(async () => press(command, "Enter"))
      expect(save).not.toHaveBeenCalled()
      await act(async () => release(command, "Enter"))
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      expect(document.activeElement).toBe(element("#workspace-main"))
    })

    it("does not revive a dismissed Enter intent in a chooser reopened before release", async () => {
      await prepare()
      await openSwitcher()
      const old = element(action)
      await act(async () => old.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => press(old, "Enter"))
      expect(save).not.toHaveBeenCalled()
      await act(async () => press(old, "Escape"))
      expect(old.isConnected).toBe(false)
      const search = await openSwitcher()
      expect(document.activeElement).toBe(search)
      const command = element(action)
      await act(async () => {
        command.focus()
        press(command, "Unidentified", { code: "Enter", repeat: true })
        command.click()
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => release(command, "Enter"))
      expect(save).not.toHaveBeenCalled()
      expect(container.querySelector(".project-switcher")).not.toBeNull()
      await act(async () => command.click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it.each(["click", "Space"] as const)(
      "does not let %s commit the new command while its Enter is owned",
      async (method) => {
        await prepare()
        await openSwitcher()
        const command = element(action)
        await act(async () => command.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => press(command, "Enter"))
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (method === "Space") {
            expect(press(command, " ").defaultPrevented).toBe(true)
            expect(release(command, " ").defaultPrevented).toBe(true)
          }
          command.click()
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => release(command, "Enter"))
        expect(save).not.toHaveBeenCalled()
        await act(async () => clickAction(command, method))
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it.each([
      ["Enter", "NumpadEnter", "Enter", false, true],
      ["NumpadEnter", "Enter", "Enter", false, true],
      ["Enter", "NumpadEnter", "Enter", false, false],
      ["Enter", "NumpadEnter", "Unidentified", true, true],
      ["Enter", "NumpadEnter", "Unidentified", false, true],
    ] as const)(
      "cancels overlapping %s and %s (%s, repeat=%s, release initiating key first=%s)",
      async (first, second, label, repeat, releaseFirst) => {
        await prepare()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        const physical = (code: string) => ({ code, location: code === "NumpadEnter" ? 3 : 0 })
        const released = releaseFirst ? [first, second] : [second, first]
        await act(async () => {
          press(open, "Enter", physical(first))
          press(open, label, { ...physical(second), repeat, keyCode: 13 })
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => release(open, "Enter", physical(released[0])))
        expect(save).not.toHaveBeenCalled()
        await act(async () => open.click())
        expect(save).not.toHaveBeenCalled()
        await act(async () => release(open, "Enter", physical(released[1])))
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        await act(async () => {
          press(open, "Enter", physical(first))
          release(open, "Enter", physical(first))
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it.each([
      ["Enter", 0, "pointer"],
      ["NumpadEnter", 3, "Space"],
      ["Unidentified", 3, "logical Enter"],
      ["", 0, "pointer"],
    ] as const)(
      "records but never arms fresh Unidentified code=%s location=%s before %s",
      async (code, location, gesture) => {
        await prepare()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        const alias = { code, location, keyCode: 13 }
        await act(async () => {
          expect(press(open, "Unidentified", alias).defaultPrevented).toBe(true)
          if (gesture === "pointer") open.click()
          if (gesture === "Space") {
            expect(press(open, " ").defaultPrevented).toBe(true)
            expect(release(open, " ").defaultPrevented).toBe(true)
          }
          if (gesture === "logical Enter") {
            press(open, "Enter")
            release(open, "Enter")
          }
        })
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        await act(async () => release(open, "Unidentified", alias))
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it.each(["pointer", "Space"] as const)(
      "cancels a mixed %s gesture even when Enter is released first",
      async (gesture) => {
        await prepare()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        const pointer = (kind: "pointerdown" | "pointerup") =>
          pointerEvent(open, kind, { button: 0, buttons: kind === "pointerdown" ? 1 : 0 })
        const click = () =>
          open.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
          )
        await act(async () => {
          press(open, "Enter")
          if (gesture === "pointer") pointer("pointerdown")
          else expect(press(open, " ").defaultPrevented).toBe(true)
          release(open, "Enter")
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (gesture === "pointer") {
            pointer("pointerup")
            click()
          } else expect(release(open, " ").defaultPrevented).toBe(true)
        })
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        await act(async () => {
          if (gesture === "pointer") {
            pointer("pointerdown")
            pointer("pointerup")
            click()
          } else clickAction(open, "Space")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it.each(["pointer", "Space"] as const)(
      "does not arm Enter during an already-started %s gesture",
      async (gesture) => {
        await prepare()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        const pointer = (kind: "pointerdown" | "pointerup") =>
          pointerEvent(open, kind, { button: 0, buttons: kind === "pointerdown" ? 1 : 0 })
        await act(async () => {
          if (gesture === "pointer") pointer("pointerdown")
          else expect(press(open, " ").defaultPrevented).toBe(false)
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (gesture === "pointer") {
            pointer("pointerup")
            open.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
          } else expect(release(open, " ").defaultPrevented).toBe(true)
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it.each(["removed action", "search", "result", "close"] as const)(
      "does not retarget the shortcut's held Enter after focus moves (%s)",
      async (edge) => {
        const data = await prepare()
        const search = await openSwitcher()
        await act(async () => changeQuery(search, gamma))
        expect(container.querySelectorAll(".project-switcher-result")).toHaveLength(1)
        const command = element(action)
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => {
          command.focus()
          press(command, "Enter")
        })
        let target: HTMLElement = search
        if (edge === "removed action") {
          await applySnapshot({
            ...data,
            workspaces: data.workspaces.map((item) =>
              item.path === beta ? { ...item, directoryMissing: true } : item,
            ),
          })
          expect(command.isConnected).toBe(false)
        } else {
          if (edge === "result") target = element(".project-switcher-result")
          if (edge === "close") target = element(".project-switcher .icon-button")
          await act(async () => target.focus())
        }
        expect(document.activeElement).toBe(target)
        await act(async () => {
          expect(press(target, "Enter", { repeat: true }).defaultPrevented).toBe(true)
          // A non-cancelable DOM event must not reach the selection handlers either.
          keyEvent("keydown", target, "Enter", { repeat: true, cancelable: false }, false)
        })
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        expect(element('[data-terminal-id="tab-beta"]').dataset.active).toBe("true")
        expect(document.activeElement).toBe(target)
        await act(async () => release(target, "Enter"))
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          search.focus()
          press(search, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(gamma)
      },
    )

    it("keeps a retargeted keypad alias blocked until its own trusted release", async () => {
      await prepare()
      const search = await openSwitcher()
      const command = element(action)
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      const keypad = { code: "NumpadEnter", location: 3 }
      await act(async () => changeQuery(search, gamma))
      await act(async () => {
        command.focus()
        press(command, "Enter", keypad)
        search.focus()
        release(search, "Enter")
        keyEvent("keyup", search, "Enter", keypad, false)
        press(search, "Unidentified", { code: "", location: 3, keyCode: 13, repeat: true })
      })
      expect(save).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(search)
      await act(async () => release(search, "Enter", keypad))
      expect(save).not.toHaveBeenCalled()
      // The chooser normally accepts a repeat on a single result. Don't filter it globally.
      await act(async () => press(search, "Enter", { ...keypad, repeat: true }))
      expect(save).toHaveBeenCalledExactlyOnceWith(gamma)
    })

    it.each(["other key", "fresh press"] as const)(
      "keeps ordinary Enter selection after focus moves to search (%s)",
      async (edge) => {
        await prepare()
        const search = await openSwitcher()
        const command = element(action)
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => changeQuery(search, gamma))
        await act(async () => {
          command.focus()
          press(command, "Enter")
          search.focus()
          expect(press(search, "a", { code: "Enter", repeat: true }).defaultPrevented).toBe(false)
          for (const ime of [{ isComposing: true }, { keyCode: 229 }])
            expect(press(search, "Enter", { repeat: true, ...ime }).defaultPrevented).toBe(false)
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (edge === "other key")
            press(search, "Enter", { code: "NumpadEnter", location: 3, repeat: true })
          else press(search, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(gamma)
      },
    )

    it("does not revive a held shortcut when it disappears and returns in the same chooser", async () => {
      const data = await prepare()
      const search = await openSwitcher()
      const old = element(action)
      await act(async () => old.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => press(old, "Enter"))
      await applySnapshot({
        ...data,
        workspaces: data.workspaces.map((item) =>
          item.path === beta ? { ...item, directoryMissing: true } : item,
        ),
      })
      expect(old.isConnected).toBe(false)
      expect(document.activeElement).toBe(search)
      await applySnapshot(data)
      const open = element(action)
      expect(open).not.toBe(old)
      await act(async () => open.click())
      expect(save).not.toHaveBeenCalled()
      // The release on another control clears ownership without taking over that control.
      await act(async () => expect(release(search, "Enter").defaultPrevented).toBe(false))
      expect(save).not.toHaveBeenCalled()
      await act(async () => open.click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("does not transform remapped keys or React's legacy Enter normalization into a command", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        for (const key of ["a", "Dead", "ArrowDown"]) {
          expect(press(open, key, { code: "Enter" }).defaultPrevented).toBe(false)
          expect(release(open, key, { code: "Enter" }).defaultPrevented).toBe(false)
        }
        const unrelated = { code: "KeyA", keyCode: 13 }
        expect(press(open, "Unidentified", unrelated).defaultPrevented).toBe(false)
        expect(release(open, "Unidentified", unrelated).defaultPrevented).toBe(false)
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => {
        expect(press(open, "Enter", { code: "KeyA" }).defaultPrevented).toBe(true)
        expect(release(open, "a", { code: "KeyA" }).defaultPrevented).toBe(false)
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => {
        press(open, "Enter", { code: "KeyA" })
        release(open, "Enter", { code: "KeyA" })
      })
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("does not confuse a remapped Enter release with a different held Space", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, " ")
        press(open, "Enter")
        expect(release(open, " ", { code: "Enter" }).defaultPrevented).toBe(false)
        expect(release(open, " ").defaultPrevented).toBe(true)
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => open.click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("does not commit when a held physical Enter starts reporting a non-Enter label", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, "Enter")
        expect(press(open, "a", { code: "Enter", repeat: true }).defaultPrevented).toBe(false)
        release(open, "Enter")
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => open.click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("cancels Enter when composition starts and leaves plain input usable afterwards", async () => {
      await prepare()
      const search = await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, "Enter")
        open.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
        open.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
        release(open, "Enter")
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => {
        search.focus()
        changeQuery(search, gamma)
        press(search, "Enter")
      })
      expect(save).toHaveBeenCalledExactlyOnceWith(gamma)
    })

    it("recovers from a lost outside release on a truly fresh nonrepeated Enter", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, "Enter")
        window.dispatchEvent(new FocusEvent("blur"))
        window.dispatchEvent(new FocusEvent("focus"))
        press(open, "Enter", { repeat: true })
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => press(open, "Enter"))
      expect(save).not.toHaveBeenCalled()
      await act(async () => release(open, "Enter"))
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("uses the same physical position when the engine omits its Enter code on repeat and release", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, "Enter", { code: "NumpadEnter", location: 3 })
        const ambiguous = { code: "", keyCode: 13, location: 3 }
        expect(press(open, "Unidentified", { ...ambiguous, repeat: true }).defaultPrevented).toBe(
          true,
        )
        release(open, "Unidentified", { ...ambiguous, location: 0 })
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => release(open, "Unidentified", { code: "", keyCode: 13, location: 3 }))
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("does not arm when a plain Enter down is only a dispatched DOM event", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        const synthetic = keyEvent("keydown", open, "Enter", {}, false)
        expect(synthetic.isTrusted).toBe(false)
        release(open, "Enter")
      })
      expect(save).not.toHaveBeenCalled()
      expect(element(".project-item.is-active").title).toContain(alpha)
      await act(async () => {
        press(open, "Enter")
        release(open, "Enter")
      })
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("does not let a dispatched matching keyup navigate or release the held Enter", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, "Enter")
        const synthetic = keyEvent("keyup", open, "Enter", {}, false)
        expect(synthetic.isTrusted).toBe(false)
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => open.click())
      expect(save).not.toHaveBeenCalled()
      await act(async () => release(open, "Enter"))
      expect(save).not.toHaveBeenCalled()
      await act(async () => open.click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("keeps a valid intent through an unobserved synthetic keyup", async () => {
      await prepare()
      await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        press(open, "Enter")
        keyEvent("keyup", open, "Enter", { code: "Unidentified", keyCode: 13 }, false)
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => release(open, "Enter"))
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it.each(["away-up", "return-clear", "window-blur"] as const)(
      "keeps the physical pointer hold through leave/return and recovers after %s",
      async (ending) => {
        await prepare()
        const search = await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => {
          pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
          pointerEvent(open, "pointerout", { buttons: 1, relatedTarget: search })
          if (ending === "window-blur") {
            window.dispatchEvent(new FocusEvent("blur"))
            window.dispatchEvent(new FocusEvent("focus"))
          }
          pointerEvent(open, "pointerover", { buttons: 1, relatedTarget: search })
          pointerEvent(open, "pointermove", { buttons: 1 })
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        await act(async () => {
          if (ending === "away-up") pointerEvent(search, "pointerup", { buttons: 0 })
          else pointerEvent(open, "pointermove", { buttons: 0 })
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it("does not mistake a pointer boundary event for a release", async () => {
      await prepare()
      const search = await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
        pointerEvent(open, "pointerout", { buttons: 1, relatedTarget: search })
        pointerEvent(search, "pointerout", { buttons: 0, relatedTarget: open })
        press(open, "Enter")
        release(open, "Enter")
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => {
        pointerEvent(open, "pointermove", { buttons: 0 })
        press(open, "Enter")
        release(open, "Enter")
      })
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("does not settle a real pointer hold on an untrusted release or button state", async () => {
      await prepare()
      const search = await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
        pointerEvent(search, "pointerup", { buttons: 0 }, false)
        pointerEvent(open, "pointermove", { buttons: 0 }, false)
        press(open, "Enter")
        release(open, "Enter")
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => pointerEvent(search, "pointercancel", { buttons: 0 }))
      await act(async () => clickAction(open, "Space"))
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it("allows a new pointer click after the mixed held gesture ended off the button", async () => {
      await prepare()
      const search = await openSwitcher()
      const open = element(action)
      await act(async () => open.focus())
      const save = vi.mocked(api.saveWorkspaceSelection)
      save.mockClear()
      await act(async () => {
        pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
        press(open, "Enter")
        pointerEvent(open, "pointerout", { relatedTarget: search, buttons: 1 })
        pointerEvent(search, "pointerup", { buttons: 0 })
        release(open, "Enter")
      })
      expect(save).not.toHaveBeenCalled()
      await act(async () => {
        pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
        pointerEvent(open, "pointerup", { buttons: 0 })
        open.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }))
      })
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
    })

    it.each(["dispatched", "other touch"] as const)(
      "does not let a denied %s click clear another held pointer",
      async (kind) => {
        await prepare()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => {
          pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
          press(open, "Enter")
          if (kind === "other touch") {
            const touch = { pointerId: 8, pointerType: "touch", isPrimary: true }
            pointerEvent(open, "pointerdown", { ...touch, button: 0, buttons: 1 })
            pointerEvent(open, "pointerup", { ...touch, buttons: 0 })
          }
          const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })
          if (kind === "other touch") shortcutInputFixtures.add(click)
          open.dispatchEvent(click)
          release(open, "Enter")
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          // No native signal released the first mouse pointer. A second tap is
          // therefore still a mixed gesture, even if the click looked physical.
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).not.toHaveBeenCalled()
        expect(element(".project-item.is-active").title).toContain(alpha)
        await act(async () => {
          pointerEvent(open, "pointerup", { buttons: 0 })
          press(open, "Enter")
          release(open, "Enter")
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it.each(["mouse", "touch", "detail zero"] as const)(
      "accepts ordinary %s activation after the prior mixed pointer has ended",
      async (kind) => {
        await prepare()
        await openSwitcher()
        const open = element(action)
        await act(async () => open.focus())
        const save = vi.mocked(api.saveWorkspaceSelection)
        save.mockClear()
        await act(async () => {
          pointerEvent(open, "pointerdown", { button: 0, buttons: 1 })
          press(open, "Enter")
          pointerEvent(open, "pointerup", { buttons: 0 })
          release(open, "Enter")
        })
        expect(save).not.toHaveBeenCalled()
        await act(async () => {
          if (kind === "detail zero") open.click()
          else {
            const pointer = { pointerId: kind === "mouse" ? 7 : 8, pointerType: kind }
            pointerEvent(open, "pointerdown", { ...pointer, button: 0, buttons: 1 })
            pointerEvent(open, "pointerup", { ...pointer, buttons: 0 })
            open.dispatchEvent(
              new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
            )
          }
        })
        expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      },
    )

    it("exposes the full name and path of a long project via the accessible name and tooltip", async () => {
      const betaName = "A".repeat(250)
      const betaPath = "C:/fixture/" + "parent/".repeat(45) + "Twin"
      await prepare({ language: "en", betaName, betaPath })
      await openSwitcher()
      const open = element(action)
      const label = "Open the active tab’s project: " + betaName + " (" + betaPath + ")"
      expect(open.getAttribute("aria-label")).toBe(label)
      expect(open.title).toBe(label)
      expect(open.querySelector("small")?.textContent).toBe(betaPath)
      await act(async () => open.click())
      expect(element(".project-item.is-active").title).toContain(betaPath)
    })

    it("leaves ordinary Overview and + on the separately selected project", async () => {
      await prepare()
      await act(async () => element(".workspace-overview-button").click())
      expect(element(".workspace-home h1").textContent).toBe("Alpha")
      await act(async () => tab(0).click())
      const input = await openSwitcher()
      expect(element(action).title).toContain(beta)
      await act(async () => press(input, "Escape"))
      vi.mocked(api.startTerminal).mockResolvedValueOnce({
        ...started,
        terminalId: "new-alpha",
        cwd: alpha,
      })
      await act(async () => element(".new-tab-button").click())
      expect(vi.mocked(api.startTerminal).mock.lastCall?.[0]).toBe(alpha)
    })

    it.each(["tab", "workspace", "dismissal"] as const)(
      "refuses a stale action after newer %s intent before React commits it",
      async (intent) => {
        await prepare()
        const input = await openSwitcher()
        const old = element(action)
        await act(async () => old.focus())
        vi.mocked(api.saveWorkspaceSelection).mockClear()
        act(() => {
          if (intent === "tab") tab(1).click()
          if (intent === "workspace") pick(gamma).click()
          if (intent === "dismissal") press(old, "Escape")
          old.click()
        })
        expect(old.isConnected).toBe(false)
        expect(container.querySelector(action)).toBeNull()
        expect(element(".project-item.is-active").title).toContain(
          intent === "workspace" ? gamma : alpha,
        )
        expect(vi.mocked(api.saveWorkspaceSelection).mock.calls).not.toContainEqual([beta])
        expect(api.startTerminal).toHaveBeenCalledTimes(2)
        if (intent === "tab") {
          expect(document.activeElement).toBe(input)
          expect(element('[data-terminal-id="tab-gamma"]').dataset.active).toBe("true")
          await act(async () => tab(0).click())
          expect(container.querySelector(action)).toBeNull()
        }
      },
    )

    it("keeps the offered project through a refresh that leaves its exact identity unchanged", async () => {
      const data = await prepare()
      await openSwitcher()
      const open = element(action)
      open.focus()
      const workspaces = data.workspaces.map((item) =>
        item.path === beta ? { ...item, name: "Twin renamed" } : item,
      )
      await applySnapshot({ ...data, workspaces })
      expect(element(action)).toBe(open)
      expect(document.activeElement).toBe(open)
      expect(open.title).toContain("Twin renamed (" + beta + ")")
      await act(async () => open.click())
      expect(element(".workspace-home h1").textContent).toBe("Twin renamed")
    })

    it.each(["missing", "offline", "hidden", "case collision", "unready"] as const)(
      "removes a focused command when the next snapshot makes its exact project %s",
      async (reason) => {
        const data = await prepare()
        const input = await openSwitcher()
        const open = element(action)
        open.focus()
        const settings =
          reason === "hidden" ? { ...data.settings, hiddenWorkspaces: [beta] } : data.settings
        const workspaces = data.workspaces.flatMap((item) => {
          if (item.path !== beta) return [item]
          if (reason === "hidden") return []
          return [
            {
              ...item,
              path: reason === "case collision" ? beta.toLowerCase() : item.path,
              directoryMissing: reason === "unready" ? undefined : reason === "missing",
              favoriteUnavailable: reason === "offline",
            },
          ]
        })
        await applySnapshot({ ...data, settings, workspaces })
        expect(open.isConnected).toBe(false)
        expect(document.activeElement).toBe(input)
        expect(container.querySelector(action)).toBeNull()
        expect(element(".project-item.is-active").title).toContain(alpha)
        expect(element('[data-terminal-id="tab-beta"]').dataset.active).toBe("true")
      },
    )

    it.each([{ cwd: "C:\\fixture\\B\\twin" }, { readyBeta: false }])(
      "does not offer an unready or case-folded-only terminal (%j)",
      async (options) => {
        await prepare(options)
        await openSwitcher()
        expect(container.querySelector(action)).toBeNull()
        expect(container.querySelectorAll(".project-switcher-result")).toHaveLength(3)
      },
    )

    it("keeps the existing choice-save order when another project is chosen during the disk write", async () => {
      await prepare()
      const save = vi.mocked(api.saveWorkspaceSelection)
      const held = deferred<void>()
      save.mockClear().mockReturnValueOnce(held.promise)
      await openSwitcher()
      await act(async () => element(action).click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      await act(async () => pick(gamma).click())
      expect(save).toHaveBeenCalledExactlyOnceWith(beta)
      expect(element(".project-item.is-active").title).toContain(gamma)
      await act(async () => held.resolve(undefined))
      expect(save.mock.calls).toEqual([[beta], [gamma]])
      expect(element(".project-item.is-active").title).toContain(gamma)
    })
  })

  it("opens an empty project from the compact rail without launching a terminal", async () => {
    const fixture = workspacePayload("Alpha", "Beta")
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...fixture,
      workspaces: fixture.workspaces.map((project) =>
        project.key === "beta" ? { ...project, sessionCount: 0 } : project,
      ),
      sessions: fixture.sessions.filter((session) => session.projectKey !== "beta"),
      settings: { ...fixture.settings, language: "en", railMode: "collapsed" },
    })
    await act(async () => root.render(<App />))
    const trigger = element(".project-switcher-trigger")
    element(".rail-open-folder").focus()
    await act(async () => trigger.click())
    const input = element<HTMLInputElement>(".project-switcher input")
    expect(document.activeElement).toBe(input)
    expect(container.querySelectorAll(".project-switcher-result")).toHaveLength(2)
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    )
    expect(container.querySelector(".project-switcher")).not.toBeNull()
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setValue?.call(input, "C:/fixture/Beta")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(container.querySelectorAll(".project-switcher-result")).toHaveLength(1)
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    )
    expect(container.querySelector(".project-switcher")).toBeNull()
    expect(element(".topbar-context").textContent).toContain("Beta")
    expect(element("#workspace-main").textContent).toContain("Beta")
    expect(element(".project-rail").classList.contains("is-compact")).toBe(true)
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)

    await act(async () => trigger.click())
    const reopened = element<HTMLInputElement>(".project-switcher input")
    expect(reopened.value).toBe("")
    await act(async () =>
      reopened.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(document.activeElement).toBe(trigger)
  })

  it("keeps the running terminal while keyboard navigation opens another project", async () => {
    const fixture = workspacePayload("Fixture", "Other")
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...fixture,
      workspaces: [bootstrap.workspaces[0], fixture.workspaces[1]],
      sessions: [bootstrap.sessions[0], fixture.sessions[1]],
      settings: { ...fixture.settings, language: "en", railMode: "autoHide" },
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-continuation .workspace-resume").click())
    const pane = element(".terminal-pane.is-active")
    element(".terminal-tab > button").focus()
    const trigger = element(".project-switcher-trigger")
    await act(async () => trigger.click())
    const input = element<HTMLInputElement>(".project-switcher input")
    const press = async (target: HTMLElement, key: string, extra?: KeyboardEventInit) =>
      act(async () => {
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }),
        )
      })
    const resultSelector = ".project-switcher-result"
    const [first, second] = container.querySelectorAll<HTMLButtonElement>(resultSelector)
    expect(second.textContent).toContain("C:/fixture/Other")

    await press(input, "ArrowDown", { isComposing: true })
    expect(document.activeElement).toBe(input)
    await press(input, "ArrowDown", { altKey: true })
    expect(document.activeElement).toBe(input)
    await press(input, "ArrowDown")
    expect(document.activeElement).toBe(first)
    await press(first, "ArrowUp")
    expect(document.activeElement).toBe(input)
    await press(input, "ArrowDown")
    await press(first, "End")
    expect(document.activeElement).toBe(second)
    await press(second, "Home")
    expect(document.activeElement).toBe(first)
    await press(first, "ArrowDown")
    expect(document.activeElement).toBe(second)
    await press(second, "Enter", { isComposing: true })
    expect(container.querySelector(".project-switcher")).not.toBeNull()
    await press(second, "Enter")
    expect(element(".workspace-home h1").textContent).toBe("Other")
    expect(document.activeElement).toBe(trigger)
    expect(element(".terminal-pane")).toBe(pane)
    expect(container.querySelector(".terminal-pane.is-active")).toBeNull()
    expect(invokeMock.mock.calls.some(([command]) => command === "close_terminal")).toBe(false)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    await act(async () => element(".terminal-tab > button").click())
    expect(element(".terminal-pane.is-active")).toBe(pane)
  })

  it.each([
    ["expanded", "ru", ".project-actions button:first-child"],
    ["expanded", "ru", ".project-remove"],
    ["expanded", "en", ".project-actions button:first-child"],
    ["expanded", "en", ".project-remove"],
    ["autoHide", "ru", ".project-actions button:first-child"],
    ["autoHide", "ru", ".project-remove"],
    ["autoHide", "en", ".project-actions button:first-child"],
    ["autoHide", "en", ".project-remove"],
    ["expanded", "ru", ".project-rail-resize.is-width [role=separator]"],
    ["expanded", "en", ".project-rail-resize.is-height [role=separator]"],
    ["autoHide", "ru", ".project-rail-resize.is-height [role=separator]"],
  ] as const)(
    "keeps focus visible when collapsing %s from a rail control in %s (%s)",
    async (railMode, language, selector) => {
      const initial = {
        ...bootstrap,
        settings: { ...bootstrap.settings, railMode, language },
      }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      vi.mocked(api.saveSettingsBundle).mockResolvedValue({
        bootstrap: { ...initial, settings: { ...initial.settings, railMode: "collapsed" } },
        ompConfig: null,
      })
      await act(async () => root.render(<App />))
      act(() => element(".rail-open-folder").focus())
      const action = element(selector)
      act(() => action.focus())
      const rail = element<HTMLElement>(".project-rail")
      expect(rail.classList.contains("is-revealed")).toBe(true)
      expect(document.activeElement).toBe(action)
      const selected = element(".project-item.is-active")
      const collapse = new KeyboardEvent("keydown", {
        code: "KeyB",
        ctrlKey: language === "ru",
        metaKey: language === "en",
        bubbles: true,
        cancelable: true,
      })
      await act(async () => action.dispatchEvent(collapse))
      expect(collapse.defaultPrevented).toBe(true)
      expect(rail.classList.contains("is-compact")).toBe(true)
      expect(document.activeElement).toBe(element(".rail-open-folder"))
      expect(element(".project-item.is-active")).toBe(selected)
      expect(container.querySelector(".project-rename")).toBeNull()
      expect(confirm).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
      expect(api.removeWorkspace).not.toHaveBeenCalled()
      expect(api.startTerminal).not.toHaveBeenCalled()
      if (railMode === "expanded") {
        expect(api.saveSettingsBundle).toHaveBeenCalledExactlyOnceWith({
          update: { railMode: "collapsed" },
          ompConfig: null,
        })
      } else {
        expect(api.saveSettingsBundle).not.toHaveBeenCalled()
      }
    },
  )

  it.each([".project-item.is-active", ".rail-open-folder", ".workspace-skip-link"])(
    "does not redirect surviving focus when collapsing from %s",
    async (selector) => {
      vi.mocked(api.saveSettingsBundle).mockResolvedValue({
        bootstrap: { ...bootstrap, settings: { ...bootstrap.settings, railMode: "collapsed" } },
        ompConfig: null,
      })
      await act(async () => root.render(<App />))
      const target = element(selector)
      act(() => target.focus())
      await act(async () =>
        target.dispatchEvent(
          new KeyboardEvent("keydown", { code: "KeyB", ctrlKey: true, bubbles: true }),
        ),
      )
      expect(element(".project-rail").classList.contains("is-compact")).toBe(true)
      expect(document.activeElement).toBe(target)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("skips to the live workspace without selecting, restarting, or closing a terminal", async () => {
    await mountAndResume()
    const activeTab = element(".terminal-tab.is-active")
    vi.mocked(api.startTerminal).mockClear()
    invokeMock.mockClear()
    await act(async () => element<HTMLAnchorElement>(".workspace-skip-link").click())
    expect(document.activeElement).toBe(element("#workspace-main"))
    expect(container.querySelectorAll("#workspace-main")).toHaveLength(1)
    expect(element(".terminal-tab.is-active")).toBe(activeTab)
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.switchTerminal).not.toHaveBeenCalled()
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it("does not let a background skip link move focus out of a modal", async () => {
    await act(async () => root.render(<App />))
    const skip = element<HTMLAnchorElement>(".workspace-skip-link")
    await act(async () => element(".runtime-pill").click())
    const dialog = element<HTMLElement>('[role="dialog"][aria-modal="true"]')
    const focused = document.activeElement
    expect(dialog.contains(focused)).toBe(true)
    await act(async () => skip.click())
    expect(document.activeElement).toBe(focused)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("opens quick navigation from the shell but leaves typing and terminal keys alone", async () => {
    await act(async () => root.render(<App />))
    const button = element(".desktop-navigation-trigger")
    const field = element(".search-box input")
    const event = () =>
      new KeyboardEvent("keydown", {
        ctrlKey: true,
        shiftKey: true,
        code: "KeyP",
        bubbles: true,
        cancelable: true,
      })
    act(() => field.dispatchEvent(event()))
    expect(container.querySelector(".desktop-navigation")).toBeNull()
    const terminal = document.createElement("div")
    terminal.className = "xterm"
    container.append(terminal)
    try {
      const shortcut = event()
      act(() => terminal.dispatchEvent(shortcut))
      expect(shortcut.defaultPrevented).toBe(false)
      expect(container.querySelector(".desktop-navigation")).toBeNull()
    } finally {
      terminal.remove()
    }
    const shortcut = event()
    act(() => button.dispatchEvent(shortcut))
    expect(shortcut.defaultPrevented).toBe(true)
    const input = element(".desktop-navigation input")
    expect(document.activeElement).toBe(input)
    act(() =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          ctrlKey: true,
          code: "KeyN",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(api.startTerminal).not.toHaveBeenCalled()
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(container.querySelector(".desktop-navigation")).toBeNull()
    expect(document.activeElement).toBe(element("#workspace-main"))
    expect(open).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("hands quick navigation to current project message search without submitting or starting a tab", async () => {
    await act(async () => root.render(<App />))
    const button = element<HTMLButtonElement>(".desktop-navigation-trigger")
    button.focus()
    const activeProject = element(".project-item.is-active").getAttribute("aria-label")
    act(() =>
      button.dispatchEvent(
        new KeyboardEvent("keydown", {
          ctrlKey: true,
          shiftKey: true,
          code: "KeyP",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    const nav = element<HTMLInputElement>(".desktop-navigation input")
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      nav,
      "переписка",
    )
    act(() => nav.dispatchEvent(new Event("input", { bubbles: true })))
    const routes = container.querySelectorAll(".desktop-navigation [role=option]")
    expect(routes).toHaveLength(1)
    expect(routes[0]?.id).toMatch(/-dialogue$/)
    act(() =>
      nav.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(container.querySelector(".desktop-navigation")).toBeNull()
    const query = element<HTMLInputElement>(".project-dialogue input[type=search]")
    expect(document.activeElement).toBe(query)
    expect(query.value).toBe("")
    const held = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => query.dispatchEvent(held))
    expect(held.defaultPrevented).toBe(true)
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    expect(element(".project-item.is-active").getAttribute("aria-label")).toBe(activeProject)
    act(() =>
      query.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(container.querySelector(".project-dialogue")).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it("returns from quick-navigation message search to its actual project-control opener", async () => {
    await act(async () => root.render(<App />))
    const origin = element<HTMLButtonElement>(".project-item.is-active")
    origin.focus()
    act(() =>
      origin.dispatchEvent(
        new KeyboardEvent("keydown", {
          ctrlKey: true,
          shiftKey: true,
          code: "KeyP",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    const nav = element<HTMLInputElement>(".desktop-navigation input")
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      nav,
      "переписка",
    )
    act(() => nav.dispatchEvent(new Event("input", { bubbles: true })))
    expect(container.querySelector(".desktop-navigation [role=option]")?.id).toMatch(/-dialogue$/)
    act(() =>
      nav.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    )
    const query = element<HTMLInputElement>(".project-dialogue input[type=search]")
    expect(document.activeElement).toBe(query)
    expect(nav.isConnected).toBe(false)
    act(() =>
      query.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(container.querySelector(".project-dialogue")).toBeNull()
    expect(document.activeElement).toBe(origin)
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("does not revive the quick-navigation search opener after automatic project ABA refreshes", async () => {
    const fixture = workspacePayload("Alpha", "Beta")
    const [alpha, beta] = fixture.workspaces.map((workspace) => ({
      ...workspace,
      favorite: true,
      pinned: true,
    }))
    const initial = { ...fixture, workspaces: [alpha, beta] }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    await act(async () => root.render(<App />))
    const opener = element<HTMLButtonElement>('.project-item[aria-label^="Alpha,"]')
    expect(element(".project-item.is-active")).toBe(opener)
    opener.focus()
    act(() =>
      opener.dispatchEvent(
        new KeyboardEvent("keydown", {
          ctrlKey: true,
          shiftKey: true,
          code: "KeyP",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    const nav = element<HTMLInputElement>(".desktop-navigation input")
    const receive = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "single-instance",
      )![1] as EventCallback<SingleInstanceEvent>
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...initial,
      workspaces: [{ ...alpha, pinned: false, favoriteUnavailable: true }, beta],
    })
    await act(async () =>
      receive({ event: "single-instance", id: 1, payload: { workspace: null, error: null } }),
    )
    expect(element(".project-item.is-active").getAttribute("aria-label")).toMatch(/^Beta,/)
    expect(opener.isConnected).toBe(true)
    expect(opener.disabled).toBe(true)
    expect(element(".desktop-navigation input")).toBe(nav)
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...initial,
      workspaces: [alpha, { ...beta, pinned: false, favoriteUnavailable: true }],
    })
    await act(async () =>
      receive({ event: "single-instance", id: 2, payload: { workspace: null, error: null } }),
    )
    expect(element(".project-item.is-active")).toBe(opener)
    expect(opener.disabled).toBe(false)
    expect(element(".desktop-navigation input")).toBe(nav)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      nav,
      "переписка",
    )
    act(() => nav.dispatchEvent(new Event("input", { bubbles: true })))
    expect(container.querySelector(".desktop-navigation [role=option]")?.id).toMatch(/-dialogue$/)
    act(() =>
      nav.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    )
    const query = element<HTMLInputElement>(".project-dialogue input[type=search]")
    expect(document.activeElement).toBe(query)
    expect(nav.isConnected).toBe(false)
    act(() =>
      query.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(container.querySelector(".project-dialogue")).toBeNull()
    expect(document.activeElement).toBe(element("#workspace-main"))
    expect(document.activeElement).not.toBe(opener)
    expect(api.searchProjectDialogue).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("isolates quick navigation while project instructions have focus", async () => {
    const initial = workspacePayload("Alpha", "Beta")
    initial.workspaces = initial.workspaces.map((workspace) => ({ ...workspace, pinned: true }))
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    await act(async () => root.render(<App />))
    const instructions = element<HTMLButtonElement>(".project-instructions-button")
    const navigation = element<HTMLButtonElement>(".desktop-navigation-trigger")
    invokeMock.mockResolvedValueOnce([])
    await act(async () => instructions.click())
    const dialog = element(".project-instructions-panel")
    expect(navigation.getAttribute("aria-disabled")).toBe("true")
    act(() => navigation.click())
    for (const code of ["KeyP", "KeyN"]) {
      act(() =>
        dialog.dispatchEvent(
          new KeyboardEvent("keydown", {
            ctrlKey: true,
            shiftKey: code === "KeyP",
            code,
            bubbles: true,
            cancelable: true,
          }),
        ),
      )
    }
    expect(container.querySelector(".desktop-navigation")).toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
    act(() =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(container.querySelector(".project-instructions-panel")).toBeNull()
    expect(document.activeElement).toBe(instructions)
    expect(navigation.getAttribute("aria-disabled")).not.toBe("true")
    act(() => navigation.click())
    expect(container.querySelector(".desktop-navigation")).not.toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("restores the launcher after Settings and does not forward held Enter into an open tab", async () => {
    vi.mocked(api.startTerminal).mockResolvedValueOnce(started)
    await act(async () => root.render(<App />))
    const button = element(".desktop-navigation-trigger")
    await act(async () => button.click())
    const routes = () => [
      ...container.querySelectorAll<HTMLElement>(".desktop-navigation [role=option]"),
    ]
    const settings = routes().find((item) => item.id.endsWith("-settings"))!
    await act(async () => settings.click())
    const settingsDialog = element<HTMLElement>('[aria-modal="true"]')
    expect(settingsDialog.classList.contains("desktop-navigation")).toBe(false)
    await act(async () =>
      settingsDialog.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(container.querySelector('[aria-modal="true"]')).toBeNull()
    expect(document.activeElement).toBe(button)
    await act(async () => element(".new-session-button").click())
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    await act(async () => button.click())
    const navInput = element(".desktop-navigation input")
    await act(async () => {
      navInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    })
    await act(async () => {
      navInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const picker = element(".terminal-tab-picker input")
    await act(async () =>
      picker.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(container.querySelector(".terminal-tab-picker")).not.toBeNull()
    expect(document.activeElement).toBe(picker)
    await act(async () =>
      picker.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(container.querySelector(".terminal-tab-picker")).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  })

  it("consumes held Enter after navigation to a panel with an initially focused button", async () => {
    await act(async () => root.render(<App />))
    await act(async () => element(".desktop-navigation-trigger").click())
    const input = element<HTMLInputElement>(".desktop-navigation input")
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "память")
    act(() => input.dispatchEvent(new Event("input", { bubbles: true })))
    expect(container.querySelectorAll(".desktop-navigation [role=option]")).toHaveLength(1)
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    const button = element<HTMLButtonElement>('[aria-labelledby="resource-health-title"] button')
    expect(document.activeElement).toBe(button)
    const enter = (repeat: boolean) =>
      new KeyboardEvent("keydown", {
        key: "Enter",
        repeat,
        bubbles: true,
        cancelable: true,
      })
    const held = enter(true)
    act(() => button.dispatchEvent(held))
    expect(held.defaultPrevented).toBe(true)
    act(() => button.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true })))
    const released = enter(false)
    act(() => button.dispatchEvent(released))
    expect(released.defaultPrevented).toBe(false)
  })

  it("does not let a background skip link bypass startup recovery", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    await act(async () => root.render(<App />))
    const gate = element<HTMLElement>('[aria-labelledby="startup-workspace-title"]')
    const focused = document.activeElement
    expect(gate.contains(focused)).toBe(true)
    await act(async () => element<HTMLAnchorElement>(".workspace-skip-link").click())
    expect(document.activeElement).toBe(focused)
    expect(element(".app-shell").hasAttribute("inert")).toBe(true)
    expect(api.resolveStartupWorkspace).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("keeps an unavailable explicit launch gated without persisting the fallback", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    await act(async () => root.render(<App />))
    const gate = element('[aria-labelledby="startup-workspace-title"]')
    expect(gate.textContent).toContain(startupWarning.requestedPath)
    expect(gate.textContent).toContain(bootstrap.workspaces[0].path)
    expect(element(".app-shell").hasAttribute("inert")).toBe(true)
    expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, code: "KeyN", bubbles: true }),
      )
      element(".new-session-button").click()
    })
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("retains startup warning when folder selection is cancelled or fails", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    vi.mocked(open).mockResolvedValueOnce(null).mockResolvedValueOnce("C:/fixture/also-missing")
    vi.mocked(api.addWorkspace).mockRejectedValueOnce(new Error("Folder selection failed"))
    await act(async () => root.render(<App />))
    await act(async () => recoveryAction("choose").click())
    expect(api.addWorkspace).not.toHaveBeenCalled()
    expect(recoveryAction("continue").disabled).toBe(false)
    await act(async () => recoveryAction("choose").click())
    expect(element('[aria-labelledby="startup-workspace-title"]').textContent).toContain(
      "Folder selection failed",
    )
    expect(api.resolveStartupWorkspace).not.toHaveBeenCalled()
    expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
  })

  it("continues only after matching backend acknowledgement and never launches a terminal", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    const pending = deferred<BootstrapPayload>()
    vi.mocked(api.resolveStartupWorkspace).mockReturnValue(pending.promise)
    await act(async () => root.render(<App />))
    await act(async () => {
      recoveryAction("continue").click()
      recoveryAction("continue").click()
    })
    expect(api.resolveStartupWorkspace).toHaveBeenCalledOnce()
    expect(api.resolveStartupWorkspace).toHaveBeenCalledWith(
      startupWarning.requestedPath,
      "continue",
    )
    expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
    await act(async () => pending.resolve(bootstrap))
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
    expect(element(".app-shell").hasAttribute("inert")).toBe(false)
    expect(api.saveWorkspaceSelection).toHaveBeenCalledWith(bootstrap.workspaces[0].path)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("keeps startup recovery actionable after Continue rejects", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    vi.mocked(api.resolveStartupWorkspace).mockRejectedValue(new Error("Snapshot unavailable"))
    await act(async () => root.render(<App />))
    await act(async () => recoveryAction("continue").click())
    expect(element('[aria-labelledby="startup-workspace-title"]').textContent).toContain(
      "Snapshot unavailable",
    )
    expect(recoveryAction("choose").disabled).toBe(false)
    expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
  })

  it("retries explicitly, retains repeated failure, then selects the restored requested path", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    const restored = {
      ...bootstrap,
      workspaces: [
        ...bootstrap.workspaces,
        {
          ...bootstrap.workspaces[0],
          key: "restored",
          path: startupWarning.requestedPath,
          name: "Restored",
        },
      ],
    }
    vi.mocked(api.resolveStartupWorkspace)
      .mockResolvedValueOnce(warningPayload)
      .mockResolvedValueOnce(restored)
    await act(async () => root.render(<App />))
    await act(async () => recoveryAction("retry").click())
    expect(recoveryAction("retry").disabled).toBe(false)
    expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
    await act(async () => recoveryAction("retry").click())
    expect(api.resolveStartupWorkspace).toHaveBeenLastCalledWith(
      startupWarning.requestedPath,
      "retry",
    )
    expect(element(".project-item.is-active").textContent).toContain("Restored")
    expect(api.saveWorkspaceSelection).toHaveBeenLastCalledWith(startupWarning.requestedPath)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("a successful alternate folder resolves startup recovery without removing history", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    const next = {
      ...bootstrap,
      workspaces: [
        ...bootstrap.workspaces,
        {
          ...bootstrap.workspaces[0],
          key: "chosen",
          path: "C:/fixture/chosen",
          name: "Chosen",
        },
      ],
    }
    vi.mocked(open).mockResolvedValue("C:/fixture/chosen")
    vi.mocked(api.addWorkspace).mockResolvedValue(next)
    await act(async () => root.render(<App />))
    await act(async () => recoveryAction("choose").click())
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
    expect(projectNames()).toEqual(["Fixture", "Chosen"])
    expect(api.removeWorkspace).not.toHaveBeenCalled()
    expect(api.saveWorkspaceSelection).toHaveBeenLastCalledWith("C:/fixture/chosen")
  })

  it("does not let a delayed startup retry replace a newer second-instance workspace", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    const pending = deferred<BootstrapPayload>()
    vi.mocked(api.resolveStartupWorkspace).mockReturnValue(pending.promise)
    const newer = {
      ...bootstrap,
      workspaces: [
        ...bootstrap.workspaces,
        {
          ...bootstrap.workspaces[0],
          key: "newer",
          path: "C:/fixture/newer",
          name: "Newer",
        },
      ],
    }
    vi.mocked(api.addWorkspace).mockResolvedValue(newer)
    await act(async () => root.render(<App />))
    await act(async () => recoveryAction("retry").click())
    await act(async () => requestWorkspace("newer"))
    // Reconciliation reads the state committed by the newer successful mutation.
    vi.mocked(api.bootstrap).mockResolvedValue(newer)
    await act(async () => pending.resolve(bootstrap))
    expect(element(".project-item.is-active").textContent).toContain("Newer")
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
    expect(api.saveWorkspaceSelection).toHaveBeenLastCalledWith("C:/fixture/newer")
  })

  it("keeps existing terminal elements mounted while startup recovery is shown", async () => {
    await mountAndResume()
    const tab = element(".terminal-tab")
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    const receive = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "single-instance",
      )![1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receive({ event: "single-instance", id: 1, payload: { workspace: null, error: null } }),
    )
    expect(element('[aria-labelledby="startup-workspace-title"]')).toBeDefined()
    expect(element(".terminal-tab")).toBe(tab)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    vi.mocked(api.resolveStartupWorkspace).mockResolvedValue(bootstrap)
    await act(async () => recoveryAction("continue").click())
    expect(element(".terminal-tab")).toBe(tab)
  })

  it("offers continuation without inventing a prior workspace when the snapshot is empty", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue({ ...warningPayload, workspaces: [], sessions: [] })
    vi.mocked(api.resolveStartupWorkspace).mockResolvedValue({
      ...bootstrap,
      workspaces: [],
      sessions: [],
    })
    await act(async () => root.render(<App />))
    const gate = element('[aria-labelledby="startup-workspace-title"]')
    expect(gate.textContent).toContain("Без выбранного проекта")
    await act(async () => recoveryAction("continue").click())
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("a pre-resolution PTY bootstrap must not strand acknowledged startup recovery", async () => {
    await mountAndResume()
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    const receiveInstance = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "single-instance",
      )![1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receiveInstance({
        event: "single-instance",
        id: 1,
        payload: { workspace: null, error: null },
      }),
    )
    const oldSnapshot = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(oldSnapshot.promise)
    const receivePty = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receivePty({
        event: "pty-session",
        id: 2,
        payload: { terminalId: started.terminalId, session: bootstrap.sessions[0] },
      }),
    )
    const ack = deferred<BootstrapPayload>()
    vi.mocked(api.resolveStartupWorkspace).mockReturnValueOnce(ack.promise)
    await act(async () => recoveryAction("continue").click())
    await act(async () => oldSnapshot.resolve(warningPayload))
    await act(async () => ack.resolve(bootstrap))
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
  })

  it("a newer forwarded launch error must not strand successful Continue", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(warningPayload)
    await act(async () => root.render(<App />))
    const ack = deferred<BootstrapPayload>()
    vi.mocked(api.resolveStartupWorkspace).mockReturnValueOnce(ack.promise)
    await act(async () => recoveryAction("continue").click())
    const receive = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "single-instance",
      )![1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receive({
        event: "single-instance",
        id: 1,
        payload: { workspace: null, error: "Newer launch cannot be resolved" },
      }),
    )
    vi.mocked(api.bootstrap).mockResolvedValue(bootstrap)
    await act(async () => ack.resolve(bootstrap))
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("actual bootstrap API ordering consumes old PTY warning before acknowledgement", async () => {
    const actual = await vi.importActual<typeof api>("./api")
    const oldSnapshot = deferred<BootstrapPayload>()
    let bootstrapCalls = 0
    let cleared = false
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "bootstrap") {
        ++bootstrapCalls
        if (bootstrapCalls === 1) return bootstrap
        if (bootstrapCalls === 3) return oldSnapshot.promise
        return cleared ? bootstrap : warningPayload
      }
      if (command === "resolve_startup_workspace") {
        cleared = true
        return bootstrap
      }
      throw new Error("Unexpected IPC " + command)
    })
    vi.mocked(api.bootstrap).mockImplementation(actual.bootstrap)
    vi.mocked(api.resolveStartupWorkspace).mockImplementation(actual.resolveStartupWorkspace)
    await mountAndResume()
    const receiveInstance = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "single-instance",
      )![1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receiveInstance({
        event: "single-instance",
        id: 1,
        payload: { workspace: null, error: null },
      }),
    )
    expect(element('[aria-labelledby="startup-workspace-title"]')).toBeDefined()
    const receivePty = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receivePty({
        event: "pty-session",
        id: 2,
        payload: { terminalId: started.terminalId, session: bootstrap.sessions[0] },
      }),
    )
    await act(async () => recoveryAction("continue").click())
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "resolve_startup_workspace"),
    ).toHaveLength(0)
    await act(async () => oldSnapshot.resolve(warningPayload))
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual([
      "bootstrap",
      "bootstrap",
      "bootstrap",
      "resolve_startup_workspace",
    ])
    expect(document.body.querySelector('[aria-labelledby="startup-workspace-title"]')).toBeNull()
    expect(cleared).toBe(true)
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
  })

  beforeEach(() => {
    previousDocumentLanguage = document.documentElement.getAttribute("lang")
    vi.clearAllMocks()
    invokeMock
      .mockReset()
      .mockImplementation((command) =>
        command === "close_saved_terminal"
          ? Promise.resolve({ confirmedExit: true, independentFailure: null })
          : undefined,
      )
    terminalReady.clear()
    terminalExits.clear()
    vi.mocked(open).mockReset()
    localStorage.clear()
    vi.mocked(api.bootstrap).mockReset().mockResolvedValue(bootstrap)
    vi.mocked(api.resolveStartupWorkspace).mockReset()
    vi.mocked(api.addWorkspace).mockReset()
    vi.mocked(api.reconnectWorkspace).mockReset()
    vi.mocked(api.removeWorkspace).mockReset()
    vi.mocked(api.deleteSession).mockReset()
    vi.mocked(api.readSessionAnswers).mockReset().mockResolvedValue({
      session: bootstrap.sessions[0],
      entries: [],
      updatedAt: 1,
      truncated: false,
      malformedRecords: 0,
      incompleteLastRecord: false,
    })
    vi.mocked(api.saveWorkspaceSelection).mockReset().mockResolvedValue(undefined)
    vi.mocked(api.loadOmpConfig).mockReset().mockResolvedValue(config("Initial"))
    vi.mocked(api.saveSettingsBundle).mockReset()
    vi.mocked(api.startTerminal).mockReset().mockResolvedValue(started)
    vi.mocked(api.switchTerminal).mockReset()
    vi.mocked(api.sendSwitchInputRecovery).mockReset()
    vi.mocked(api.discardSwitchInputRecovery).mockReset().mockResolvedValue(undefined)
    vi.mocked(api.checkOmpUpdate).mockReset().mockResolvedValue({
      hasUpdate: false,
      currentVersion: "18.1.19",
      latestVersion: null,
      message: "",
    })
    vi.mocked(api.setTerminalPrimaryProviderPin)
      .mockReset()
      .mockResolvedValue({ ...started, terminalId: "terminal-2", processId: 102 })
    vi.mocked(api.desktopUpdateCheck).mockReset().mockResolvedValue(desktopUpdate)
    vi.mocked(api.desktopUpdateStatus).mockReset().mockResolvedValue(desktopUpdate)
    vi.mocked(api.desktopUpdateReconcileSettings).mockReset().mockResolvedValue(desktopUpdate)
    vi.mocked(installClientUpdate)
      .mockReset()
      .mockRejectedValue(new Error("Fixture download failure"))
    vi.mocked(confirm).mockReset().mockResolvedValue(true)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
      // A failed assertion must not leave the real API queue blocked for the next test.
      for (const deliver of pendingWorkspaceDeliveries) deliver()
    })
    container.remove()
    if (previousDocumentLanguage === null) document.documentElement.removeAttribute("lang")
    else document.documentElement.setAttribute("lang", previousDocumentLanguage)
    vi.restoreAllMocks()
  })

  it("starts a blank terminal with the selected history model, not its contents or reasoning", async () => {
    const latest = {
      ...bootstrap.sessions[0],
      model: "obsolete/Initial",
      updatedAt: 2,
    }
    const older = {
      ...latest,
      id: "older-record",
      title: "Older model",
      filePath: "C:/fixture/sessions/older.jsonl",
      model: "provider/Initial",
      configuredThinkingLevel: "auto",
      primaryProviderPinned: true,
      updatedAt: 1,
    }
    vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions: [latest, older] })
    await act(async () => root.render(<App />))
    const button = () => element<HTMLButtonElement>(".hero-saved-model button")
    expect(button().disabled).toBe(true)
    expect(button().parentElement?.textContent).toContain("obsolete/Initial")
    await act(async () => button().click())
    expect(api.startTerminal).not.toHaveBeenCalled()

    await act(async () => element('.session-select[aria-label="Older model"]').click())
    expect(button().disabled).toBe(false)
    expect(button().parentElement?.textContent).toContain("provider/Initial")
    expect(api.startTerminal).not.toHaveBeenCalled()
    await act(async () => button().click())
    expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
      older.cwd,
      null,
      120,
      36,
      null,
      false,
      { selector: older.model, thinkingLevel: null },
    )
    expect(invokeMock.mock.calls.some(([command]) => command === "write_terminal")).toBe(false)
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    expect(container.textContent).toContain("Запрошено при запуске: provider/Initial")
  })

  it.each(["auto", "persistent"] as const)(
    "saves a %s project preset and passes it only on explicit preset start",
    async (level) => {
      const fixture = config("Initial")
      if (level === "persistent") fixture.models[0].thinking.push("persistent")
      vi.mocked(api.loadOmpConfig).mockResolvedValue(fixture)
      await act(async () => root.render(<App />))
      const edit = () =>
        Array.from(
          container.querySelectorAll<HTMLButtonElement>(".project-preset-actions button"),
        ).find((button) => button.textContent === t("ru", "projectLaunchPreset"))!
      await act(async () => edit().click())
      const editor = element<HTMLElement>(".project-preset-dialog")
      const name = editor.querySelector<HTMLInputElement>("input")!
      const [model, thinking] = editor.querySelectorAll<HTMLSelectElement>("select")
      const preset = {
        name: "Review $&",
        model: { selector: "provider/Initial", thinkingLevel: level },
      }
      vi.mocked(api.saveSettingsBundle).mockResolvedValue({
        bootstrap: {
          ...bootstrap,
          settings: { ...bootstrap.settings, workspaceLaunchPresets: { project: [preset] } },
        },
        ompConfig: null,
      })
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          name,
          " Review $& ",
        )
        name.dispatchEvent(new Event("input", { bubbles: true }))
        model.value = preset.model.selector
        model.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect([...thinking.options].map((option) => option.value)).toContain(level)
      act(() => {
        thinking.value = level
        thinking.dispatchEvent(new Event("change", { bubbles: true }))
      })
      await act(async () =>
        editor.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
      )
      expect(api.saveSettingsBundle).toHaveBeenCalledExactlyOnceWith({
        update: {
          workspaceLaunchPreset: {
            workspacePath: bootstrap.workspaces[0].path,
            workspaceKey: bootstrap.workspaces[0].key,
            previous: null,
            preset,
          },
        },
        ompConfig: null,
      })
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(container.querySelector(".project-preset-dialog")).toBeNull()
      const start = container.querySelector<HTMLButtonElement>(".project-preset-actions button")!
      expect(start.textContent).toBe(
        `Запустить: Review $& · provider/Initial · ${t("ru", level === "auto" ? "thinkingAuto" : "thinkingPersistent")}`,
      )
      await act(async () => start.click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        started.cwd,
        null,
        120,
        36,
        null,
        false,
        preset.model,
      )
      expect(container.textContent).toContain("Запрошено при запуске: provider/Initial")
      expect(element<HTMLElement>("[data-terminal-id]").dataset.runtimeModel).toBe("")
      const emitSession = vi
        .mocked(listen)
        .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        emitSession({
          event: "pty-session",
          id: 1,
          payload: {
            terminalId: started.terminalId,
            session: {
              ...bootstrap.sessions[0],
              model: "provider/Initial",
              thinkingLevel: level === "auto" ? "medium" : null,
              configuredThinkingLevel: null,
            },
          },
        }),
      )
      expect(container.textContent).toContain("Запрошено при запуске: provider/Initial")
      expect(container.textContent).not.toContain("Запрошен режим")
      expect(element<HTMLButtonElement>(".primary-provider-pin").disabled).toBe(true)
      const scheduler = runtimeScheduler()
      const runtime = runtimeInput()
      await act(async () => {
        runtime({
          kind: "thinkingLevelChange",
          activity: null,
          thinkingLevel: level === "auto" ? "medium" : level,
          configuredThinkingLevel: level,
        })
        scheduler.flush()
      })
      expect(container.textContent).not.toContain("Запрошено при запуске")
      expect(element<HTMLButtonElement>(".primary-provider-pin").disabled).toBe(false)
      await act(async () => {
        runtime({
          kind: "thinkingLevelChange",
          activity: null,
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
        })
        scheduler.flush()
      })
      expect(container.textContent).not.toContain("Запрошено при запуске")
      expect(element<HTMLButtonElement>(".primary-provider-pin").disabled).toBe(false)
    },
  )

  it.each(["runtime", "session", "split", "split-reverse"] as const)(
    "retains matching startup acknowledgement from %s across a pre-publication runtime tail",
    async (source) => {
      const preset = {
        name: "Review",
        model: { selector: "provider/Initial", thinkingLevel: "auto" },
      }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, workspaceLaunchPresets: { project: [preset] } },
      })
      const launch = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
      await act(async () => root.render(<App />))
      const scheduler = runtimeScheduler()
      const runtime = runtimeInput()
      await act(async () => element<HTMLButtonElement>(".project-preset-actions button").click())
      await act(async () => {
        const emitSession = vi
          .mocked(listen)
          .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
        const discovery = (configured: string | null) =>
          emitSession({
            event: "pty-session",
            id: 1,
            payload: {
              terminalId: started.terminalId,
              session: {
                ...bootstrap.sessions[0],
                model: "provider/Initial",
                configuredThinkingLevel: configured,
                thinkingLevel: "medium",
              },
            },
          })
        const auto = () =>
          runtime({
            kind: "thinkingLevelChange",
            activity: null,
            thinkingLevel: "medium",
            configuredThinkingLevel: "auto",
          })
        if (source === "runtime") {
          runtime({ kind: "modelChange", activity: null, model: "provider/Initial" })
          auto()
        } else if (source === "session") discovery("auto")
        else if (source === "split") {
          discovery(null)
          auto()
        } else auto()
        runtime({
          kind: "thinkingLevelChange",
          activity: null,
          thinkingLevel: "low",
          configuredThinkingLevel: "low",
        })
        if (source === "split-reverse") discovery(null)
        scheduler.flush()
      })
      expect(container.querySelector("[data-terminal-id]")).toBeNull()
      await act(async () => launch.resolve(started))
      expect(element<HTMLElement>("[data-terminal-id]").dataset.runtimeModel).toBe(
        "provider/Initial",
      )
      expect(container.textContent).not.toContain("Запрошено при запуске")
      expect(container.textContent).not.toContain("Запрошен режим")
    },
  )

  it("adds a second project preset and chooses the exact provider without auto-start", async () => {
    const first = { name: "Review", model: { selector: "provider/Initial", thinkingLevel: "auto" } }
    const second = { name: "Build", model: { selector: "other/Initial", thinkingLevel: null } }
    const scenario = config("Initial")
    scenario.models.push({
      ...scenario.models[0],
      provider: "other",
      selector: second.model.selector,
    })
    vi.mocked(api.loadOmpConfig).mockResolvedValue(scenario)
    const snapshot = (presets: (typeof first | typeof second)[]) => ({
      ...bootstrap,
      settings: { ...bootstrap.settings, workspaceLaunchPresets: { project: presets } },
    })
    vi.mocked(api.bootstrap).mockResolvedValue(snapshot([first]))
    vi.mocked(api.saveSettingsBundle).mockResolvedValue({
      bootstrap: snapshot([first, second]),
      ompConfig: null,
    })
    await act(async () => root.render(<App />))
    const actions = element<HTMLElement>(".project-preset-actions")
    const edit = Array.from(actions.querySelectorAll("button")).find(
      (button) => button.textContent === t("ru", "projectLaunchPreset"),
    )!
    await act(async () => edit.click())
    const dialog = element<HTMLElement>(".project-preset-dialog")
    const [existing, model] = dialog.querySelectorAll<HTMLSelectElement>("select")
    const change = (select: HTMLSelectElement, value: string) => {
      select.value = value
      select.dispatchEvent(new Event("change", { bubbles: true }))
    }
    await act(async () => change(existing, ""))
    const input = dialog.querySelector<HTMLInputElement>("input")!
    expect(input.value).toBe("")
    const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!
    const name = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    }
    act(() => {
      name(" Review ")
      change(model, second.model.selector)
    })
    expect(submit.disabled).toBe(true)
    act(() => name(second.name))
    expect(submit.disabled).toBe(false)
    await act(async () => submit.click())
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.saveSettingsBundle).toHaveBeenCalledExactlyOnceWith({
      update: {
        workspaceLaunchPreset: {
          workspacePath: bootstrap.workspaces[0].path,
          workspaceKey: bootstrap.workspaces[0].key,
          previous: null,
          preset: second,
        },
      },
      ompConfig: null,
    })
    const chooser = element<HTMLSelectElement>(".project-preset-actions select")
    expect(Array.from(chooser.options, (option) => option.value)).toEqual([
      "",
      first.name,
      second.name,
    ])
    const start = () => element<HTMLButtonElement>(".project-preset-actions button")
    await act(async () => change(chooser, first.name))
    expect(start().textContent).toBe("Запустить: Review · provider/Initial · Автоматически")
    await act(async () => change(chooser, second.name))
    expect(start().textContent).toBe("Запустить: Build · other/Initial · По умолчанию OMP")
    expect(api.startTerminal).not.toHaveBeenCalled()
    await act(async () => element<HTMLButtonElement>(".project-preset-actions button").click())
    expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
      started.cwd,
      null,
      120,
      36,
      null,
      false,
      second.model,
    )
  })

  it("copies only an explicitly chosen saved preset to an added project without switching or starting", async () => {
    const source = { ...bootstrap.workspaces[0], pinned: true }
    const destination = { ...source, key: "target", path: "C:/fixture/target", pinned: true }
    const another = { ...destination, key: "another", path: "C:/fixture/another" }
    const inferred = { ...destination, key: "inferred", path: "C:/fixture/inferred", pinned: false }
    const preset = {
      name: "Review",
      model: { selector: "provider/Initial", thinkingLevel: "auto" },
    }
    const initial: BootstrapPayload = {
      ...bootstrap,
      workspaces: [source, destination, another, inferred],
      settings: {
        ...bootstrap.settings,
        lastWorkspace: source.path,
        recentWorkspaces: [source.path, destination.path, another.path],
        workspaceLaunchPresets: { [source.key]: [preset] },
      },
    }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.copyWorkspaceLaunchPreset)
      .mockRejectedValueOnce({
        code: "workspace_preset_copy_duplicate",
        message: "do not show this raw fallback",
      })
      .mockResolvedValue(preset)
    await act(async () => root.render(<App />))
    const button = (where: string, label: string) =>
      Array.from(element<HTMLElement>(where).querySelectorAll<HTMLButtonElement>("button")).find(
        (candidate) => candidate.textContent === label,
      )!
    await act(async () => button(".project-preset-actions", t("ru", "projectLaunchPreset")).click())
    const dialog = ".project-preset-dialog"
    const copyTrigger = () => button(dialog, t("ru", "projectLaunchPresetCopy"))
    await act(async () => copyTrigger().click())
    const target = () => element<HTMLSelectElement>(dialog + " select")
    expect(document.activeElement).toBe(target())
    expect(Array.from(target().options, (option) => option.value)).toEqual([
      "",
      destination.key,
      another.key,
    ])
    expect(target().options[1].textContent).toContain(destination.path)
    expect(target().options[2].textContent).toContain(another.path)
    const submit = () => button(dialog, t("ru", "projectLaunchPresetCopyAction"))
    expect(submit().disabled).toBe(true)
    await act(async () => {
      target().value = destination.key
      target().dispatchEvent(new Event("change", { bubbles: true }))
    })
    const readablePath = element<HTMLElement>(dialog + " .project-preset-target-path")
    expect(readablePath.textContent).toBe(destination.path)
    expect(target().getAttribute("aria-describedby")).toBe(readablePath.id)
    expect(api.copyWorkspaceLaunchPreset).not.toHaveBeenCalled()
    await act(async () => button(dialog, t("ru", "cancel")).click())
    expect(document.activeElement).toBe(copyTrigger())
    expect(api.copyWorkspaceLaunchPreset).not.toHaveBeenCalled()
    await act(async () => copyTrigger().click())
    expect(target().value).toBe("")
    await act(async () => {
      target().value = destination.key
      target().dispatchEvent(new Event("change", { bubbles: true }))
    })
    vi.mocked(api.saveWorkspaceSelection).mockClear()
    vi.mocked(api.bootstrap).mockClear()
    vi.mocked(api.loadOmpConfig).mockClear()
    await act(async () => submit().click())
    expect(container.textContent).toContain("Он не изменён.")
    expect(container.textContent).not.toContain("do not show this raw fallback")
    expect(target().value).toBe(destination.key)
    expect(api.copyWorkspaceLaunchPreset).toHaveBeenCalledTimes(1)
    vi.mocked(api.copyWorkspaceLaunchPreset).mockClear()
    await act(async () => submit().click())
    expect(api.copyWorkspaceLaunchPreset).toHaveBeenCalledExactlyOnceWith({
      sourcePath: source.path,
      sourceKey: source.key,
      destinationPath: destination.path,
      destinationKey: destination.key,
      preset,
    })
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    expect(api.saveWorkspaceSelection).not.toHaveBeenCalled()
    expect(api.bootstrap).not.toHaveBeenCalled()
    expect(api.loadOmpConfig).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(copyTrigger())
    expect(container.textContent).toContain(t("ru", "projectLaunchPresetCopied"))
  })

  it("requires a fresh selection when a preset changes under the same name", async () => {
    const review = { name: "Review", model: { selector: "provider/Initial", thinkingLevel: null } }
    const build = { name: "Build", model: { selector: "other/Initial", thinkingLevel: null } }
    const snapshot = (presets: (typeof review)[]) => ({
      ...bootstrap,
      settings: { ...bootstrap.settings, workspaceLaunchPresets: { project: presets } },
    })
    vi.mocked(api.bootstrap).mockResolvedValue(snapshot([review, build]))
    await act(async () => root.render(<App />))
    const chooser = () => element<HTMLSelectElement>(".project-preset-actions select")
    act(() => {
      chooser().value = review.name
      chooser().dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(container.querySelector(".project-preset-actions")?.textContent).toContain(
      review.model.selector,
    )
    vi.mocked(api.bootstrap).mockResolvedValue(snapshot([{ ...review, model: build.model }, build]))
    await act(async () => element<HTMLButtonElement>(`[title="${t("ru", "refresh")}"]`).click())
    expect(chooser().value).toBe("")
    expect(
      container.querySelector(".project-preset-actions")?.querySelectorAll("button"),
    ).toHaveLength(1)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("does not offer either persisted preset when two names collide", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: {
        ...bootstrap.settings,
        workspaceLaunchPresets: {
          project: [
            { name: "Same", model: { selector: "provider/Initial", thinkingLevel: null } },
            { name: "Same", model: { selector: "other/Initial", thinkingLevel: null } },
          ],
        },
      },
    })
    await act(async () => root.render(<App />))
    expect(container.querySelector(".project-preset-actions select")).toBeNull()
    expect(
      container.querySelector(".project-preset-actions")?.querySelectorAll("button"),
    ).toHaveLength(1)
    expect(container.querySelector(".project-preset-actions")?.textContent).toContain(
      t("ru", "projectLaunchPresetAmbiguous"),
    )
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each([
    ["medium", "Средний"],
    ["unsupported", "unsupported"],
  ])(
    "keeps a missing preset with %s explicit and allows ordinary launch unchanged",
    async (level, label) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: {
          ...bootstrap.settings,
          workspaceLaunchPresets: {
            project: [
              {
                name: "Missing",
                model: { selector: "provider/missing", thinkingLevel: level },
              },
            ],
          },
        },
      })
      await act(async () => root.render(<App />))
      const preset = element<HTMLButtonElement>(".project-preset-actions button")
      expect(preset.disabled).toBe(true)
      expect(preset.textContent).toBe(`Запустить: Missing · provider/missing · ${label}`)
      expect(preset.title).toBe(t("ru", "projectLaunchPresetUnavailable"))
      expect(container.querySelector(".project-preset-actions")?.textContent).toContain(
        t("ru", "projectLaunchPresetUnavailable"),
      )
      await act(async () => preset.click())
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () => element<HTMLButtonElement>(".new-session-button").click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        started.cwd,
        null,
        120,
        36,
        null,
        false,
      )
    },
  )

  it.each(["en", "ru", "zh"] as const)(
    "matches canonical session titles without changing identity in %s",
    async (lang) => {
      const titles = ["Café", "Cafe\u0301", "йога", "и\u0306ога"]
      const sessions = titles.map((title, index) => ({
        ...bootstrap.sessions[0],
        id: `unicode-${index}`,
        title,
        model: index === 1 ? "Cloud/模型" : null,
        filePath: `C:/fixture/sessions/unicode-${index}.jsonl`,
      }))
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language: lang },
        sessions,
      })
      await act(async () => root.render(<App />))
      const search = element<HTMLInputElement>(".project-sessions .search-box input")
      const queryFor = (query: string) =>
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            search,
            query,
          )
          search.dispatchEvent(new Event("input", { bubbles: true }))
        })
      act(() => element<HTMLButtonElement>('.session-select[aria-label="Cafe\u0301"]').click())
      for (const [index, query] of titles.entries()) {
        queryFor(`  ${query.toLocaleUpperCase(lang)}  `)
        const rows = Array.from(container.querySelectorAll(".session-select"), (row) =>
          row.getAttribute("aria-label"),
        )
        expect(rows).toHaveLength(2)
        expect(rows).toEqual(
          expect.arrayContaining(titles.slice(index < 2 ? 0 : 2, index < 2 ? 2 : 4)),
        )
      }
      for (const query of ["Cafe", "иога", "Ｃａｆé"]) {
        queryFor(query)
        expect(container.querySelectorAll(".session-select")).toHaveLength(0)
      }
      queryFor("CLOUD/模型")
      expect(container.querySelectorAll(".session-select")).toHaveLength(1)
      expect(element(".session-select").getAttribute("aria-label")).toBe(titles[1])
      queryFor("unicode-1")
      expect(container.querySelectorAll(".session-select")).toHaveLength(1)
      expect(element<HTMLElement>(".session-item.is-selected").textContent).toContain(titles[1])
      queryFor("")
      expect(container.querySelectorAll(".session-select")).toHaveLength(4)
      expect(element<HTMLElement>(".session-item.is-selected").textContent).toContain(titles[1])
      expect(sessions.map((session) => session.title)).toEqual(titles)
      expect(sessions.map((session) => session.id)).toEqual([
        "unicode-0",
        "unicode-1",
        "unicode-2",
        "unicode-3",
      ])
      expect(sessions.map((session) => session.filePath)).toEqual(
        titles.map((_, index) => `C:/fixture/sessions/unicode-${index}.jsonl`),
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each([
    ["click", false],
    ["Enter", false],
    [" ", false],
    ["click", true],
    ["Enter", true],
    [" ", true],
  ] as const)(
    "keeps a distant searched session visible after %s selection (nested: %s)",
    async (action, nested) => {
      const sessions = Array.from({ length: 100 }, (_, index) => ({
        ...bootstrap.sessions[0],
        id: `session-${index}`,
        title: index === 99 ? "Unique target" : `Ordinary session ${index}`,
        filePath: `C:/fixture/sessions/${index}.jsonl`,
        updatedAt: 100 - index,
      }))
      if (nested) {
        sessions.push(
          {
            ...sessions[99],
            id: "middle",
            title: "Middle",
            filePath: "C:/fixture/sessions/middle.jsonl",
            parentSessionPath: sessions[99].filePath,
            updatedAt: 2,
          },
          {
            ...sessions[99],
            id: "newest",
            title: "Newest",
            filePath: "C:/fixture/sessions/newest.jsonl",
            parentSessionPath: "C:/fixture/sessions/middle.jsonl",
            updatedAt: 3,
          },
        )
      }
      vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, sessions })
      await act(async () => root.render(<App />))
      const search = element<HTMLInputElement>(".project-sessions .search-box input")
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          search,
          "Unique target",
        )
        search.dispatchEvent(new Event("input", { bubbles: true }))
      })
      expect(container.querySelectorAll(".session-select")).toHaveLength(nested ? 3 : 1)
      const row = element<HTMLElement>('.session-select[aria-label="Unique target"]')
      act(() => {
        row.focus()
        if (action === "click") row.click()
        else row.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: action }))
      })
      expect(search.value).toBe("")
      const list = element<HTMLElement>(".session-list")
      const selected = element<HTMLElement>(".session-item.is-selected")
      expect(list.scrollTop).toBeGreaterThan(0)
      expect(selected.textContent).toContain("Unique target")
      // The selected row must be inside the viewport, not merely overscanned.
      const targetIndex = sessions.length - 1
      expect(targetIndex * 57).toBeGreaterThanOrEqual(list.scrollTop)
      expect((targetIndex + 1) * 57).toBeLessThanOrEqual(list.scrollTop + 480)
      expect(container.querySelector(".session-item.is-selected")?.textContent).toContain(
        "Unique target",
      )
      expect(document.activeElement).toBe(
        container.querySelector(".session-item.is-selected .session-select"),
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["folder", "retry", "defaults"])(
    "shows a generic %s failure inside the settings recovery screen",
    async (operation) => {
      const recovery = {
        code: "settings_unavailable",
        message: "Settings unavailable",
        details: "Original read error",
        settingsPath: "C:/fixture/settings.json",
        backupPath: null,
        failureStage: "read",
      }
      vi.mocked(api.bootstrap).mockRejectedValueOnce(recovery)
      await act(async () => root.render(<App />))
      expect(container.querySelector(".settings-recovery-card")?.textContent).toContain(
        "Original read error",
      )
      const failure = new Error(`Synthetic ${operation} action failed`)
      if (operation === "retry") vi.mocked(api.bootstrap).mockRejectedValueOnce(failure)
      else invokeMock.mockRejectedValueOnce(failure)
      const index = operation === "folder" ? 1 : operation === "retry" ? 2 : 3
      await act(async () =>
        element(`.settings-recovery-actions button:nth-child(${index})`).click(),
      )
      expect(container.querySelector(".settings-recovery-card")?.textContent).toContain(
        failure.message,
      )
      expect(container.querySelector(".settings-recovery-card")?.textContent).toContain(
        "Original read error",
      )
      expect(container.querySelector(".error-toast")).toBeNull()
    },
  )

  async function mountSettingsRecovery() {
    vi.mocked(api.bootstrap).mockRejectedValueOnce({
      code: "settings_unavailable",
      message: "Settings unavailable",
      details: "Original read error",
      settingsPath: "C:/fixture/settings.json",
      backupPath: "C:/fixture/settings.backup.json",
      failureStage: "read",
    })
    await act(async () => root.render(<App />))
  }

  it.each(
    (["ctrlKey", "metaKey"] as const).flatMap((modifier) =>
      (["KeyN", "KeyW", "KeyB", "KeyO"] as const).map((code) => ({ modifier, code })),
    ),
  )(
    "blocks $modifier $code during Settings recovery and restores it after Retry",
    async ({ modifier, code }) => {
      await mountAndResume()
      vi.mocked(confirm).mockResolvedValue(false)
      vi.mocked(open).mockResolvedValue(null)
      vi.mocked(api.saveSettingsBundle).mockResolvedValue({ bootstrap, ompConfig: null })
      vi.mocked(api.startTerminal).mockResolvedValue({ ...started, terminalId: "terminal-2" })
      vi.mocked(api.bootstrap).mockRejectedValueOnce({
        code: "settings_unavailable",
        message: "Settings unavailable",
        details: "Synthetic background read failure",
        settingsPath: "C:/fixture/settings.json",
        backupPath: null,
        failureStage: "read",
      })
      const receive = vi
        .mocked(listen)
        .mock.calls.find(
          ([event]) => event === "single-instance",
        )![1] as EventCallback<SingleInstanceEvent>
      await act(async () =>
        receive({ event: "single-instance", id: 41, payload: { workspace: null, error: null } }),
      )
      const screen = element<HTMLElement>(".settings-recovery-screen")
      expect(document.activeElement).toBe(screen)
      expect(container.querySelector(".terminal-pane")).toBeNull()
      const shortcut = () =>
        new KeyboardEvent("keydown", {
          code,
          [modifier]: true,
          shiftKey: code === "KeyO",
          bubbles: true,
          cancelable: true,
        })
      for (const pending of [false, true]) {
        const retry = pending ? deferred<BootstrapPayload>() : null
        if (retry) {
          vi.mocked(api.bootstrap).mockReturnValueOnce(retry.promise)
          act(() => element(".settings-recovery-actions button:nth-child(2)").click())
        }
        try {
          const event = shortcut()
          await act(async () => screen.dispatchEvent(event))
          expect(event.defaultPrevented).toBe(false)
          expect(api.startTerminal).toHaveBeenCalledTimes(1)
          expect(confirm).not.toHaveBeenCalled()
          expect(open).not.toHaveBeenCalled()
          expect(api.saveSettingsBundle).not.toHaveBeenCalled()
          const commands = invokeMock.mock.calls.map(([command]) => command)
          expect(commands).not.toContain("close_terminal")
          expect(container.querySelector(".settings-recovery-screen")).toBe(screen)
        } finally {
          if (retry) await act(async () => retry.resolve(bootstrap))
        }
      }
      expect(container.querySelector(".settings-recovery-screen")).toBeNull()
      expect(container.querySelectorAll(".terminal-tab")).toHaveLength(1)
      const event = shortcut()
      await act(async () => element(".app-shell").dispatchEvent(event))
      expect(event.defaultPrevented).toBe(true)
      if (code === "KeyN") expect(api.startTerminal).toHaveBeenCalledTimes(2)
      else if (code === "KeyW") expect(confirm).toHaveBeenCalledTimes(1)
      else if (code === "KeyO") expect(open).toHaveBeenCalledTimes(1)
      else
        expect(api.saveSettingsBundle).toHaveBeenCalledExactlyOnceWith({
          update: { railMode: "collapsed" },
          ompConfig: null,
        })
    },
  )

  it.each(["ctrlKey", "metaKey"] as const)(
    "does not open a project picker from initial Settings recovery with %s",
    async (modifier) => {
      await mountSettingsRecovery()
      const event = new KeyboardEvent("keydown", {
        code: "KeyO",
        [modifier]: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      await act(async () => element(".settings-recovery-screen").dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
      expect(open).not.toHaveBeenCalled()
      expect(api.addWorkspace).not.toHaveBeenCalled()
    },
  )

  it("reports a rejected recovery confirmation without sending defaults", async () => {
    await mountSettingsRecovery()
    vi.mocked(confirm).mockRejectedValueOnce(new Error("Dialog service unavailable"))
    await act(async () => element(".settings-recovery-actions button:nth-child(3)").click())
    expect(element('[role="alert"]').textContent).toContain("Dialog service unavailable")
    expect(invokeMock).not.toHaveBeenCalledWith(
      "start_with_defaults",
      expect.anything(),
      expect.anything(),
    )
    expect(element<HTMLButtonElement>(".settings-recovery-actions button").disabled).toBe(false)
  })

  it("locks recovery actions before awaiting confirmation and unlocks on cancel", async () => {
    await mountSettingsRecovery()
    const pending = deferred<boolean>()
    vi.mocked(confirm).mockReturnValueOnce(pending.promise)
    act(() => {
      const defaults = element(".settings-recovery-actions button:nth-child(3)")
      defaults.click()
      defaults.click()
      element(".settings-recovery-actions button:nth-child(1)").click()
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(
      [...container.querySelectorAll<HTMLButtonElement>(".settings-recovery-actions button")].every(
        (button) => button.disabled,
      ),
    ).toBe(true)
    await act(async () => pending.resolve(false))
    expect(
      invokeMock.mock.calls.some(
        ([command]) => command === "start_with_defaults" || command === "open_settings_folder",
      ),
    ).toBe(false)
    expect(element<HTMLButtonElement>(".settings-recovery-actions button").disabled).toBe(false)
  })

  it("clears a recovery action error only on the next explicit action and exits cleanly", async () => {
    await mountSettingsRecovery()
    invokeMock.mockRejectedValueOnce(new Error("Folder service unavailable"))
    await act(async () => element(".settings-recovery-actions button:nth-child(1)").click())
    expect(element('[role="alert"]').textContent).toContain("Folder service unavailable")
    const pending = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(pending.promise)
    act(() => element(".settings-recovery-actions button:nth-child(2)").click())
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain("Original read error")
    await act(async () => pending.resolve(bootstrap))
    expect(container.querySelector(".settings-recovery-screen")).toBeNull()
    expect(container.querySelector(".error-toast")).toBeNull()
  })

  it("does not send stale confirmed defaults after a newer successful refresh", async () => {
    await mountSettingsRecovery()
    const pending = deferred<boolean>()
    vi.mocked(confirm).mockReturnValueOnce(pending.promise)
    act(() => element(".settings-recovery-actions button:nth-child(3)").click())
    const subscription = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "single-instance")!
    const receive = subscription[1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receive({
        event: "single-instance",
        id: 9,
        payload: { workspace: null, error: null },
      }),
    )
    expect(container.querySelector(".settings-recovery-screen")).toBeNull()
    await act(async () => pending.resolve(true))
    expect(invokeMock.mock.calls.some(([command]) => command === "start_with_defaults")).toBe(false)
    expect(container.querySelector(".error-toast")).toBeNull()
  })

  it("ignores late folder errors after recovery exits", async () => {
    await mountSettingsRecovery()
    const pending = deferred<void>()
    invokeMock.mockReturnValueOnce(pending.promise)
    act(() => element(".settings-recovery-actions button:nth-child(1)").click())
    const subscription = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "single-instance")!
    const receive = subscription[1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receive({
        event: "single-instance",
        id: 10,
        payload: { workspace: null, error: null },
      }),
    )
    await act(async () => pending.reject(new Error("Late folder failure")))
    expect(container.querySelector(".settings-recovery-screen")).toBeNull()
    expect(container.querySelector(".error-toast")).toBeNull()
    expect(container.textContent).not.toContain("Late folder failure")
  })

  it("keeps structured recovery details authoritative and allows the next explicit retry", async () => {
    await mountSettingsRecovery()
    invokeMock.mockRejectedValueOnce({
      code: "settings_unavailable",
      message: "Still unavailable",
      details: "New backup error",
      settingsPath: "C:/fixture/settings.json",
      backupPath: "C:/fixture/new.backup.json",
      failureStage: "backup_write",
    })
    await act(async () => element(".settings-recovery-actions button:nth-child(3)").click())
    expect(container.textContent).toContain("New backup error")
    expect(container.textContent).toContain("C:/fixture/new.backup.json")
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(element<HTMLButtonElement>(".settings-recovery-actions button").disabled).toBe(false)
    await act(async () => element(".settings-recovery-actions button:nth-child(2)").click())
    expect(container.querySelector(".settings-recovery-screen")).toBeNull()
    expect(container.querySelector(".error-toast")).toBeNull()
  })

  it("retains an action diagnostic during unsolicited refresh and shows its failure without a queued toast", async () => {
    await mountSettingsRecovery()
    invokeMock.mockRejectedValueOnce(new Error("Persistent folder diagnostic"))
    await act(async () => element(".settings-recovery-actions button:nth-child(1)").click())
    const pending = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(pending.promise)
    const subscription = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "single-instance")!
    const receive = subscription[1] as EventCallback<SingleInstanceEvent>
    act(() => {
      void receive({ event: "single-instance", id: 98, payload: { workspace: null, error: null } })
    })
    expect(element('[role="alert"]').textContent).toContain("Persistent folder diagnostic")
    await act(async () => pending.reject(new Error("Unsolicited bootstrap error")))
    expect(element('[role="alert"]').textContent).toContain("Persistent folder diagnostic")
    expect(element('[role="alert"]').textContent).toContain("Unsolicited bootstrap error")
    expect(container.textContent).toContain("Original read error")
    expect(element('[role="alert"]').classList.contains("settings-recovery-action-error")).toBe(
      true,
    )
    await act(async () => element(".settings-recovery-actions button:nth-child(2)").click())
    expect(container.querySelector(".settings-recovery-screen")).toBeNull()
    expect(container.querySelector(".error-toast")).toBeNull()
    expect(container.textContent).not.toContain("Unsolicited bootstrap error")
  })
  async function selectionBackend() {
    const actual = await vi.importActual<typeof api>("./api")
    vi.mocked(api.saveWorkspaceSelection).mockImplementation(actual.saveWorkspaceSelection)
    let saved: string | null = "C:/fixture/A"
    let failB = true
    const requests: (string | null)[] = []
    const projects = workspacePayload("A", "B", "C")
    vi.mocked(api.bootstrap).mockImplementation(async () => ({
      ...projects,
      settings: { ...projects.settings, lastWorkspace: saved },
    }))
    invokeMock.mockImplementation(async (command: string, args?: { path?: string | null }) => {
      if (command !== "save_workspace_selection") throw new Error(`Unexpected command ${command}`)
      const path = args?.path ?? null
      requests.push(path)
      if (path === "C:/fixture/B" && failB)
        throw new Error("Synthetic workspace persistence denied")
      saved = path
    })
    return {
      requests,
      saved: () => saved,
      recover: () => {
        failB = false
      },
    }
  }

  it("retries only the current failed workspace selection explicitly and restores it after remount", async () => {
    const backend = await selectionBackend()
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    expect(element(".workspace-selection-warning").textContent).toContain("C:/fixture/B")
    backend.recover()
    await act(async () => element(".workspace-selection-warning button").click())
    expect(backend.requests).toEqual(["C:/fixture/A", "C:/fixture/B", "C:/fixture/B"])
    expect(backend.saved()).toBe("C:/fixture/B")
    expect(container.querySelector(".workspace-selection-warning")).toBeNull()
    await act(async () => root.render(null))
    await act(async () => root.render(<App />))
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("does not replay a stale retry after selecting another project", async () => {
    const backend = await selectionBackend()
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    const oldRetry = element(".workspace-selection-warning button")
    backend.recover()
    await act(async () => {
      element('.project-item[aria-label^="C,"]').click()
      oldRetry.click()
    })
    expect(backend.requests).toEqual(["C:/fixture/A", "C:/fixture/B", "C:/fixture/C"])
    expect(container.querySelector(".workspace-selection-warning")).toBeNull()
    expect(backend.saved()).toBe("C:/fixture/C")
  })

  it("keeps the retry notice on failure and coalesces pending duplicate retries", async () => {
    const backend = await selectionBackend()
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    await act(async () => element(".workspace-selection-warning button").click())
    expect(backend.requests).toHaveLength(3)
    const pending = deferred<void>()
    invokeMock.mockImplementation(async () => {
      await pending.promise
    })
    await act(async () => {
      const retry = element(".workspace-selection-warning button")
      retry.click()
      retry.click()
    })
    expect(invokeMock).toHaveBeenCalledTimes(4)
    expect(element<HTMLButtonElement>(".workspace-selection-warning button").disabled).toBe(true)
    await act(async () => pending.resolve())
    expect(container.querySelector(".workspace-selection-warning")).toBeNull()
  })

  it("ignores an older failed retry when a newer project is selected", async () => {
    await selectionBackend()
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    const pending = deferred<void>()
    invokeMock
      .mockImplementationOnce(async () => {
        await pending.promise
      })
      .mockResolvedValue(undefined)
    await act(async () => element(".workspace-selection-warning button").click())
    await act(async () => element('.project-item[aria-label^="C,"]').click())
    expect(container.querySelector(".workspace-selection-warning")).toBeNull()
    await act(async () => pending.reject(new Error("Stale B failure")))
    expect(container.textContent).not.toContain("Stale B failure")
    expect(invokeMock).toHaveBeenLastCalledWith(
      "save_workspace_selection",
      {
        path: "C:/fixture/C",
      },
      undefined,
    )
    expect(element(".project-item.is-active").textContent).toContain("C")
  })

  it("probe: switching away and back retries failed persistence without rollback or terminal", async () => {
    const backend = await selectionBackend()
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    backend.recover()
    await act(async () => element('.project-item[aria-label^="A,"]').click())
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    expect(backend.requests).toEqual([
      "C:/fixture/A",
      "C:/fixture/B",
      "C:/fixture/A",
      "C:/fixture/B",
    ])
    expect(backend.saved()).toBe("C:/fixture/B")
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("probe: generic refresh preserves selected B but does not retry failed selection save", async () => {
    const backend = await selectionBackend()
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    backend.recover()
    const receive = vi
      .mocked(listen)
      .mock.calls.find(
        ([name]) => name === "single-instance",
      )?.[1] as EventCallback<SingleInstanceEvent>
    await act(async () => {
      await receive({
        event: "single-instance",
        id: 1,
        payload: { workspacePath: null, warning: null },
      } as never)
    })
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(backend.requests).toEqual(["C:/fixture/A", "C:/fixture/B"])
    expect(backend.saved()).toBe("C:/fixture/A")
  })

  it("probe: in-flight selection writes serialize and skip superseded queued selection", async () => {
    const actual = await vi.importActual<typeof api>("./api")
    vi.mocked(api.saveWorkspaceSelection).mockImplementation(actual.saveWorkspaceSelection)
    vi.mocked(api.bootstrap).mockResolvedValue(workspacePayload("A", "B", "C"))
    const first = deferred<void>()
    const writes: string[] = []
    let persisted = ""
    invokeMock.mockImplementation(async (command: string, args?: { path: string }) => {
      if (command !== "save_workspace_selection") throw new Error("Unexpected command")
      const path = args!.path
      writes.push(path)
      if (writes.length === 1) await first.promise
      persisted = path
    })
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    await act(async () => element('.project-item[aria-label^="C,"]').click())
    expect(writes).toEqual(["C:/fixture/A"])
    await act(async () => first.resolve())
    expect(writes).toEqual(["C:/fixture/A", "C:/fixture/C"])
    expect(persisted).toBe("C:/fixture/C")
    expect(element(".project-item.is-active").textContent).toContain("C")
  })
  function chooseLanguage(value: "ru" | "en") {
    act(() => {
      const select = element<HTMLSelectElement>("#language-select")
      select.value = value
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }

  it.each(["extensions", "models"])(
    "updates both OMP versions after a same-path replacement via %s and keeps the config draft",
    async (source) => {
      const runtime = {
        ...bootstrap.runtime,
        ompExecutable: "C:/fixture/omp.exe",
        ompVersion: "19.8.14",
      }
      vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, runtime })
      invokeMock.mockImplementation(async (command, args) => {
        if (command === "recheck_omp_runtime") return { ...runtime, ompVersion: "19.8.15" }
        if (command === "refresh_omp_config") return config("Updated")
        if (command === "extension_request" && args.request.op === "list") {
          return { items: [], warnings: [], history: [], checkedAt: 0, runtimeVersion: "19.8.15" }
        }
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".runtime-pill").click())
      expect(element(".runtime-card").textContent).toContain("19.8.14")
      act(() => element("#settings-tab-behavior").click())
      act(() => element<HTMLInputElement>(".settings-options input").click())
      act(() => element("#settings-tab-general").click())
      if (source === "extensions") {
        await act(async () => element("#settings-tab-extensions").click())
        act(() => element("#settings-tab-general").click())
      } else {
        await act(async () => element(".runtime-card > button").click())
      }
      expect(element(".runtime-pill").textContent).toContain("19.8.15")
      expect(element(".runtime-card").textContent).toContain("19.8.15")
      act(() => element("#settings-tab-behavior").click())
      expect(element<HTMLInputElement>(".settings-options input").checked).toBe(true)
      expect(element(".settings-actions .primary").disabled).toBe(false)
      expect(api.saveSettingsBundle).not.toHaveBeenCalled()
      expect(api.bootstrap).toHaveBeenCalledTimes(1)
      for (const command of ["recheck_omp_runtime", "refresh_omp_config"]) {
        expect(invokeMock.mock.calls.filter(([name]) => name === command)).toHaveLength(
          source === "models" ? 1 : 0,
        )
      }
    },
  )

  it("does not show an extension PATH's version for Desktop's bare OMP command", async () => {
    const runtime = { ...bootstrap.runtime, ompExecutable: "omp", ompVersion: "19.8.14" }
    vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, runtime })
    invokeMock.mockImplementation(async (command, args) => {
      if (command === "recheck_omp_runtime") return runtime
      if (command === "extension_request" && args.request.op === "list")
        return { items: [], history: [], checkedAt: 0, runtimeVersion: "19.8.15" }
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    await act(async () => element("#settings-tab-extensions").click())
    expect(element(".runtime-pill").textContent).toContain("19.8.14")
    expect(element(".runtime-card").textContent).toContain("19.8.14")
    expect(invokeMock.mock.calls.filter(([name]) => name === "recheck_omp_runtime")).toHaveLength(1)
  })

  it("waits for the new extension list before accepting a version after a capability event", async () => {
    const authority = "a".repeat(64)
    const list = {
      items: [],
      warnings: [],
      history: [],
      checkedAt: 0,
      capabilityAuthority: authority,
      capabilityGeneration: 0,
      runtimeVersion: "19.8.14",
    }
    const pending = deferred<typeof list>()
    let lists = 0
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      runtime: {
        ...bootstrap.runtime,
        ompExecutable: "C:/fixture/omp.exe",
        ompVersion: list.runtimeVersion,
      },
    })
    invokeMock.mockImplementation(async (command, args) => {
      if (command === "extension_request" && args.request.op === "list")
        return ++lists === 1 ? list : pending.promise
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    await act(async () => element("#settings-tab-extensions").click())
    const event = "extensions:capability"
    const notify = vi.mocked(listen).mock.calls.find(([name]) => name === event)![1]
    await act(async () =>
      notify({ event, id: 1, payload: { authority, generation: 1, runtimeVersion: "99.0.0" } }),
    )
    expect(lists).toBe(2)
    expect(element(".runtime-pill").textContent).toContain("19.8.14")
    await act(async () =>
      pending.resolve({ ...list, capabilityGeneration: 1, runtimeVersion: "19.8.15" }),
    )
    expect(element(".runtime-pill").textContent).toContain("19.8.15")
    expect(lists).toBe(2)
  })

  it("rechecks a missing OMP runtime without saving or resetting a settings draft", async () => {
    const pending = deferred<BootstrapPayload["runtime"]>()
    const missing = { ...bootstrap.runtime, ompAvailable: false, ompVersion: null }
    vi.mocked(api.bootstrap).mockResolvedValue({ ...bootstrap, runtime: missing })
    invokeMock.mockImplementation((command: string) =>
      command === "recheck_omp_runtime" ? pending.promise : Promise.resolve(undefined),
    )
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    chooseLanguage("en")
    const retry = element(".runtime-card > button")
    expect(retry.textContent).toBe(t("en", "ompRecheck"))
    act(() => {
      retry.click()
      retry.click()
    })
    expect(retry.disabled).toBe(true)
    expect(element(".runtime-card [role=status]").textContent).toBe(t("en", "ompRechecking"))
    expect(invokeMock.mock.calls.filter(([command]) => command === "recheck_omp_runtime")).toEqual([
      ["recheck_omp_runtime", undefined, undefined],
    ])
    await act(async () =>
      pending.resolve({ ...bootstrap.runtime, ompAvailable: true, ompVersion: "98.7.6" }),
    )
    expect(element(".runtime-card [role=status]").textContent).toBe(t("en", "ompConnected"))
    expect(element(".runtime-pill").textContent).toContain("98.7.6")
    expect(element<HTMLSelectElement>("#language-select").value).toBe("en")
    expect(api.bootstrap).toHaveBeenCalledTimes(1)
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
  })

  it("does not recheck the saved OMP path while another executable path is unsaved", async () => {
    const missing = { ...bootstrap.runtime, ompAvailable: false, ompVersion: null }
    const savedExecutable = "C:/fixture/missing-omp.exe"
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: { ...bootstrap.settings, ompExecutable: savedExecutable },
      runtime: missing,
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    const retry = element(".runtime-card > button")
    expect(retry.disabled).toBe(false)
    const input = element<HTMLInputElement>("#omp-executable")
    const setExecutable = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })

    setExecutable("C:/fixture/installed/omp.exe")
    expect(retry.disabled).toBe(true)
    expect(element(".runtime-card").textContent).toContain(t("ru", "ompRecheckSavePathFirst"))
    expect(element(".settings-actions .primary").disabled).toBe(false)
    act(() => retry.click())
    expect(invokeMock.mock.calls.some(([command]) => command === "recheck_omp_runtime")).toBe(false)
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()

    setExecutable(savedExecutable)
    expect(retry.disabled).toBe(false)
    expect(element(".runtime-card").textContent).not.toContain(t("ru", "ompRecheckSavePathFirst"))
  })

  it.each([null, "", "   "])(
    "allows rechecking an auto-detected OMP path with an unrelated draft (%j)",
    async (ompExecutable) => {
      const missing = { ...bootstrap.runtime, ompAvailable: false, ompVersion: null }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, ompExecutable },
        runtime: missing,
      })
      invokeMock.mockImplementation(async (command: string) =>
        command === "recheck_omp_runtime" ? missing : undefined,
      )
      await act(async () => root.render(<App />))
      await act(async () => element(".runtime-pill").click())
      chooseLanguage("en")
      const retry = element(".runtime-card > button")
      expect(retry.disabled).toBe(false)
      expect(element(".runtime-card").textContent).not.toContain(t("en", "ompRecheckSavePathFirst"))
      await act(async () => retry.click())
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "recheck_omp_runtime"),
      ).toHaveLength(1)
      expect(element<HTMLSelectElement>("#language-select").value).toBe("en")
      expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    },
  )

  it("retains a newly rechecked runtime when an older session refresh completes", async () => {
    const runtimeResult = deferred<BootstrapPayload["runtime"]>()
    const discoverySnapshot = deferred<BootstrapPayload>()
    const missing = { ...bootstrap.runtime, ompAvailable: false, ompVersion: null }
    const initial = { ...bootstrap, runtime: missing }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    invokeMock.mockImplementation((command: string) =>
      command === "recheck_omp_runtime" ? runtimeResult.promise : Promise.resolve(undefined),
    )
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    const discovered = {
      ...initial.sessions[0],
      id: "new-discovered-session",
      filePath: "C:/fixture/Project/newly-discovered.jsonl",
      title: "New background discovery",
    }
    vi.mocked(api.bootstrap).mockReturnValueOnce(discoverySnapshot.promise)
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receive({
        event: "pty-session",
        id: 1,
        payload: { terminalId: "background-terminal", session: discovered },
      }),
    )
    expect(api.bootstrap).toHaveBeenCalledTimes(2)
    await act(async () => element(".runtime-card > button").click())
    await act(async () =>
      runtimeResult.resolve({ ...bootstrap.runtime, ompAvailable: true, ompVersion: "98.7.6" }),
    )
    expect(element(".runtime-pill").textContent).toContain("98.7.6")
    await act(async () => discoverySnapshot.resolve(initial))
    expect(element(".runtime-pill").textContent).toContain("98.7.6")
    await act(async () => element(".settings-actions .secondary").click())
    expect(container.textContent).toContain("New background discovery")
  })

  it("ignores OMP recheck completion after a newer settings save begins", async () => {
    const pending = deferred<BootstrapPayload["runtime"]>()
    const save = deferred<SettingsSavePayload>()
    const missing = { ...bootstrap.runtime, ompAvailable: false, ompVersion: null }
    const initial = { ...bootstrap, runtime: missing }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(save.promise)
    invokeMock.mockImplementation((command: string) =>
      command === "recheck_omp_runtime" ? pending.promise : Promise.resolve(undefined),
    )
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    act(() => element(".runtime-card > button").click())
    chooseLanguage("en")
    act(() => element(".settings-actions .primary").click())
    expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
    await act(async () =>
      pending.resolve({ ...bootstrap.runtime, ompAvailable: true, ompVersion: "98.7.6" }),
    )
    expect(element(".runtime-pill").textContent).not.toContain("98.7.6")
    await act(async () =>
      save.resolve({
        bootstrap: { ...initial, settings: { ...initial.settings, language: "en" } },
        ompConfig: null,
      }),
    )
    expect(element(".runtime-pill").textContent).toContain(t("en", "ompUnavailable"))
  })

  it("DOT012: Save → Cancel → reopen preserves a new draft while committed settings beat late Refresh", async () => {
    const oldRefresh = deferred<BootstrapPayload>()
    const save = deferred<SettingsSavePayload>()
    vi.mocked(api.bootstrap)
      .mockResolvedValueOnce(bootstrap)
      .mockReturnValueOnce(oldRefresh.promise)
    vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(save.promise)
    await act(async () => root.render(<App />))
    act(() => element<HTMLButtonElement>(`button[title="${t("ru", "refresh")}"]`).click())
    await act(async () => element(".runtime-pill").click())
    act(() => element<HTMLInputElement>("#desktop-update-prereleases").click())
    chooseDesktopTheme("light")
    act(() => element(".settings-actions .primary").click())
    await act(async () => element(".settings-actions .secondary").click())
    await act(async () => element(".runtime-pill").click())
    // Explicit dirty false, even though false is also the previous committed baseline.
    act(() => element<HTMLInputElement>("#desktop-update-prereleases").click())
    act(() => element<HTMLInputElement>("#desktop-update-prereleases").click())
    chooseLanguage("en")
    const committed = {
      ...bootstrap,
      settings: {
        ...bootstrap.settings,
        desktopUpdatePrereleases: true,
        desktopTheme: "light" as const,
      },
    }
    await act(async () => save.resolve({ bootstrap: committed, ompConfig: null }))
    expect(document.documentElement.dataset.desktopTheme).toBe("light")
    expect(element<HTMLSelectElement>("#desktop-theme-select").value).toBe("light")
    expect(element<HTMLInputElement>("#desktop-update-prereleases").checked).toBe(false)
    expect(element<HTMLSelectElement>("#language-select").value).toBe("en")
    await act(async () => oldRefresh.resolve(bootstrap))
    expect(document.documentElement.dataset.desktopTheme).toBe("light")
    expect(element<HTMLInputElement>("#desktop-update-prereleases").checked).toBe(false)
    expect(element<HTMLInputElement>("#omp-executable").value).toBe("")
    expect(element<HTMLInputElement>("#app-font-family").value).toBe(
      bootstrap.settings.appFontFamily,
    )
    await act(async () => element(".settings-actions .secondary").click())
    await act(async () => element(".runtime-pill").click())
    expect(element<HTMLInputElement>("#desktop-update-prereleases").checked).toBe(true)
    expect(element<HTMLSelectElement>("#language-select").value).toBe("ru")
    expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.saveSettingsBundle).mock.calls[0][0].update).toMatchObject({
      desktopUpdatePrereleases: true,
      desktopTheme: "light",
    })
  })

  it.each(["committed", "unchanged", "notReady"] as const)(
    "reconciles %s Save IPC errors read-only and preserves a newer dirty draft",
    async (outcome) => {
      const save = deferred<SettingsSavePayload>()
      const reconciled = deferred<DesktopUpdateStatus>()
      const actual =
        outcome === "committed"
          ? {
              ...bootstrap,
              settings: {
                ...bootstrap.settings,
                desktopUpdatePrereleases: true,
                desktopTheme: "light" as const,
              },
            }
          : bootstrap
      vi.mocked(api.bootstrap).mockResolvedValueOnce(bootstrap).mockResolvedValue(actual)
      vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(save.promise)
      vi.mocked(api.desktopUpdateReconcileSettings).mockReturnValueOnce(reconciled.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".runtime-pill").click())
      act(() => element<HTMLInputElement>("#desktop-update-prereleases").click())
      chooseDesktopTheme("light")
      act(() => element(".settings-actions .primary").click())
      await act(async () => element(".settings-actions .secondary").click())
      await act(async () => element(".runtime-pill").click())
      chooseLanguage("en")
      const receive = vi
        .mocked(listen)
        .mock.calls.find(
          ([event]) => event === "desktop-update-state",
        )![1] as EventCallback<DesktopUpdateStatus>
      act(() =>
        receive({
          event: "desktop-update-state",
          id: 1,
          payload: {
            ...desktopUpdate,
            revision: "2",
            policyState: "uncertain",
            includePrereleases: null,
            update: null,
          },
        }),
      )
      expect(container.querySelector(".update-toast")).toBeNull()
      await act(async () => save.reject(new Error("Synthetic post-commit IPC error")))
      expect(api.desktopUpdateReconcileSettings).toHaveBeenCalledTimes(1)
      expect(api.bootstrap).toHaveBeenCalledTimes(1)
      const policy: DesktopUpdateStatus =
        outcome === "notReady"
          ? {
              ...desktopUpdate,
              revision: "3",
              policyState: "notReady",
              includePrereleases: null,
              update: null,
            }
          : {
              ...desktopUpdate,
              revision: "3",
              includePrereleases: outcome === "committed",
              update: null,
            }
      await act(async () => {
        if (outcome === "notReady")
          reconciled.reject(new Error("Synthetic policy read unavailable"))
        else reconciled.resolve(policy)
      })
      act(() => receive({ event: "desktop-update-state", id: 2, payload: policy }))
      act(() => updaterAction.install!())
      expect(api.bootstrap).toHaveBeenCalledTimes(2)
      expect(element<HTMLInputElement>("#desktop-update-prereleases").checked).toBe(
        outcome === "committed",
      )
      expect(element<HTMLSelectElement>("#language-select").value).toBe("en")
      expect(element<HTMLInputElement>("#session-root").value).toBe("")
      expect(element<HTMLInputElement>("#app-font-family").value).toBe(
        bootstrap.settings.appFontFamily,
      )
      expect(container.querySelector(".settings-save-status")?.textContent).not.toContain(
        t("en", "settingsSaveSucceeded"),
      )
      expect(document.body.textContent).toContain("Synthetic post-commit IPC error")
      expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
      expect(installClientUpdate).not.toHaveBeenCalled()
    },
  )

  it.each(["ru", "en"] as const)(
    "marks committed %s bootstrap language and restores the previous document attribute",
    async (language) => {
      document.documentElement.lang = "fr"
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
      })
      await act(async () =>
        root.render(
          <StrictMode>
            <App />
          </StrictMode>,
        ),
      )
      expect(document.documentElement.lang).toBe(language)
      expect(api.saveSettingsBundle).not.toHaveBeenCalled()
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () => root.render(null))
      expect(document.documentElement.getAttribute("lang")).toBe("fr")
    },
  )

  it("restores an absent document language after cleanup", async () => {
    document.documentElement.removeAttribute("lang")
    await act(async () =>
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    )
    expect(document.documentElement.lang).toBe("ru")
    await act(async () => root.render(null))
    expect(document.documentElement.hasAttribute("lang")).toBe(false)
  })

  it("marks committed zh bootstrap language with the zh-CN tag", async () => {
    document.documentElement.lang = "fr"
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: { ...bootstrap.settings, language: "zh" },
    })
    await act(async () =>
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    )
    expect(document.documentElement.lang).toBe("zh-CN")
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(document.documentElement.getAttribute("lang")).toBe("fr")
  })

  it.each([
    ["ru", "en"],
    ["en", "ru"],
  ] as const)("keeps %s after failed/cancelled %s draft", async (saved, draft) => {
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: { ...bootstrap.settings, language: saved },
    })
    vi.mocked(api.saveSettingsBundle).mockRejectedValueOnce(new Error("Language Save failed"))
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    chooseLanguage(draft)
    expect(element(".settings-panel").lang).toBe(draft)
    expect(document.documentElement.lang).toBe(saved)
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    await act(async () => element(".settings-actions .primary").click())
    expect(element(".settings-save-error").textContent).toContain("Language Save failed")
    expect(element(".settings-panel").lang).toBe(draft)
    expect(document.documentElement.lang).toBe(saved)
    await act(async () => element(".settings-actions .secondary").click())
    expect(container.querySelector(".settings-panel")).toBeNull()
    expect(document.documentElement.lang).toBe(saved)
    await act(async () => element(".runtime-pill").click())
    expect(element(".settings-panel").lang).toBe(saved)
    expect(element<HTMLSelectElement>("#language-select").value).toBe(saved)
    expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each([
    ["ru", "en"],
    ["en", "ru"],
  ] as const)("commits %s to %s, keeping late drafts", async (saved, submitted) => {
    const initial = { ...bootstrap, settings: { ...bootstrap.settings, language: saved } }
    const pending = deferred<SettingsSavePayload>()
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(pending.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    chooseLanguage(submitted)
    chooseDesktopTheme("light")
    act(() => element(".settings-actions .primary").click())
    chooseLanguage(saved)
    chooseDesktopTheme("system")
    expect(document.documentElement.lang).toBe(saved)
    await act(async () =>
      pending.resolve({
        bootstrap: {
          ...initial,
          settings: { ...initial.settings, language: submitted, desktopTheme: "light" },
        },
        ompConfig: null,
      }),
    )
    expect(document.documentElement.lang).toBe(submitted)
    expect(document.documentElement.dataset.desktopTheme).toBe("light")
    expect(element(".settings-panel").lang).toBe(saved)
    expect(element<HTMLSelectElement>("#language-select").value).toBe(saved)
    expect(element<HTMLSelectElement>("#desktop-theme-select").value).toBe("system")
    expect(element(".settings-save-status").textContent).toBe(t(saved, "settingsSaveSucceeded"))
    expect(element<HTMLButtonElement>(".settings-actions .primary").disabled).toBe(false)
    await act(async () => element(".settings-actions .secondary").click())
    await act(async () => element(".runtime-pill").click())
    expect(element(".settings-panel").lang).toBe(submitted)
    expect(element<HTMLSelectElement>("#language-select").value).toBe(submitted)
    expect(element<HTMLSelectElement>("#desktop-theme-select").value).toBe("light")
    expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  function chooseDesktopTheme(value: "dark" | "light" | "system") {
    act(() => {
      const select = element<HTMLSelectElement>("#desktop-theme-select")
      select.value = value
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }

  it("applies the saved Desktop theme only after successful Save, without terminal commands", async () => {
    const pending = deferred<SettingsSavePayload>()
    vi.mocked(api.saveSettingsBundle).mockReturnValue(pending.promise)
    await act(async () => root.render(<App />))
    expect(document.documentElement.dataset.desktopTheme).toBe("dark")
    await act(async () => element(".runtime-pill").click())
    chooseDesktopTheme("light")
    expect(document.documentElement.dataset.desktopTheme).toBe("dark")
    await act(async () => element(".settings-actions .primary").click())
    expect(document.documentElement.dataset.desktopTheme).toBe("dark")
    expect(api.saveSettingsBundle).toHaveBeenCalledWith({
      update: {
        ompExecutable: null,
        sessionRoot: null,
        language: "ru",
        desktopTheme: "light",
        desktopUpdatePrereleases: false,
        completedAnswersExpandFill: false,
        appFontFamily: "Inter",
        appFontSize: 16,
        terminalFontFamily: "monospace",
        terminalFontSize: 14,
      },
      ompConfig: null,
    })
    await act(async () =>
      pending.resolve({
        bootstrap: { ...bootstrap, settings: { ...bootstrap.settings, desktopTheme: "light" } },
        ompConfig: null,
      }),
    )
    expect(document.documentElement.dataset.desktopTheme).toBe("light")
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.switchTerminal).not.toHaveBeenCalled()
    expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
  })

  it("keeps the applied theme after failed Save and discards a cancelled draft", async () => {
    vi.mocked(api.saveSettingsBundle).mockRejectedValue(new Error("Synthetic save failure"))
    await act(async () => root.render(<App />))
    await act(async () => element(".runtime-pill").click())
    chooseDesktopTheme("light")
    await act(async () => element(".settings-actions .primary").click())
    expect(container.querySelector(".settings-save-error")?.textContent).toContain(
      "Synthetic save failure",
    )
    expect(document.documentElement.dataset.desktopTheme).toBe("dark")
    await act(async () => element(".settings-actions .secondary").click())
    await act(async () => element(".runtime-pill").click())
    expect(element<HTMLSelectElement>("#desktop-theme-select").value).toBe("dark")
    expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
  })

  it("OS changes update System appearance without settings or terminal API writes", async () => {
    let dark = false
    const listeners = new Set<() => void>()
    const query = {
      get matches() {
        return dark
      },
      addEventListener: (_name: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener),
    }
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => query),
    )
    try {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, desktopTheme: "system" },
      })
      await act(async () => root.render(<App />))
      expect(document.documentElement.dataset.desktopTheme).toBe("light")
      const invokeCount = invokeMock.mock.calls.length
      const configCount = vi.mocked(api.loadOmpConfig).mock.calls.length
      for (const value of [true, false, true]) {
        act(() => {
          dark = value
          listeners.forEach((listener) => listener())
        })
        expect(document.documentElement.dataset.desktopTheme).toBe(value ? "dark" : "light")
      }
      expect(api.saveSettingsBundle).not.toHaveBeenCalled()
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(api.switchTerminal).not.toHaveBeenCalled()
      expect(invokeMock).toHaveBeenCalledTimes(invokeCount)
      expect(api.loadOmpConfig).toHaveBeenCalledTimes(configCount)
      await act(async () => element(".runtime-pill").click())
      expect(element<HTMLSelectElement>("#desktop-theme-select").value).toBe("system")
      expect(element<HTMLButtonElement>(".settings-actions .primary").disabled).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("loads the persisted Desktop preference on a new App mount", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: { ...bootstrap.settings, desktopTheme: "light", language: "en" },
    })
    await act(async () => root.render(<App />))
    expect(document.documentElement.dataset.desktopTheme).toBe("light")
    await act(async () => element(".runtime-pill").click())
    expect(element<HTMLSelectElement>("#desktop-theme-select").value).toBe("light")
    expect(container.querySelector('label[for="desktop-theme-select"]')?.textContent).toBe(
      "Interface theme",
    )
    expect(container.querySelector("#desktop-theme-help")?.textContent).toContain(
      "Terminal appearance is configured separately",
    )
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
  })
  it("restores the selected workspace after remount without opening a terminal", async () => {
    let remembered: string | null = null
    const projects = workspacePayload("A", "B")
    vi.mocked(api.bootstrap).mockImplementation(async () => ({
      ...projects,
      settings: { ...projects.settings, lastWorkspace: remembered },
    }))
    vi.mocked(api.saveWorkspaceSelection).mockImplementation(async (path) => {
      remembered = path
    })
    await act(async () => root.render(<App />))
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    await act(async () => root.render(null))
    await act(async () => root.render(<App />))
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(container.textContent).toContain("B session")
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.addWorkspace).not.toHaveBeenCalled()
  })

  it("lets an explicit workspace request override remembered selection", async () => {
    const projects = workspacePayload("A", "B")
    projects.settings = { ...projects.settings, lastWorkspace: "C:/fixture/B" }
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    vi.mocked(api.addWorkspace).mockResolvedValue(projects)
    await act(async () => root.render(<App />))
    expect(element(".project-item.is-active").textContent).toContain("B")
    await act(async () => requestWorkspace("A"))
    expect(element(".project-item.is-active").textContent).toContain("A")
    expect(api.saveWorkspaceSelection).toHaveBeenLastCalledWith("C:/fixture/A")
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("does not recreate a removed remembered workspace on refresh or remount", async () => {
    const projects = workspacePayload("A", "B")
    projects.settings = { ...projects.settings, lastWorkspace: "C:/fixture/B" }
    const removed = workspacePayload("A")
    // Even a stale remembered value is only a hint within the visible workspace list.
    removed.settings = { ...projects.settings, hiddenWorkspaces: ["C:/fixture/B"] }
    vi.mocked(api.bootstrap).mockResolvedValueOnce(projects).mockResolvedValue(removed)
    vi.mocked(api.removeWorkspace).mockResolvedValue(removed)
    await act(async () => root.render(<App />))
    await act(async () => element(".project-item-row.is-active .project-remove").click())
    expect(element(".project-item.is-active").textContent).toContain("A")
    await act(async () => root.render(null))
    await act(async () => root.render(<App />))
    expect(element(".project-item.is-active").textContent).toContain("A")
    expect(container.querySelectorAll(".project-item")).toHaveLength(1)
    expect(api.addWorkspace).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  async function startProjectRename(name: string, replacement: string) {
    const row = element(`.project-item[aria-label^="${name},"]`).closest(".project-item-row")!
    await act(async () => row.querySelector<HTMLButtonElement>(".project-actions button")!.click())
    const input = element<HTMLInputElement>(".project-rename")
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        replacement,
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return input
  }

  function pressRenameEnter(input: HTMLInputElement) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  }

  it.each([
    ["Enter", { isComposing: true }],
    ["Escape", { isComposing: true }],
    ["Enter", { keyCode: 229 }],
    ["Escape", { keyCode: 229 }],
  ] as const)("keeps project IME %s %j inside the rename editor", async (key, composition) => {
    await workspaceBackend(bootstrap)
    await act(async () => root.render(<App />))
    const input = await startProjectRename("Fixture", "にほん")
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...composition,
    })
    await act(async () => input.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(false)
    expect(container.querySelector(".project-rename")).toBe(input)
    expect(input.value).toBe("にほん")
    expect(document.activeElement).toBe(input)
    expect(invokeMock.mock.calls.filter(([command]) => command === "rename_workspace")).toEqual([])

    act(() => {
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "日本")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => pressRenameEnter(input))
    expect(container.querySelector(".project-rename")).toBeNull()
    expect(projectNames()).toEqual(["日本"])
    expect(invokeMock.mock.calls.filter(([command]) => command === "rename_workspace")).toEqual([
      ["rename_workspace", { path: bootstrap.workspaces[0].path, name: "日本" }, undefined],
    ])
    expect(document.activeElement).toBe(element(".project-actions button"))
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each(["Escape", "blur"] as const)(
    "preserves ordinary project %s after repeated composition keys",
    async (finish) => {
      await workspaceBackend(bootstrap)
      await act(async () => root.render(<App />))
      const input = await startProjectRename("Fixture", "日本")
      await act(async () => {
        for (const key of ["Enter", "Escape", "Enter"]) {
          input.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, isComposing: true }),
          )
        }
      })
      expect(container.querySelector(".project-rename")).toBe(input)
      expect(invokeMock.mock.calls.filter(([command]) => command === "rename_workspace")).toEqual(
        [],
      )
      await act(async () => {
        input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
        if (finish === "Escape") {
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        } else {
          element(".runtime-pill").focus()
        }
      })
      expect(container.querySelector(".project-rename")).toBeNull()
      expect(projectNames()).toEqual([finish === "Escape" ? "Fixture" : "日本"])
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "rename_workspace"),
      ).toHaveLength(finish === "Escape" ? 0 : 1)
      expect(document.activeElement).toBe(
        element(finish === "Escape" ? ".project-actions button" : ".runtime-pill"),
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each([
    ["expanded", "Renamed"],
    ["expanded", "Fixture"],
    ["expanded", "   "],
    ["collapsed", "Renamed"],
    ["collapsed", "Fixture"],
    ["collapsed", "   "],
  ] as const)("restores focus after %s project Rename Enter with %j", async (mode, name) => {
    await workspaceBackend({ ...bootstrap, settings: { ...bootstrap.settings, railMode: mode } })
    await act(async () => root.render(<App />))
    const input = await startProjectRename("Fixture", name)
    expect(document.activeElement).toBe(input)
    await act(async () => pressRenameEnter(input))
    expect(container.querySelector(".project-rename")).toBeNull()
    expect(document.activeElement).toBe(
      element(mode === "collapsed" ? "button.project-item" : ".project-actions button"),
    )
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "rename_workspace"),
    ).toHaveLength(name === "Renamed" ? 1 : 0)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("submits repeated Enter/blur only once while project rename is pending", async () => {
    const backend = await workspaceBackend(bootstrap)
    const deliver = backend.hold("rename_workspace", bootstrap.workspaces[0].path)
    await act(async () => root.render(<App />))
    const input = await startProjectRename("Fixture", "Renamed")
    act(() => {
      pressRenameEnter(input)
      pressRenameEnter(input)
    })
    act(() => input.blur())
    await act(async () => deliver())
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "rename_workspace"),
    ).toHaveLength(1)
    expect(projectNames()).toEqual(["Renamed"])
    expect(document.activeElement).toBe(element(".project-actions button"))
  })

  it.each(["focus", "pointer"] as const)(
    "does not reclaim focus after pending project Enter and newer outside %s intent",
    async (intent) => {
      const backend = await workspaceBackend(bootstrap)
      const deliver = backend.hold("rename_workspace", bootstrap.workspaces[0].path)
      await act(async () => root.render(<App />))
      const input = await startProjectRename("Fixture", "Renamed")
      act(() => pressRenameEnter(input))
      act(() => {
        const outside = element(".runtime-pill")
        if (intent === "focus") outside.focus()
        else outside.dispatchEvent(new Event("pointerdown", { bubbles: true }))
        ;(document.activeElement as HTMLElement).blur()
      })
      await act(async () => deliver())
      expect(projectNames()).toEqual(["Renamed"])
      expect(document.activeElement).toBe(document.body)
    },
  )

  it("discards a failed Enter focus claim before ordinary blur retries the project write", async () => {
    const backend = await workspaceBackend(bootstrap)
    const fail = backend.hold(
      "rename_workspace",
      bootstrap.workspaces[0].path,
      new Error("Rename failed"),
    )
    await act(async () => root.render(<App />))
    const input = await startProjectRename("Fixture", "Renamed")
    act(() => pressRenameEnter(input))
    await act(async () => fail())
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe("Renamed")
    expect(container.textContent).toContain("Rename failed")
    const renamed = {
      ...bootstrap,
      workspaces: bootstrap.workspaces.map((workspace) => ({ ...workspace, name: "Renamed" })),
    }
    // The held failure above is persistent; replace it with the explicit successful retry backend.
    invokeMock.mockImplementation((command) => {
      if (command === "rename_workspace" || command === "bootstrap") return Promise.resolve(renamed)
      throw new Error(`Unexpected rename retry command: ${command}`)
    })
    await act(async () => input.blur())
    expect(container.querySelector(".project-rename")).toBeNull()
    expect(projectNames()).toEqual(["Renamed"])
    expect(document.activeElement).toBe(document.body)
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "rename_workspace"),
    ).toHaveLength(2)
  })

  it("retains a newer project draft after an older Enter submission completes", async () => {
    const backend = await workspaceBackend(bootstrap)
    const deliver = backend.hold("rename_workspace", bootstrap.workspaces[0].path)
    await act(async () => root.render(<App />))
    const input = await startProjectRename("Fixture", "Submitted")
    act(() => pressRenameEnter(input))
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "New draft",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => deliver())
    expect(element<HTMLInputElement>(".project-rename")).toBe(input)
    expect(input.value).toBe("New draft")
    expect(document.activeElement).toBe(input)
    await act(async () => input.blur())
    expect(projectNames()).toEqual(["New draft"])
    expect(document.activeElement).toBe(document.body)
  })

  it("does not close or refocus a new project's editor on an older Enter completion", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const deliver = backend.hold("rename_workspace", "C:/fixture/A")
    await act(async () => root.render(<App />))
    const first = await startProjectRename("A", "Saved A")
    act(() => pressRenameEnter(first))
    const next = await startProjectRename("B", "Draft B")
    await act(async () => deliver())
    expect(element<HTMLInputElement>(".project-rename")).toBe(next)
    expect(next.value).toBe("Draft B")
    expect(document.activeElement).toBe(next)
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "rename_workspace"),
    ).toHaveLength(1)
  })

  it("keeps both committed workspace renames when the first response is delayed", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const deliverFirst = backend.hold("rename_workspace", "C:/fixture/A")
    await act(async () => root.render(<App />))
    await renameProject("A", "Renamed A")
    await renameProject("B", "Renamed B")
    // Parallel IPC commits B before delivering A's stale snapshot. A serialized backend
    // starts B after this release instead; both schedules must preserve both user edits.
    await act(async () => deliverFirst())
    expect(projectNames()).toEqual(["Renamed A", "Renamed B"])
    await act(async () => element('.project-item[aria-label^="Renamed B,"]').click())
    expect(container.textContent).toContain("B session")
  })

  it("moves favorites to the top without selecting them or launching OMP", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const release = backend.hold("set_workspace_favorite", "C:/fixture/B")
    await act(async () => root.render(<App />))
    const favorite = container.querySelectorAll<HTMLButtonElement>(".project-favorite")[1]
    favorite.focus()
    await act(async () => favorite.click())
    expect(favorite.getAttribute("aria-pressed")).toBe("false")
    expect(favorite.getAttribute("aria-disabled")).toBe("true")
    await act(async () => release())
    expect(projectNames()).toEqual(["B", "A"])
    expect(element(".project-item.is-active").textContent).toContain("A")
    expect(favorite.getAttribute("aria-pressed")).toBe("true")
    expect(document.activeElement).toBe(favorite)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("keeps an offline favorite manageable without selecting or opening it", async () => {
    const data = workspacePayload("Offline", "Active")
    data.workspaces[0] = {
      ...data.workspaces[0],
      pinned: false,
      favorite: true,
      favoriteUnavailable: true,
      sessionCount: 0,
    }
    await workspaceBackend(data)
    await act(async () => root.render(<App />))
    const [row, toggle] = [
      element<HTMLButtonElement>('.project-item[aria-label^="Offline,"]'),
      element<HTMLButtonElement>('.project-favorite[aria-pressed="true"]'),
    ]
    expect(row.disabled).toBe(true)
    expect(element(".project-item.is-active").textContent).toContain("Active")
    toggle.focus()
    await act(async () => toggle.click())
    expect(projectNames()).toEqual(["Active"])
    expect(document.activeElement).toBe(element(".rail-open-folder"))
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("queues a favorite behind an earlier pending project removal", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B", "C"))
    const release = backend.hold("remove_workspace", "C:/fixture/A")
    await act(async () => root.render(<App />))
    await act(async () => element(".project-item-row.is-active .project-remove").click())
    const favorite = container.querySelectorAll<HTMLButtonElement>(".project-favorite")[2]
    await act(async () => favorite.click())
    expect(invokeMock.mock.calls.some(([verb]) => verb === "set_workspace_favorite")).toBe(false)
    await act(async () => release())
    expect(projectNames()).toEqual(["C", "B"])
    expect(favorite.getAttribute("aria-pressed")).toBe("true")
  })

  it("leaves the project list and favorite unchanged when saving fails", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const release = backend.hold(
      "set_workspace_favorite",
      "C:/fixture/B",
      new Error("Favorites full"),
    )
    await act(async () => root.render(<App />))
    const favorite = container.querySelectorAll<HTMLButtonElement>(".project-favorite")[1]
    await act(async () => favorite.click())
    await act(async () => release())
    expect(projectNames()).toEqual(["A", "B"])
    expect(favorite.getAttribute("aria-pressed")).toBe("false")
    expect(favorite.getAttribute("aria-disabled")).toBe("false")
    expect(container.textContent).toContain("Favorites full")
  })

  it("does not resurrect a removed workspace or lose a concurrent addition", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const deliverRemoval = backend.hold("remove_workspace", "C:/fixture/A")
    await act(async () => root.render(<App />))
    await act(async () => element(".project-item-row.is-active .project-remove").click())
    await act(async () => requestWorkspace("C"))
    await act(async () => deliverRemoval())
    expect(projectNames()).toEqual(["B", "C"])
    expect(element(".project-item.is-active").textContent).toContain("C")
    expect(container.textContent).toContain("C session")
  })

  it.each([
    { key: "Enter", isComposing: true, keyCode: 13 },
    { key: "Escape", isComposing: true, keyCode: 27 },
    { key: "Enter", isComposing: false, keyCode: 229 },
    { key: "Escape", isComposing: false, keyCode: 229 },
  ])("does not finish session rename on IME $key ($isComposing/$keyCode)", async (keys) => {
    invokeMock.mockResolvedValue({
      ...bootstrap,
      sessions: bootstrap.sessions.map((session) => ({
        ...session,
        title: "東京の計画",
        pinnedTitle: "東京の計画",
      })),
    })
    await act(async () => root.render(<App />))
    await act(async () =>
      element(`[title="${t(bootstrap.settings.language, "editFixedTitle")}"]`).click(),
    )
    const input = element<HTMLInputElement>(".session-rename")
    const changeTitle = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    }
    await act(async () => changeTitle("とうきょう"))
    const composingKey = new KeyboardEvent("keydown", {
      ...keys,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => input.dispatchEvent(composingKey))
    expect(invokeMock).not.toHaveBeenCalled()
    expect(composingKey.defaultPrevented).toBe(false)
    expect(container.querySelector(".session-rename")).toBe(input)
    expect(input.value).toBe("とうきょう")
    expect(document.activeElement).toBe(input)

    await act(async () => changeTitle("東京の計画"))
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    )
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith(
      "set_session_title_pin",
      { path: bootstrap.sessions[0].filePath, title: "東京の計画" },
      undefined,
    )
    expect(container.querySelector(".session-rename")).toBeNull()
    expect(container.querySelector(".session-select strong")?.textContent).toBe("東京の計画")
    expect(document.activeElement).toBe(container.querySelector(".session-select"))
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("retains a failed session rename for retry and submits an unchanged pending draft only once", async () => {
    const pending = deferred<BootstrapPayload>()
    invokeMock.mockReturnValue(pending.promise)
    await act(async () => root.render(<App />))
    await act(async () =>
      element(`[title="${t(bootstrap.settings.language, "editFixedTitle")}"]`).click(),
    )
    const input = element<HTMLInputElement>(".session-rename")
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Retry title",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(invokeMock).toHaveBeenCalledTimes(1)
    await act(async () => pending.reject(new Error("Session rename could not be saved")))
    expect(element<HTMLInputElement>(".session-rename").value).toBe("Retry title")
    expect(container.textContent).toContain("Session rename could not be saved")
    invokeMock.mockResolvedValue({
      ...bootstrap,
      sessions: bootstrap.sessions.map((session) => ({
        ...session,
        title: "Retry title",
        pinnedTitle: "Retry title",
      })),
    })
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    )
    expect(container.querySelector(".session-rename")).toBeNull()
    expect(container.querySelector(".session-select strong")?.textContent).toBe("Retry title")
  })

  it("preserves a successful workspace write when an overlapping rename later fails", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const deliverSuccess = backend.hold("rename_workspace", "C:/fixture/A")
    const deliverFailure = backend.hold(
      "rename_workspace",
      "C:/fixture/B",
      new Error("Workspace rename could not be saved"),
    )
    await act(async () => root.render(<App />))
    await renameProject("A", "Saved A")
    await renameProject("B", "Unsaved B")
    await act(async () => deliverSuccess())
    await act(async () => deliverFailure())
    expect(container.textContent).toContain("Workspace rename could not be saved")
    const draft = element<HTMLInputElement>(".project-rename")
    expect(draft.value).toBe("Unsaved B")
    await act(async () =>
      draft.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(projectNames()).toEqual(["Saved A", "B"])
    await act(async () => element('.project-item[aria-label^="Saved A,"]').click())
    expect(container.textContent).toContain("A session")
  })

  it("keeps a manual project selection made while a workspace rename is pending", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const deliverRename = backend.hold("rename_workspace", "C:/fixture/A")
    await act(async () => root.render(<App />))
    await renameProject("A", "Renamed A")
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    await act(async () => deliverRename())
    expect(projectNames()).toEqual(["Renamed A", "B"])
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(container.textContent).toContain("B session")
  })

  it("copy recovery accepts native string language and retains App's existing fallback", async () => {
    const snapshot = { ...bootstrap, settings: { ...bootstrap.settings, language: "de" } }
    invokeMock.mockResolvedValue({
      bootstrap: snapshot,
      items: [
        {
          sourcePath: bootstrap.sessions[0].filePath,
          destinationPath: bootstrap.sessions[0].filePath,
          status: "skipped",
          message: null,
        },
      ],
    })
    vi.mocked(open).mockResolvedValue("C:/fixture/project")
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
    )
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    expect(
      container.querySelector('[aria-labelledby="session-copy-title"] [role="alert"]'),
    ).toBeNull()
    expect(element('[aria-labelledby="session-copy-title"] [role="status"]').textContent).toBe(
      t("ru", "skipped"),
    )
    expect(element(".session-select").textContent).toContain("Fixture session")
  })

  it("copies into a known project only after explicit confirmation without opening a folder picker", async () => {
    const target = {
      ...bootstrap.workspaces[0],
      key: "target",
      path: "C:/fixture/target",
      name: "Target",
    }
    const offline = {
      ...target,
      key: "offline-favorite",
      path: "C:/fixture/offline-favorite",
      name: "Offline Favorite",
      favorite: true,
      favoriteUnavailable: true,
    }
    const initial = {
      ...bootstrap,
      settings: { ...bootstrap.settings, language: "en" as const },
      workspaces: [...bootstrap.workspaces, target, offline],
    }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    const original = initial.sessions[0]
    const copied = {
      ...original,
      id: "known-copy",
      cwd: target.path,
      projectKey: target.key,
      filePath: "C:/fixture/sessions/known-copy.jsonl",
    }
    invokeMock.mockResolvedValue({
      bootstrap: { ...initial, sessions: [...initial.sessions, copied] },
      items: [
        {
          sourcePath: original.filePath,
          destinationPath: copied.filePath,
          status: "imported",
          message: null,
        },
      ],
    })
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Copy session to another project"]').click())
    const selector = element(".session-copy-project-field select") as HTMLSelectElement
    expect(selector.value).toBe("")
    expect(Array.from(selector.options, (option) => option.value)).not.toContain(offline.path)
    await act(async () => {
      selector.value = target.path
      selector.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toEqual([])
    expect(open).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toEqual([
      [
        "import_sessions",
        { requests: [{ path: original.filePath, targetCwd: target.path, mode: "skip" }] },
        undefined,
      ],
    ])
    expect(element(".project-item.is-active").textContent).toContain("Target")
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each(settingsWire)(
    "copy recovery accepts actual Rust warning combinations %j",
    async (settings) => {
      const initial = { ...bootstrap, settings: { ...bootstrap.settings, language: "en" as const } }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      const original = initial.sessions[0]
      const copied = {
        ...original,
        id: "wire-copy",
        cwd: "C:/fixture/live",
        projectKey: "live",
        filePath: "C:/fixture/sessions/wire-copy.jsonl",
      }
      invokeMock.mockResolvedValue({
        bootstrap: {
          ...initial,
          settings,
          workspaces: [
            ...initial.workspaces,
            { ...initial.workspaces[0], key: "live", path: copied.cwd, name: "Live" },
          ],
          sessions: [...initial.sessions, copied],
        },
        items: [
          {
            sourcePath: original.filePath,
            destinationPath: copied.filePath,
            status: "imported",
            message: null,
          },
        ],
      })
      vi.mocked(open).mockResolvedValue(copied.cwd)
      await act(async () => root.render(<App />))
      await act(async () => element('[title="Copy session to another project"]').click())
      await act(async () =>
        element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
      )
      await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
      expect(
        container.querySelector('[aria-labelledby="session-copy-title"] [role="alert"]'),
      ).toBeNull()
      expect(element('[aria-labelledby="session-copy-title"] [role="status"]').textContent).toBe(
        "Copies created",
      )
      expect(element(".project-item.is-active").textContent).toContain("Live")
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["updatedAt", "lastActive"] as const)(
    "copy recovery rejects Date-invalid %s before damaging App",
    async (field) => {
      const snapshot = structuredClone(bootstrap)
      if (field === "updatedAt") snapshot.sessions[0].updatedAt = 1e16
      else snapshot.workspaces[0].lastActive = 1e16
      invokeMock.mockResolvedValue({
        bootstrap: snapshot,
        items: [
          {
            sourcePath: bootstrap.sessions[0].filePath,
            destinationPath: "/new.jsonl",
            status: "imported",
            message: null,
          },
        ],
      })
      vi.mocked(open).mockResolvedValue("C:/fixture/B")
      await act(async () => root.render(<App />))
      await act(async () => element('[title="Копия сессии в другом проекте"]').click())
      await act(async () =>
        element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
      )
      await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
      expect(
        element('[aria-labelledby="session-copy-title"] [role="alert"]').textContent,
      ).toContain("не подтверждён")
      expect(
        container.querySelector('[aria-labelledby="session-copy-title"] [role="status"]'),
      ).toBeNull()
      expect(element(".session-select").textContent).toContain("Fixture session")
      expect(element(".project-item.is-active").textContent).toContain("Fixture")
    },
  )

  it.each([
    null,
    {},
    { sessions: null },
    { sessions: [] },
    { ...bootstrap, settings: {} },
    { ...bootstrap, runtime: {} },
    { ...bootstrap, sessions: null },
    { ...bootstrap, workspaces: null },
    { ...bootstrap, settings: { ...bootstrap.settings, proxyProviders: null } },
    { ...bootstrap, runtime: null },
    { ...bootstrap, workspaces: [null] },
    { ...bootstrap, sessions: [{ ...bootstrap.sessions[0], title: {} }] },
    { ...bootstrap, sessionWarnings: [{ path: "synthetic", message: {} }] },
  ])(
    "copy recovery rejects an unusable bootstrap %j and keeps the working App",
    async (snapshot) => {
      invokeMock.mockResolvedValue({
        bootstrap: snapshot,
        items: [
          {
            sourcePath: bootstrap.sessions[0].filePath,
            destinationPath: "/new.jsonl",
            status: "imported",
            message: null,
          },
        ],
      })
      vi.mocked(open).mockResolvedValue("C:/fixture/B")
      await act(async () => root.render(<App />))
      await act(async () => element('[title="Копия сессии в другом проекте"]').click())
      await act(async () =>
        element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
      )
      await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
      expect(
        element('[aria-labelledby="session-copy-title"] [role="alert"]').textContent,
      ).toContain("не подтверждён")
      expect(
        container.querySelector('[aria-labelledby="session-copy-title"] [role="status"]'),
      ).toBeNull()
      expect(element('[aria-labelledby="session-copy-title"] .primary').disabled).toBe(true)
      expect(element(".project-item.is-active").textContent).toContain("Fixture")
      expect(element(".session-select").textContent).toContain("Fixture session")
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "import_sessions"),
      ).toHaveLength(1)
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () =>
        element('[aria-labelledby="session-copy-title"] .settings-actions .secondary').click(),
      )
      expect(element(".session-select").textContent).toContain("Fixture session")
    },
  )

  it("guards app shortcuts and restores the file-reference trigger even when the click did not focus it", async () => {
    await act(async () => root.render(<App />))
    const opener = element<HTMLButtonElement>('[aria-label="Ссылки на файлы для OMP"]')
    const other = element<HTMLButtonElement>(".runtime-pill")
    other.focus()
    await act(async () => opener.click())
    const panel = element<HTMLElement>('[aria-labelledby="file-reference-title"]')
    expect(document.activeElement).toBe(panel)
    await act(async () => {
      panel.dispatchEvent(
        new KeyboardEvent("keydown", { code: "KeyN", ctrlKey: true, bubbles: true }),
      )
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(panel.isConnected).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it("copy recovery restores destination focus after its original opener disappears", async () => {
    await workspaceBackend(workspacePayload("A", "B"))
    vi.mocked(open).mockResolvedValue("C:/fixture/B")
    await act(async () => root.render(<App />))
    const opener = element('[title="Копия сессии в другом проекте"]')
    act(() => opener.focus())
    await act(async () => opener.click())
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
    )
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    expect(opener.isConnected).toBe(false)
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-actions .secondary').click(),
    )
    expect(document.activeElement).toBe(element(".session-item.is-selected .session-select"))
    expect(document.activeElement?.textContent).toContain("Imported session")
  })

  it("copy recovery does not steal a newer navigation control's focus on close", async () => {
    await workspaceBackend(workspacePayload("A", "B", "C"))
    vi.mocked(open).mockResolvedValue("C:/fixture/B")
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
    )
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    const newer = element('.project-item[aria-label^="C,"]')
    await act(async () => {
      newer.click()
      newer.focus()
    })
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-actions .secondary').click(),
    )
    expect(document.activeElement).toBe(newer)
  })

  it("copy recovery is not opened while its source launch is pending or running", async () => {
    const pending = deferred<TerminalStarted>()
    vi.mocked(api.startTerminal).mockReturnValue(pending.promise)
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Продолжить сессию"]').click())
    expect(element('[title="Копия сессии в другом проекте"]').disabled).toBe(true)
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    expect(container.querySelector('[aria-labelledby="session-copy-title"]')).toBeNull()
    await act(async () => pending.resolve(started))
    expect(element('[title="Копия сессии в другом проекте"]').disabled).toBe(true)
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toHaveLength(
      0,
    )
  })

  it("copy recovery rechecks source status when it changes after opening", async () => {
    const pending = deferred<TerminalStarted>()
    vi.mocked(api.startTerminal).mockReturnValue(pending.promise)
    vi.mocked(open).mockResolvedValue("C:/fixture/B")
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
    )
    // Simulate another app intent while this dialog is already open.
    await act(async () => element('[title="Продолжить сессию"]').click())
    expect(element('[aria-labelledby="session-copy-title"] .primary').disabled).toBe(true)
    await act(async () => pending.resolve(started))
    expect(element('[aria-labelledby="session-copy-title"] .primary').disabled).toBe(true)
    expect(container.textContent).toContain("Закройте её перед копированием")
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toHaveLength(
      0,
    )
  })

  it.each(["mystery", undefined, null, {}, 7])(
    "copy recovery rejects runtime-invalid ACK status %j through the real API",
    async (status) => {
      invokeMock.mockResolvedValue({
        bootstrap,
        items: [
          {
            sourcePath: bootstrap.sessions[0].filePath,
            destinationPath: "/new.jsonl",
            status,
            message: null,
          },
        ],
      })
      vi.mocked(open).mockResolvedValue("C:/fixture/B")
      await act(async () => root.render(<App />))
      await act(async () => element('[title="Копия сессии в другом проекте"]').click())
      await act(async () =>
        element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
      )
      await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
      expect(
        element('[aria-labelledby="session-copy-title"] [role="alert"]').textContent,
      ).toContain("не подтверждён")
      expect(
        container.querySelector('[aria-labelledby="session-copy-title"] [role="status"]'),
      ).toBeNull()
      expect(element('[aria-labelledby="session-copy-title"] .primary').disabled).toBe(true)
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "import_sessions"),
      ).toHaveLength(1)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("copies removed-worktree history only to an explicitly confirmed destination without launch", async () => {
    const original = structuredClone(bootstrap.sessions[0])
    const copied = {
      ...original,
      id: "copied-session",
      cwd: "C:/fixture/live",
      projectKey: "live",
      filePath: "C:/fixture/sessions/copy.jsonl",
    }
    const result = {
      bootstrap: {
        ...bootstrap,
        workspaces: [
          ...bootstrap.workspaces,
          { ...bootstrap.workspaces[0], key: "live", path: copied.cwd, name: "Live" },
        ],
        sessions: [...bootstrap.sessions, copied],
      },
      items: [
        {
          sourcePath: original.filePath,
          destinationPath: copied.filePath,
          status: "imported",
          message: null,
        },
      ],
    }
    invokeMock.mockImplementation((command) =>
      command === "import_sessions" ? Promise.resolve(result) : Promise.resolve(undefined),
    )
    vi.mocked(open).mockResolvedValue(copied.cwd)
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    expect(element('[aria-labelledby="session-copy-title"] .primary').disabled).toBe(true)
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toHaveLength(
      0,
    )
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
    )
    expect(container.textContent).toContain(copied.cwd)
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toHaveLength(
      0,
    )
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    expect(invokeMock).toHaveBeenCalledWith(
      "import_sessions",
      {
        requests: [{ path: original.filePath, targetCwd: copied.cwd, mode: "skip" }],
      },
      undefined,
    )
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.addWorkspace).not.toHaveBeenCalled()
    expect(bootstrap.sessions[0]).toEqual(original)
    expect(element(".project-item.is-active").textContent).toContain("Live")
    expect(container.querySelector(".session-item.is-selected")).not.toBeNull()
  })

  it("opens exactly the new copy only after a separate explicit action", async () => {
    const source = bootstrap.sessions[0]
    const exact = {
      ...source,
      id: "copy-in-reported-path",
      hasMessages: true,
      filePath: "C:/fixture/sessions/fresh-copy.jsonl",
    }
    const sameTitle = {
      ...exact,
      id: "a-different-copy",
      filePath: "C:/fixture/sessions/other-copy.jsonl",
      updatedAt: exact.updatedAt + 1000,
    }
    const result = {
      bootstrap: { ...bootstrap, sessions: [...bootstrap.sessions, sameTitle, exact] },
      items: [
        {
          sourcePath: source.filePath,
          destinationPath: exact.filePath,
          status: "copied",
          committedCopy: {
            id: exact.id,
            cwd: exact.cwd,
            createdAt: exact.createdAt,
            sourceId: source.id,
            sourceCwd: source.cwd,
            writeNonce: "11111111111111111111111111111111",
          },
        },
      ],
    }
    invokeMock.mockImplementation((command) =>
      command === "import_sessions" ? Promise.resolve(result) : Promise.resolve(undefined),
    )
    vi.mocked(open).mockResolvedValue(exact.cwd)
    vi.mocked(api.startTerminal).mockResolvedValueOnce({ ...started, cwd: exact.cwd })
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    const dialog = '[aria-labelledby="session-copy-title"]'
    await act(async () => element(dialog + " .settings-scroll button").click())
    await act(async () => {
      const mode = container.querySelector<HTMLSelectElement>(
        dialog + " .import-mode-field:not(.session-copy-project-field) select",
      )!
      mode.value = "copy"
      mode.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => element(dialog + " .primary").click())
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(element(dialog + " .primary").textContent).toBe("Открыть новую копию")
    await act(async () => element(dialog + " .primary").click())
    expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
      exact.cwd,
      exact.filePath,
      120,
      36,
      null,
      false,
      null,
      undefined,
      {
        id: exact.id,
        cwd: exact.cwd,
        createdAt: exact.createdAt,
        copyWriteNonce: "11111111111111111111111111111111",
      },
    )
    expect(container.querySelector(dialog)).toBeNull()
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "write_terminal")).toHaveLength(0)
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "import_sessions")).toHaveLength(1)
  })

  it("does not navigate back after newer workspace intent during a session copy", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B", "C"))
    const deliver = backend.hold("import_sessions")
    vi.mocked(open).mockResolvedValue("C:/fixture/B")
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Копия сессии в другом проекте"]').click())
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-scroll button').click(),
    )
    await act(async () => element('[aria-labelledby="session-copy-title"] .primary').click())
    await act(async () => element('.project-item[aria-label^="C,"]').click())
    await act(async () => deliver())
    expect(element(".project-item.is-active").textContent).toContain("C")
    expect(api.startTerminal).not.toHaveBeenCalled()
    await act(async () =>
      element('[aria-labelledby="session-copy-title"] .settings-actions .secondary').click(),
    )
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    expect(container.textContent).toContain("Imported session")
  })

  it("keeps a newer manual project selection while applying imported sessions", async () => {
    const backend = await workspaceBackend(workspacePayload("A", "B"))
    const deliverImport = backend.hold("import_sessions")
    vi.mocked(open).mockResolvedValue("C:/fixture/incoming.jsonl")
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Импорт Codex/OMP"]').click())
    await act(async () => element('[aria-labelledby="omp-import-title"] .primary').click())
    await act(async () => element('.project-item[aria-label^="B,"]').click())
    await act(async () => deliverImport())
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(container.textContent).toContain("B session")
    expect(container.querySelector('[aria-labelledby="omp-import-title"]')).toBeNull()
    await act(async () => element('.project-item[aria-label^="A,"]').click())
    expect(container.textContent).toContain("Imported session")
    expect(container.textContent).toContain("A session")
  })

  it("retries only failed Codex imports after a partial copy", async () => {
    const sources = ["C:/fixture/codex/first.jsonl", "C:/fixture/codex/second.jsonl"]
    const requests: ImportSessionRequest[][] = []
    invokeMock.mockImplementation(
      (command: string, args?: { requests?: ImportSessionRequest[] }) => {
        if (command === "list_codex_sessions") {
          return Promise.resolve(
            sources.map((filePath, index) => ({
              id: `codex-${index}`,
              title: `Codex ${index}`,
              cwd: "C:/fixture/project",
              filePath,
              createdAt: "2026-09-27T00:00:00.000Z",
              updatedAt: index,
              model: null,
              preview: "Session transcript",
            })),
          )
        }
        if (command === "import_sessions") {
          const batch = args!.requests!
          requests.push(batch)
          return Promise.resolve({
            bootstrap,
            items: batch.map((request) => ({
              sourcePath: request.path,
              destinationPath:
                request.path === sources[0]
                  ? "C:/fixture/sessions/first.jsonl"
                  : requests.length > 1
                    ? "C:/fixture/sessions/second.jsonl"
                    : null,
              status: request.path === sources[0] || requests.length > 1 ? "copied" : "failed",
              message: request.path === sources[1] && requests.length === 1 ? "Copy failed" : null,
            })),
          } satisfies ImportBatchPayload)
        }
        throw new Error(`Unexpected Codex fixture command: ${command}`)
      },
    )

    await act(async () => root.render(<App />))
    await act(async () => element('[title="Импорт из Codex"]').click())
    const checkboxes = () => [
      ...container.querySelectorAll<HTMLInputElement>(".codex-import-panel .codex-item input"),
    ]
    await act(async () => checkboxes()[0].click())
    await act(async () => checkboxes()[1].click())
    act(() => {
      const mode = element<HTMLSelectElement>(".codex-import-panel .import-mode-field select")
      mode.value = "copy"
      mode.dispatchEvent(new Event("change", { bubbles: true }))
    })

    await act(async () => element(".codex-import-panel .primary").click())
    expect(checkboxes().map((input) => input.checked)).toEqual([false, true])
    expect(container.querySelector(".codex-import-panel")).not.toBeNull()
    await act(async () => element(".codex-import-panel .primary").click())
    expect(requests.map((batch) => batch.map((request) => request.path))).toEqual([
      sources,
      [sources[1]],
    ])
    expect(requests.every((batch) => batch.every((request) => request.mode === "copy"))).toBe(true)
    expect(container.querySelector(".codex-import-panel")).toBeNull()
  })

  describe("Codex discovery ownership", () => {
    type Discovery = Awaited<ReturnType<typeof api.listCodexSessions>>
    const discovered = (id: string): Discovery => [
      {
        id,
        title: `Discovery ${id}`,
        cwd: "C:/fixture/project",
        filePath: `C:/fixture/codex/${id}.jsonl`,
        createdAt: "2026-11-09T00:00:00.000Z",
        updatedAt: 1,
        model: null,
        preview: "Synthetic discovery",
      },
    ]
    const openImport = () => element('[title="Импорт из Codex"]').click()
    const closeImport = () => element(".codex-import-panel .settings-header button").click()
    const selectedInput = () => element<HTMLInputElement>(".codex-item input")

    async function discoveryFixture() {
      const scans: ReturnType<typeof deferred<Discovery>>[] = []
      const list = vi.spyOn(api, "listCodexSessions").mockImplementation(() => {
        const scan = deferred<Discovery>()
        scans.push(scan)
        return scan.promise
      })
      await act(async () =>
        root.render(
          <StrictMode>
            <App />
          </StrictMode>,
        ),
      )
      expect(list).not.toHaveBeenCalled()
      await act(async () => openImport())
      expect(list).toHaveBeenCalledTimes(1)
      return { scans, list }
    }

    it("preserves a newer scan and selection when a closed scan resolves late", async () => {
      const { scans, list } = await discoveryFixture()
      await act(async () => closeImport())
      await act(async () => openImport())
      expect(list).toHaveBeenCalledTimes(2)
      await act(async () => scans[1].resolve(discovered("new")))
      await act(async () => selectedInput().click())
      expect(selectedInput().checked).toBe(true)
      await act(async () => scans[0].resolve(discovered("old")))
      expect(element(".codex-list").textContent).toContain("Discovery new")
      expect(element(".codex-list").textContent).not.toContain("Discovery old")
      expect(selectedInput().checked).toBe(true)
      expect(element<HTMLButtonElement>(".codex-import-panel .primary").disabled).toBe(false)
      expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toEqual([])
    })

    it("keeps the current scan loading after an obsolete scan finishes", async () => {
      const { scans } = await discoveryFixture()
      await act(async () => closeImport())
      await act(async () => openImport())
      await act(async () => scans[0].resolve(discovered("old")))
      expect(element(".codex-list").getAttribute("aria-busy")).toBe("true")
      expect(container.querySelectorAll(".codex-item")).toHaveLength(0)
      expect(element<HTMLButtonElement>(".codex-import-panel .primary").disabled).toBe(true)
      await act(async () => scans[1].resolve(discovered("current")))
      expect(element(".codex-list").getAttribute("aria-busy")).toBe("false")
      expect(element(".codex-list").textContent).toContain("Discovery current")
    })

    it("ignores an obsolete scan error but reports the current error", async () => {
      const { scans } = await discoveryFixture()
      await act(async () => closeImport())
      await act(async () => openImport())
      await act(async () => scans[0].reject(new Error("Obsolete discovery failure")))
      expect(container.textContent).not.toContain("Obsolete discovery failure")
      expect(element(".codex-list").getAttribute("aria-busy")).toBe("true")
      await act(async () => scans[1].reject(new Error("Current discovery failure")))
      expect(container.textContent).toContain("Current discovery failure")
      expect(element(".codex-list").getAttribute("aria-busy")).toBe("false")
    })

    it("does not report a scan failure after the import dialog closes", async () => {
      const { scans } = await discoveryFixture()
      await act(async () => closeImport())
      await act(async () => scans[0].reject(new Error("Closed discovery failure")))
      expect(container.querySelector(".codex-import-panel")).toBeNull()
      expect(container.textContent).not.toContain("Closed discovery failure")
    })

    it("clears a previous selection before a reopened scan can fail", async () => {
      const { scans } = await discoveryFixture()
      await act(async () => scans[0].resolve(discovered("previous")))
      await act(async () => selectedInput().click())
      await act(async () => closeImport())
      await act(async () => openImport())
      expect(container.querySelectorAll(".codex-item")).toHaveLength(0)
      expect(element<HTMLButtonElement>(".codex-import-panel .primary").disabled).toBe(true)
      await act(async () => scans[1].reject(new Error("Current discovery failure")))
      expect(container.querySelectorAll(".codex-item")).toHaveLength(0)
      expect(element<HTMLButtonElement>(".codex-import-panel .primary").disabled).toBe(true)
    })

    it("leaves an already open import view and selection alone on repeated open", async () => {
      const { scans, list } = await discoveryFixture()
      await act(async () => scans[0].resolve(discovered("selected")))
      await act(async () => selectedInput().click())
      await act(async () => openImport())
      expect(list).toHaveBeenCalledTimes(1)
      expect(selectedInput().checked).toBe(true)
      expect(element(".codex-list").getAttribute("aria-busy")).toBe("false")
    })
  })

  async function openImportFeedbackFixture(count = 4) {
    const sources = Array.from({ length: count }, (_, index) => `C:/fixture/codex/${index}.jsonl`)
    const batches: ImportSessionRequest[][] = []
    let outcome: (batch: ImportSessionRequest[]) => Promise<ImportBatchPayload> = async (
      batch,
    ) => ({
      bootstrap,
      items: batch.map((request, index) => ({
        sourcePath: request.path,
        destinationPath: index === 0 ? "C:/fixture/imported.jsonl" : null,
        status: index === 0 ? ("copied" as const) : ("failed" as const),
        message: index === 0 ? null : `Reason for ${request.path}: permission denied`,
      })),
    })
    invokeMock.mockImplementation(
      (command: string, args?: { requests?: ImportSessionRequest[] }) => {
        if (command === "list_codex_sessions")
          return Promise.resolve(
            sources.map((filePath, index) => ({
              id: `codex-feedback-${index}`,
              title: `Feedback ${index}`,
              cwd: "C:/fixture/project",
              filePath,
              createdAt: "2026-10-28T00:00:00.000Z",
              updatedAt: index,
              model: null,
              preview: "Fixture",
            })),
          )
        if (command === "import_sessions") {
          batches.push(args!.requests!)
          return outcome(args!.requests!)
        }
        throw new Error(`Unexpected feedback command: ${command}`)
      },
    )
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Импорт из Codex"]').click())
    await act(async () => element(".codex-import-panel .settings-actions .secondary").click())
    return {
      sources,
      batches,
      setOutcome: (next: typeof outcome) => {
        outcome = next
      },
    }
  }

  it.each(["copied", "failed", "rejected"] as const)(
    "locks individual Codex selections while the submitted batch is pending, then handles %s",
    async (outcome) => {
      const fixture = await openImportFeedbackFixture(2)
      const inputs = () => [...container.querySelectorAll<HTMLInputElement>(".codex-item input")]
      await act(async () => inputs()[1].click())
      const pending = deferred<ImportBatchPayload>()
      fixture.setOutcome(() => pending.promise)
      try {
        await act(async () => element(".codex-import-panel .primary").click())
        expect(fixture.batches[0].map((request) => request.path)).toEqual([fixture.sources[0]])

        await act(async () => {
          inputs()[0].click()
          inputs()[1].click()
        })
        expect(inputs().map((input) => input.checked)).toEqual([true, false])
        expect(inputs().every((input) => input.disabled)).toBe(true)
        expect(fixture.batches).toHaveLength(1)

        await act(async () => {
          if (outcome === "rejected") pending.reject(new Error("Synthetic bridge rejection"))
          else
            pending.resolve({
              bootstrap,
              items: [
                {
                  sourcePath: fixture.sources[0],
                  destinationPath: outcome === "copied" ? "C:/fixture/imported.jsonl" : null,
                  status: outcome,
                  message: outcome === "failed" ? "Synthetic item failure" : null,
                },
              ],
            })
        })
        expect(fixture.batches).toHaveLength(1)
        if (outcome === "copied") {
          expect(container.querySelector(".codex-import-panel")).toBeNull()
        } else {
          expect(inputs().map((input) => input.checked)).toEqual([true, false])
          expect(inputs().every((input) => !input.disabled)).toBe(true)
          await act(async () => inputs()[1].click())
          expect(inputs().map((input) => input.checked)).toEqual([true, true])
          expect(fixture.batches).toHaveLength(1)
        }
      } finally {
        // Settle the synthetic request even if an assertion failed earlier.
        await act(async () => pending.resolve({ bootstrap, items: [] }))
      }
    },
  )

  it("keeps per-file Codex import failure feedback after toast expiry without replaying successes", async () => {
    const fixture = await openImportFeedbackFixture(5)
    vi.useFakeTimers()
    try {
      await act(async () => element(".codex-import-panel .primary").click())
      expect(container.querySelectorAll(".codex-import-error")).toHaveLength(4)
      expect(element(".codex-import-panel").textContent).toContain(fixture.sources[4])
      await act(async () => vi.advanceTimersByTimeAsync(5501))
      expect(container.querySelector(".error-toast")).toBeNull()
      expect(container.querySelectorAll(".codex-import-error")).toHaveLength(4)
      fixture.setOutcome(async (batch) => ({
        bootstrap,
        items: batch.map((request) => ({
          sourcePath: request.path,
          destinationPath: "C:/fixture/copied.jsonl",
          status: "copied",
          message: null,
        })),
      }))
      await act(async () => element(".codex-import-panel .primary").click())
      expect(fixture.batches[1].map((request) => request.path)).toEqual(fixture.sources.slice(1))
      expect(container.querySelector(".codex-import-panel")).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("replaces Codex failure feedback for a retry but preserves unattempted failures", async () => {
    const fixture = await openImportFeedbackFixture(3)
    await act(async () => element(".codex-import-panel .primary").click())
    const inputs = () => [...container.querySelectorAll<HTMLInputElement>(".codex-item input")]
    await act(async () => inputs()[2].click())
    const pending = deferred<ImportBatchPayload>()
    fixture.setOutcome(() => pending.promise)
    await act(async () => element(".codex-import-panel .primary").click())
    expect(element(".codex-import-panel").textContent).not.toContain(
      `Reason for ${fixture.sources[1]}`,
    )
    expect(element(".codex-import-panel").textContent).toContain(`Reason for ${fixture.sources[2]}`)
    await act(async () =>
      pending.resolve({
        bootstrap,
        items: [
          {
            sourcePath: fixture.sources[1],
            destinationPath: null,
            status: "failed",
            message: "New failure after retry",
          },
        ],
      }),
    )
    expect(element(".codex-import-panel").textContent).toContain("New failure after retry")
    expect(element(".codex-import-panel").textContent).toContain(`Reason for ${fixture.sources[2]}`)
  })

  it("clears old Codex failure feedback when closing and reopening the import view", async () => {
    await openImportFeedbackFixture(2)
    await act(async () => element(".codex-import-panel .primary").click())
    expect(container.querySelectorAll(".codex-import-error")).toHaveLength(1)
    await act(async () => element(".codex-import-panel .settings-header button").click())
    await act(async () => element('[title="Импорт из Codex"]').click())
    expect(container.querySelectorAll(".codex-import-error")).toHaveLength(0)
  })

  it.each(["failed", "copied"] as const)(
    "does not apply late Codex %s feedback to another workspace",
    async (status) => {
      const fixture = await openImportFeedbackFixture(2)
      const pending = deferred<ImportBatchPayload>()
      fixture.setOutcome(() => pending.promise)
      await act(async () => element(".codex-import-panel .primary").click())
      const another = workspacePayload("Another")
      vi.mocked(api.addWorkspace).mockResolvedValue(another)
      await act(async () => requestWorkspace("Another"))
      expect(element(".project-item.is-active").textContent).toContain("Another")
      await act(async () =>
        pending.resolve({
          bootstrap: another,
          items: fixture.sources.map((sourcePath) => ({
            sourcePath,
            destinationPath: status === "copied" ? "C:/fixture/copied.jsonl" : null,
            status,
            message: status === "failed" ? "Old project import failure" : null,
          })),
        }),
      )
      expect(element(".codex-import-panel").textContent).not.toContain("Old project import failure")
      expect(container.querySelectorAll(".codex-import-error")).toHaveLength(0)
      expect(
        [...container.querySelectorAll<HTMLInputElement>(".codex-item input")].every(
          (input) => input.checked,
        ),
      ).toBe(true)
    },
  )

  it("renders bounded Codex failure feedback as inert text and labels the affected checkbox", async () => {
    const fixture = await openImportFeedbackFixture(1)
    fixture.setOutcome(async (batch) => ({
      bootstrap,
      items: batch.map((request) => ({
        sourcePath: request.path,
        destinationPath: null,
        status: "failed",
        message: '<script>alert("fixture")</script>' + "x".repeat(4000),
      })),
    }))
    await act(async () => element(".codex-import-panel .primary").click())
    const failure = element(".codex-import-error")
    expect(failure.textContent).toHaveLength(2049)
    expect(failure.textContent).toContain('<script>alert("fixture")</script>')
    expect(failure.querySelector("script")).toBeNull()
    expect(
      document.getElementById(element(".codex-item input").getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe(failure.textContent)
    expect(element(".codex-import-panel").querySelectorAll("[role=alert]")).toHaveLength(1)
  })

  it("stages a loaded project template in the exact project's draft without clipboard or reread", async () => {
    const projects = workspacePayload("Alpha", "Beta")
    projects.workspaces = projects.workspaces.map((workspace) => ({ ...workspace, pinned: true }))
    const [first, second] = projects.workspaces
    const source = "  ---\ndescription: Preview\n---\n$1 {{ args[0] }}\n  "
    const draftKey = (path: string) => "omp-desktop.project-prompt-draft.v1:" + JSON.stringify(path)
    localStorage.setItem(draftKey(first.path), JSON.stringify("existing A"))
    localStorage.setItem(draftKey(second.path), JSON.stringify("existing B"))
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...projects,
      settings: {
        ...projects.settings,
        language: "en",
        recentWorkspaces: [first.path, second.path],
        lastWorkspace: first.path,
      },
    })
    invokeMock.mockImplementation((command: string) => {
      if (command === "list_project_prompts")
        return Promise.resolve({ paths: ["team/проверка.md"], partial: false })
      if (command === "read_project_prompt") return Promise.resolve(source)
      if (command === "read_project_launch_declaration" || command === "read_project_git_checkout")
        return Promise.resolve(null)
      throw new Error(`Unexpected fixture command: ${command}`)
    })
    await act(async () => root.render(<App />))
    await act(async () => element(".project-prompt-card .card-heading button").click())
    await act(async () => element(".project-prompt-file").click())
    const use = element(".project-prompt-use-draft")
    await act(async () => use.click())
    const field = () => element<HTMLTextAreaElement>(".project-prompt-draft textarea")
    const modalAction = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>(".project-prompt-draft button")].find(
        (button) => button.textContent === label || button.getAttribute("aria-label") === label,
      )!
    expect(field().value).toBe("existing A")
    expect(element(".project-prompt-draft").textContent).toContain(first.path)
    expect(element(".project-prompt-draft").textContent).toContain("team/проверка.md")
    expect(modalAction("Save draft").disabled).toBe(true)
    await act(async () => modalAction("Use the template source in the editor").click())
    expect(field().value).toBe(source)
    expect(JSON.parse(localStorage.getItem(draftKey(first.path))!)).toBe("existing A")
    await act(async () => modalAction("Close").click())
    await act(async () => modalAction("Close without saving").click())
    expect(container.querySelector(".project-prompt-draft")).toBeNull()
    expect(document.activeElement).toBe(use)
    expect(JSON.parse(localStorage.getItem(draftKey(first.path))!)).toBe("existing A")
    await act(async () => use.click())
    await act(async () => modalAction("Use the template source in the editor").click())
    await act(async () => modalAction("Save draft").click())
    expect(JSON.parse(localStorage.getItem(draftKey(first.path))!)).toBe(source)
    expect(JSON.parse(localStorage.getItem(draftKey(second.path))!)).toBe("existing B")
    const commands = invokeMock.mock.calls.map(([command]) => command)
    expect(commands.filter((command) => command === "list_project_prompts")).toHaveLength(1)
    expect(commands.filter((command) => command === "read_project_prompt")).toHaveLength(1)
    expect(invokeMock).toHaveBeenCalledWith(
      "read_project_prompt",
      { workspacePath: first.path, relativePath: "team/проверка.md" },
      undefined,
    )
    expect(commands.some((command) => String(command).includes("clipboard"))).toBe(false)
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.saveSettingsBundle).not.toHaveBeenCalled()
  })

  it.each(["bound", "other-cwd", "unverified", "replacement", "response-path"] as const)(
    "stages only an eligible user prompt from a bound current-project history (%s)",
    async (mode) => {
      const matchesWorkspace = mode === "bound"
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language: "en" },
      })
      const workspace = bootstrap.workspaces[0]
      const text = "  Original user text\nReview <fixture>  "
      invokeMock.mockImplementation((command: string) => {
        if (command !== "read_session_transcript") {
          throw new Error(`Unexpected fixture command: ${command}`)
        }
        const user = {
          id: "source-message",
          timestamp: "2026-01-01T00:00:00Z",
          role: "user",
          text: "SHOULD NOT CARRY NON-DIALOGUE CONTENT",
          dialogueText: text,
          category: "dialogue",
        } as const
        return Promise.resolve({
          session: {
            ...bootstrap.sessions[0],
            cwd: mode === "other-cwd" ? workspace.path + "-other" : workspace.path,
            id: mode === "replacement" ? "replacement" : bootstrap.sessions[0].id,
            filePath:
              mode === "response-path"
                ? bootstrap.sessions[0].filePath + "-other"
                : bootstrap.sessions[0].filePath,
          },
          sourceIdentityVerified: mode !== "unverified",
          entries: [
            user,
            { ...user, id: "assistant", role: "assistant" },
            { ...user, id: "long", dialogueText: "x".repeat(16385) },
          ],
          updatedAt: 1,
          truncated: false,
          malformedRecords: 0,
          incompleteLastRecord: false,
        })
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-continuation button[aria-label]").click())
      expect(container.querySelector(".transcript-panel")).not.toBeNull()
      const action = '[aria-label="Use text as project draft"]'
      expect(container.querySelectorAll(action)).toHaveLength(matchesWorkspace ? 1 : 0)
      if (!matchesWorkspace) return
      const sourceAction = element(action)
      await act(async () => {
        sourceAction.focus()
        sourceAction.click()
      })
      expect(container.querySelector(".transcript-panel")?.closest("[inert]")).not.toBeNull()
      expect(element<HTMLTextAreaElement>(".project-prompt-draft textarea").value).toBe(text)
      expect(
        Object.keys(localStorage).some((k) => k.startsWith("omp-desktop.project-prompt-draft.v1:")),
      ).toBe(false)
      await act(async () => element('.project-prompt-draft [aria-label="Close"]').click())
      expect(container.querySelector(".project-prompt-draft [role=alert]")).not.toBeNull()
      const discard = [
        ...container.querySelectorAll<HTMLButtonElement>(".project-prompt-draft button"),
      ].find((button) => button.textContent === "Close without saving")!
      await act(async () => discard.click())
      expect(container.querySelector(".project-prompt-draft")).toBeNull()
      expect(container.querySelector(".transcript-panel")?.closest("[inert]")).toBeNull()
      expect(document.activeElement).toBe(sourceAction)
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(invokeMock).toHaveBeenCalledTimes(1)
      expect(
        Object.keys(localStorage).some((k) => k.startsWith("omp-desktop.project-prompt-draft.v1:")),
      ).toBe(false)
    },
  )

  it.each(["en", "ru"] as const)(
    "reads the highlighted session from Home without launching OMP (%s)",
    async (language) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        runtime: { ...bootstrap.runtime, ompAvailable: false },
      })
      invokeMock.mockImplementation((command: string) => {
        if (command === "read_session_transcript") {
          return Promise.resolve({
            session: bootstrap.sessions[0],
            entries: [],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          })
        }
        throw new Error(`Unexpected Home reader command: ${command}`)
      })
      await act(async () => root.render(<App />))
      const read = element<HTMLButtonElement>(".workspace-continuation button[aria-label]")
      expect(element<HTMLButtonElement>(".workspace-resume").disabled).toBe(true)
      expect(read.textContent).toContain(t(language, "transcriptRead"))
      expect(read.getAttribute("aria-label")).toBe(
        `${t(language, "openTranscript")}: ${bootstrap.sessions[0].title}`,
      )
      expect(read.type).toBe("button")
      expect(read.disabled).toBe(false)
      expect(read.closest("button")?.parentElement?.closest("button")).toBeNull()
      await act(async () => {
        read.focus()
        read.click()
      })
      expect(container.querySelector(".transcript-panel")).not.toBeNull()
      expect(invokeMock).toHaveBeenCalledWith(
        "read_session_transcript",
        { path: bootstrap.sessions[0].filePath },
        undefined,
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        )
      })
      expect(container.querySelector(".transcript-panel")).toBeNull()
      expect(document.activeElement).toBe(read)
      await act(async () => read.click())
      expect(container.querySelector(".transcript-panel")).not.toBeNull()
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["success", "failure"] as const)(
    "keeps Settings in control after a superseded Home history %s",
    async (outcome) => {
      const pending = deferred<SessionTranscript>()
      invokeMock.mockImplementation((command: string) => {
        if (command === "read_session_transcript") return pending.promise
        throw new Error(`Unexpected Home reader command: ${command}`)
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".workspace-continuation button[aria-label]").click())
      expect(container.querySelector(".transcript-panel")).toBeNull()
      expect(invokeMock).toHaveBeenCalledWith(
        "read_session_transcript",
        { path: bootstrap.sessions[0].filePath },
        undefined,
      )
      await act(async () => element('[title="Настройки"]').click())
      const input = element<HTMLInputElement>("#app-font-family")
      act(() => input.focus())
      await act(async () => {
        if (outcome === "failure") pending.reject(new Error("Superseded Home history"))
        else
          pending.resolve({
            session: bootstrap.sessions[0],
            entries: [],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          })
      })
      expect(container.querySelector(".transcript-panel")).toBeNull()
      expect(container.querySelectorAll('[aria-modal="true"]')).toHaveLength(1)
      expect(document.activeElement).toBe(input)
      expect(container.textContent).not.toContain("Superseded Home history")
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(api.saveSettingsBundle).not.toHaveBeenCalled()
    },
  )

  it("remounts a replaced exact other-project result before a pending native activation can select it", async () => {
    const payload = workspacePayload("Fixture", "Other")
    const original = payload.sessions[1]
    let snapshot = {
      ...payload,
      settings: {
        ...payload.settings,
        lastWorkspace: payload.workspaces[0].path,
        language: "en" as const,
      },
    }
    vi.mocked(api.bootstrap).mockImplementation(async () => snapshot)
    await act(async () => root.render(<App />))
    const section = element<HTMLDetailsElement>(".other-project-history")
    section.open = true
    const input = section.querySelector<HTMLInputElement>("input")!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        original.filePath,
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const result = () => section.querySelector<HTMLButtonElement>(".recent-resume")!
    const readCalls = () =>
      invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript")
    const refresh = async (replacement: typeof original) => {
      snapshot = { ...snapshot, sessions: [payload.sessions[0], replacement] }
      const receive = vi
        .mocked(listen)
        .mock.calls.find(
          ([event]) => event === "single-instance",
        )![1] as EventCallback<SingleInstanceEvent>
      await act(async () =>
        receive({ event: "single-instance", id: 880, payload: { workspace: null, error: null } }),
      )
    }
    const originalButton = result()
    originalButton.focus()
    // A rename or append is the same exact history; keep focus and native button.
    await refresh({ ...original, title: "Renamed", updatedAt: 12 })
    expect(result()).toBe(originalButton)
    expect(document.activeElement).toBe(originalButton)
    act(() =>
      originalButton.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      ),
    )
    expect(readCalls()).toHaveLength(0)
    const replacement = {
      ...original,
      id: "replacement-id",
      createdAt: "2026-12-24T05:00:00Z",
      title: "Replacement",
    }
    await refresh(replacement)
    const replacementButton = result()
    expect(replacementButton).not.toBe(originalButton)
    expect(originalButton.isConnected).toBe(false)
    expect(document.activeElement).not.toBe(replacementButton)
    act(() =>
      originalButton.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }),
      ),
    )
    expect(readCalls()).toHaveLength(0)
    expect(replacementButton.textContent).toContain(replacement.id)
    // Only a new explicit activation may read the new exact identity.
    expect(
      replacementButton.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    ).toBe(false)
    expect(readCalls()).toHaveLength(0)
    invokeMock.mockResolvedValueOnce({
      session: replacement,
      entries: [],
      updatedAt: 1,
      truncated: false,
      malformedRecords: 0,
      incompleteLastRecord: false,
    })
    await act(async () => replacementButton.click())
    expect(readCalls()).toEqual([
      [
        "read_session_transcript",
        {
          path: replacement.filePath,
          expectedIdentity: {
            id: replacement.id,
            cwd: replacement.cwd,
            createdAt: replacement.createdAt,
          },
        },
        undefined,
      ],
    ])
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("finds an older exact other-project history by pasted path and ID before the eight-title cap", async () => {
    const payload = workspacePayload("Fixture", "Alpha", "Bravo", "Hidden")
    const target = {
      ...payload.sessions[1],
      id: "exact-old-session-id",
      title: "Repeated review",
      model: "provider/recorded-model",
      filePath: "C:/fixture/sessions/" + "Long folder/".repeat(18) + "résumé.jsonl",
      updatedAt: 1,
    }
    const newer = Array.from({ length: 22 }, (_, i) => ({
      ...payload.sessions[(i % 2) + 1],
      id: "new-" + i,
      title: "Repeated review exact-old-session-id",
      filePath: "C:/fixture/sessions/new-" + i + ".jsonl",
      updatedAt: 100 - i,
    }))
    const normalizedNeighbor = {
      ...target,
      id: "neighbor",
      filePath: target.filePath.replace("résumé", "re\u0301sume\u0301"),
      updatedAt: 2,
    }
    const sharedA = {
      ...payload.sessions[1],
      id: "shared-id",
      title: "Shared review",
      filePath: "C:/fixture/sessions/shared-A.jsonl",
    }
    const sharedB = {
      ...payload.sessions[2],
      id: "shared-id",
      title: "Shared review",
      filePath: "C:/fixture/sessions/shared-B.jsonl",
    }
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...payload,
      settings: { ...payload.settings, lastWorkspace: payload.workspaces[0].path, language: "en" },
      runtime: { ...payload.runtime, language: "en" },
      workspaces: payload.workspaces.slice(0, 3),
      sessions: [
        payload.sessions[0],
        ...newer,
        payload.sessions[3],
        normalizedNeighbor,
        sharedA,
        sharedB,
        target,
      ],
    })
    await act(async () => root.render(<App />))
    const section = element<HTMLDetailsElement>(".other-project-history")
    section.open = true
    const input = section.querySelector<HTMLInputElement>("input")!
    const rows = () => [...section.querySelectorAll<HTMLButtonElement>(".recent-resume")]
    const reads = () =>
      invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript")
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    expect(rows()).toHaveLength(8)
    expect(section.textContent).not.toContain(target.filePath)
    expect(reads()).toHaveLength(0)
    // A real long path from Details or logs, with Explorer Copy as path quotes.
    type('"' + target.filePath.replaceAll("/", "\\").replace(/^C:/, "c:") + '"')
    expect(rows()).toHaveLength(1)
    expect(rows()[0].textContent).toContain(target.filePath)
    expect(rows()[0].textContent).toContain(target.id)
    expect(rows()[0].textContent).toContain(target.model)
    expect(reads()).toHaveLength(0)
    type(target.filePath.replace("résumé", "RÉSUMÉ"))
    expect(rows()).toHaveLength(0)
    type(payload.workspaces[1].path + "/")
    expect(rows()).toHaveLength(8)
    expect(rows().every((button) => button.textContent?.includes(payload.workspaces[1].path))).toBe(
      true,
    )
    type("x".repeat(4097))
    expect(rows()).toHaveLength(0)
    expect(input.getAttribute("aria-invalid")).toBe("true")
    expect(section.querySelector('[role="status"]')?.textContent).toContain("4096")
    expect(reads()).toHaveLength(0)
    type(target.id)
    expect(rows()).toHaveLength(8)
    expect(rows()[0].textContent).toContain(target.filePath)
    type("provider/recorded-model")
    expect(rows()).toHaveLength(2)
    type("shared-id")
    expect(rows()).toHaveLength(2)
    expect(rows().map((button) => button.textContent)).toEqual([
      expect.stringContaining(sharedA.filePath),
      expect.stringContaining(sharedB.filePath),
    ])
    input.focus()
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(reads()).toHaveLength(0)
    type(target.filePath)
    expect(rows()).toHaveLength(1)
    expect(input.hasAttribute("aria-invalid")).toBe(false)
    expect(
      rows()[0].dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    ).toBe(false)
    expect(reads()).toHaveLength(0)
    const selectionWrites = vi.mocked(api.saveWorkspaceSelection).mock.calls.length
    invokeMock.mockResolvedValueOnce({
      session: target,
      entries: [],
      updatedAt: 1,
      truncated: false,
      malformedRecords: 0,
      incompleteLastRecord: false,
    })
    await act(async () => rows()[0].click())
    expect(element(".transcript-panel").textContent).toContain(target.title)
    expect(reads()).toEqual([
      [
        "read_session_transcript",
        {
          path: target.filePath,
          expectedIdentity: { id: target.id, cwd: target.cwd, createdAt: target.createdAt },
        },
        undefined,
      ],
    ])
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.saveWorkspaceSelection).toHaveBeenCalledTimes(selectionWrites)
    expect(element(".topbar-context").textContent).toContain("Fixture")
  })

  it("reads a visible other project's exact saved session without selecting it or starting OMP", async () => {
    const payload = workspacePayload("Fixture", "Other", "Hidden")
    const other = { ...payload.sessions[1], title: "Archived synthetic review" }
    const newer = Array.from({ length: 8 }, (_, index) => ({
      ...other,
      id: `new-${index}`,
      filePath: `C:/fixture/sessions/new-${index}.jsonl`,
      title: `Newer session ${index}`,
      updatedAt: 20 - index,
    }))
    const hidden = { ...payload.sessions[2], title: other.title }
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...payload,
      settings: { ...payload.settings, lastWorkspace: payload.workspaces[0].path },
      workspaces: payload.workspaces.slice(0, 2),
      sessions: [payload.sessions[0], ...newer, hidden, other],
    })
    await act(async () => root.render(<App />))
    expect(container.querySelector(".topbar-context")?.textContent).toContain("Fixture")
    const initialSelectionWrites = vi.mocked(api.saveWorkspaceSelection).mock.calls.length
    const section = container.querySelector<HTMLDetailsElement>(".other-project-history")!
    expect(section.open).toBe(false)
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript"),
    ).toEqual([])
    section.open = true
    expect(section.textContent).toContain("C:/fixture/Other")
    expect(section.textContent).not.toContain("C:/fixture/Hidden")
    expect(section.textContent).not.toContain(other.title)
    const input = section.querySelector("input")!
    function type(value: string) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }
    input.focus()
    type("missing title")
    expect(section.querySelectorAll(".recent-resume")).toHaveLength(0)
    expect(section.querySelector('[role="status"]')?.textContent).toBeTruthy()
    act(() =>
      section.querySelector<HTMLButtonElement>(".other-project-title-search button")!.click(),
    )
    expect(document.activeElement).toBe(input)
    expect(section.querySelectorAll(".recent-resume")).toHaveLength(8)
    type("  archived SYNTHETIC ")
    expect(section.querySelectorAll(".recent-resume")).toHaveLength(1)
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript"),
    ).toEqual([])
    const read = section.querySelector<HTMLButtonElement>(".recent-resume")!
    expect(read.textContent).toContain(other.title)
    const loaded: SessionTranscript = {
      session: other,
      entries: [],
      updatedAt: 1,
      truncated: false,
      malformedRecords: 0,
      incompleteLastRecord: false,
    }
    invokeMock.mockResolvedValueOnce(loaded)
    await act(async () => read.click())
    const panel = element(".transcript-panel")
    expect(panel.textContent).toContain(other.title)
    expect(panel.querySelector(".transcript-reread-button")).toBeNull()
    expect(panel.querySelector(".transcript-resume-model")).toBeNull()
    expect(container.querySelector(".topbar-context")?.textContent).toContain("Fixture")
    expect(
      invokeMock.mock.calls.filter(([command]) => command === "read_session_transcript"),
    ).toEqual([
      [
        "read_session_transcript",
        {
          path: other.filePath,
          expectedIdentity: { id: other.id, cwd: other.cwd, createdAt: other.createdAt },
        },
        undefined,
      ],
    ])
    await act(async () =>
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(container.querySelector(".transcript-panel")).toBeNull()
    expect(document.activeElement).toBe(read)
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.saveWorkspaceSelection).toHaveBeenCalledTimes(initialSelectionWrites)
  })

  it("keeps old history dismissed after Settings closes and allows a fresh read", async () => {
    const pending = deferred<SessionTranscript>()
    const loaded: SessionTranscript = {
      session: bootstrap.sessions[0],
      entries: [],
      updatedAt: 1,
      truncated: false,
      malformedRecords: 0,
      incompleteLastRecord: false,
    }
    let reads = 0
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_session_transcript") {
        reads++
        return reads === 1 ? pending.promise : Promise.resolve(loaded)
      }
      throw new Error(`Unexpected Home reader command: ${command}`)
    })
    await act(async () => root.render(<App />))
    const read = element(".workspace-continuation-actions button:not(.workspace-resume)")
    await act(async () => read.click())
    await act(async () => element(".runtime-pill").click())
    await act(async () => element(".settings-actions .secondary").click())
    expect(container.querySelector('[aria-modal="true"]')).toBeNull()
    await act(async () => pending.resolve(loaded))
    expect(container.querySelector(".transcript-panel")).toBeNull()
    await act(async () => read.click())
    expect(reads).toBe(2)
    expect(element(".transcript-panel").textContent).toContain(loaded.session.title)
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each([
    "replaced on disk",
    "replaced during confirmation",
    "effort disappeared",
    "profile changed",
    "runtime changed",
    "replaced after fresh scan",
    "same target and effort",
  ] as const)(
    "does not retarget an explicit resume after a same-path change or a stale lease (%s)",
    async (mode) => {
      const session = bootstrap.sessions[0]
      const replacement = { ...session, id: "other-journal", createdAt: "2026-01-03T00:00:00Z" }
      let onDisk = session
      let scanned = session
      let runtime = bootstrap.runtime
      let catalog: OmpConfigSnapshot = {
        ...config("new-model"),
        resumeProfileScope: { profilesRoot: "C:/fixture/profiles", catalogProfile: null },
      }
      const snapshot = () => ({ ...bootstrap, runtime, sessions: [scanned] })
      vi.mocked(api.bootstrap).mockImplementation(async () => snapshot())
      vi.mocked(api.loadOmpConfig).mockImplementation(async () => {
        if (mode === "replaced after fresh scan" && vi.mocked(confirm).mock.calls.length > 0)
          onDisk = replacement
        return catalog
      })
      invokeMock.mockImplementation((command: string) => {
        if (command === "read_session_transcript")
          return Promise.resolve({
            session,
            entries: [],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          })
        throw new Error(`Unexpected explicit session resume command: ${command}`)
      })
      const consent = deferred<boolean>()
      vi.mocked(confirm).mockReturnValueOnce(consent.promise)
      const launched: string[] = []
      vi.mocked(api.startTerminal).mockImplementation(async (...args) => {
        const identity = args[8]
        if (
          identity &&
          (identity.id !== onDisk.id ||
            identity.cwd !== onDisk.cwd ||
            identity.createdAt !== onDisk.createdAt)
        ) {
          throw new Error("[reopen_session_unavailable] Synthetic replacement")
        }
        if (mode !== "replaced on disk" && !args[5])
          throw new Error("[session_lease_stale] Synthetic stale lease")
        launched.push(onDisk.id)
        return started
      })
      await act(async () => root.render(<App />))
      await act(async () =>
        element(".workspace-continuation-actions button:not(.workspace-resume)").click(),
      )
      const panel = element<HTMLDetailsElement>(".transcript-resume-model")
      panel.open = true
      const choose = async (control: HTMLSelectElement, value: string) =>
        act(async () => {
          control.value = value
          control.dispatchEvent(new Event("change", { bubbles: true }))
        })
      await choose(
        element<HTMLSelectElement>(".transcript-resume-model select"),
        catalog.models[0].selector,
      )
      await choose(element<HTMLSelectElement>(".transcript-resume-effort select"), "medium")
      if (mode === "replaced on disk") onDisk = replacement
      await act(async () => element<HTMLButtonElement>(".transcript-resume-model button").click())
      if (mode !== "replaced on disk") {
        expect(confirm).toHaveBeenCalledOnce()
        if (mode === "replaced during confirmation") scanned = onDisk = replacement
        if (mode === "effort disappeared")
          catalog = { ...catalog, models: [{ ...catalog.models[0], thinking: ["high"] }] }
        if (mode === "profile changed")
          catalog = {
            ...catalog,
            resumeProfileScope: {
              profilesRoot: "C:/fixture/profiles",
              catalogProfile: "test-other",
            },
          }
        if (mode === "runtime changed") runtime = { ...runtime, ompVersion: "19.9.9" }
        await act(async () => consent.resolve(true))
      }
      expect(api.startTerminal).toHaveBeenCalledTimes(
        mode === "same target and effort" || mode === "replaced after fresh scan" ? 2 : 1,
      )
      expect(launched).toEqual(mode === "same target and effort" ? [session.id] : [])
      expect(vi.mocked(api.startTerminal).mock.calls[0]?.[8]).toEqual({
        id: session.id,
        cwd: session.cwd,
        createdAt: session.createdAt,
      })
    },
  )

  it("resumes the same transcript with an explicit one-time effort, never using archived effort as live proof", async () => {
    const session = {
      ...bootstrap.sessions[0],
      filePath: "C:/fixture/.omp/agent/sessions/session.jsonl",
      model: "provider/old",
      thinkingLevel: "high",
      configuredThinkingLevel: "high",
    }
    const snapshot = config("new-model")
    const model = { ...snapshot.models[0], reasoning: true, thinking: ["medium", "high"] }
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      runtime: { ...bootstrap.runtime, ompVersion: "omp/19.8.6" },
      sessions: [session],
    })
    vi.mocked(api.loadOmpConfig).mockResolvedValue({
      ...snapshot,
      resumeProfileScope: { profilesRoot: "C:/fixture/.omp/profiles", catalogProfile: null },
      models: [model, { ...model, id: "other", selector: "provider/other", thinking: ["low"] }],
    })
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_session_transcript")
        return Promise.resolve({
          session,
          entries: [],
          updatedAt: 1,
          truncated: false,
          malformedRecords: 0,
          incompleteLastRecord: false,
        })
      throw new Error(`Unexpected explicit session resume command: ${command}`)
    })
    await act(async () => root.render(<App />))
    await act(async () =>
      element(".workspace-continuation-actions button:not(.workspace-resume)").click(),
    )
    const panel = element<HTMLDetailsElement>(".transcript-resume-model")
    panel.open = true
    const select = element<HTMLSelectElement>(".transcript-resume-model select")
    const choose = async (control: HTMLSelectElement, value: string) =>
      act(async () => {
        control.value = value
        control.dispatchEvent(new Event("change", { bubbles: true }))
      })
    await choose(select, model.selector)
    const effort = element<HTMLSelectElement>(".transcript-resume-effort select")
    expect(effort.value).toBe("")
    expect([...effort.options].map((option) => option.value)).not.toContain("persistent")
    await choose(effort, "high")
    await choose(select, "provider/other")
    expect(effort.value).toBe("")
    expect([...effort.options].map((option) => option.value)).not.toContain("high")
    await choose(select, model.selector)
    await choose(effort, "medium")
    expect(api.startTerminal).not.toHaveBeenCalled()
    await act(async () => element<HTMLButtonElement>(".transcript-resume-model button").click())
    expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
      session.cwd,
      session.filePath,
      120,
      36,
      null,
      false,
      null,
      { selector: model.selector, thinkingLevel: "medium" },
      { id: session.id, cwd: session.cwd, createdAt: session.createdAt },
    )
    const liveEffort = element<HTMLSelectElement>(".session-thinking-select")
    expect(liveEffort.disabled).toBe(true)
    expect(liveEffort.value).toBe("")
    const activePane = element<HTMLElement>("[data-active=true][data-focus-sequence]")
    expect(activePane.dataset.runtimeModel).toBe("")
    expect(activePane.dataset.focusSequence).toBe("0")
    const manualFocus = element<HTMLButtonElement>(".session-effort-help button")
    expect(liveEffort.title).toContain("Если модель и версия OMP поддерживают /effort")
    await act(async () => manualFocus.click())
    expect(activePane.dataset.focusSequence).toBe("1")
    expect(liveEffort.disabled).toBe(true)
    expect(liveEffort.value).toBe("")
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    expect(invokeMock.mock.calls.some(([name]) => name === "write_terminal")).toBe(false)
    const discover = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
    const receive = runtimeInput()
    const scheduler = runtimeScheduler()
    await act(async () =>
      discover({
        event: "pty-session",
        id: 1,
        payload: {
          terminalId: started.terminalId,
          session,
          toolApprovalScope: 1,
          selectorBinding: "restored",
          runtimeSnapshotEnd: 50,
        },
      }),
    )
    await act(async () => {
      receive({
        kind: "thinkingLevelChange",
        thinkingLevel: "high",
        toolApprovalScope: 1,
        selectorThrough: 80,
      })
      scheduler.flush()
    })
    const requested = element<HTMLSelectElement>(".session-model-select")
    expect(requested.value).toBe(model.selector)
    expect(requested.selectedOptions[0].textContent).toContain("Запрошена")
    expect(liveEffort.disabled).toBe(true)
    expect(liveEffort.value).toBe("")
    await act(async () => {
      receive({
        kind: "modelChange",
        model: model.selector,
        toolApprovalScope: 1,
        selectorThrough: 100,
        selectorGeneration: 0,
      })
      scheduler.flush()
    })
    expect(liveEffort.disabled).toBe(true)
    expect(liveEffort.value).toBe("")
    expect(element(".session-startup-request").textContent).toBe(
      `Запрошено при запуске: ${model.selector} · Средний`,
    )
    expect(liveEffort.selectedOptions[0].textContent).toContain("Средний")
    await act(async () => {
      receive({
        kind: "thinkingLevelChange",
        thinkingLevel: "medium",
        configuredThinkingLevel: "medium",
        toolApprovalScope: 1,
        selectorThrough: 120,
        selectorGeneration: 0,
      })
      scheduler.flush()
    })
    expect(liveEffort.disabled).toBe(false)
    expect(liveEffort.value).toBe("medium")
    expect(container.querySelector(".session-startup-request")).toBeNull()
    expect(container.querySelector(".session-effort-help")).toBeNull()
    expect(api.switchTerminal).not.toHaveBeenCalled()
  })

  it.each(["started", "active external lease"] as const)(
    "resumes the same transcript only after an explicit model choice (%s)",
    async (outcome) => {
      const session = { ...bootstrap.sessions[0], model: "retired/old-model" }
      const snapshot = config("new-model")
      const [model] = snapshot.models
      const unavailable = {
        ...model,
        id: "offline",
        selector: "provider/offline",
        available: false,
      }
      const ambiguous = { ...model, id: "duplicate", selector: "provider/duplicate" }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: {
          ...bootstrap.settings,
          language: "en",
          proxyProviders: ["provider", "retired"],
          workspaceLaunchPresets: {
            project: [
              {
                name: "Separate fresh preset",
                model: { selector: "provider/fresh", thinkingLevel: null },
              },
            ],
          },
        },
        sessions: [session],
      })
      vi.mocked(api.loadOmpConfig).mockResolvedValue({
        ...snapshot,
        models: [
          model,
          unavailable,
          ambiguous,
          { ...ambiguous, provider: "Provider", selector: "Provider/duplicate" },
        ],
      })
      invokeMock.mockImplementation((command: string) => {
        if (command === "read_session_transcript") {
          return Promise.resolve({
            session,
            entries: [],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          })
        }
        throw new Error(`Unexpected explicit session resume command: ${command}`)
      })
      await act(async () => root.render(<App />))
      await act(async () =>
        element(".workspace-continuation-actions button:not(.workspace-resume)").click(),
      )
      const panel = element<HTMLDetailsElement>(".transcript-resume-model")
      panel.open = true
      const select = element<HTMLSelectElement>(".transcript-resume-model select")
      const confirm = element<HTMLButtonElement>(".transcript-resume-model button")
      const consent = (confirm.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ")
      expect(consent).toContain("history to the selected provider")
      expect(consent).toContain("as soon as it resumes, without new input")
      expect(panel.querySelector(".transcript-resume-schedule-warning")?.textContent).toContain(
        "scheduled prompts",
      )
      expect([...select.options].map((option) => option.value)).toEqual(["", model.selector])
      expect(confirm.disabled).toBe(true)
      expect(api.startTerminal).not.toHaveBeenCalled()
      await act(async () => {
        select.value = model.selector
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(api.startTerminal).not.toHaveBeenCalled()
      if (outcome === "active external lease") {
        vi.mocked(api.startTerminal).mockRejectedValueOnce(
          "[session_lease_active] Synthetic active terminal",
        )
      }
      const launch = outcome === "started" ? deferred<TerminalStarted>() : null
      if (launch) vi.mocked(api.startTerminal).mockReturnValueOnce(launch.promise)
      await act(async () => confirm.click())
      expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
        session.cwd,
        session.filePath,
        120,
        36,
        null,
        false,
        null,
        { selector: model.selector, thinkingLevel: null },
        { id: session.id, cwd: session.cwd, createdAt: session.createdAt },
      )
      if (launch) {
        const discover = vi
          .mocked(listen)
          .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
        const receive = vi
          .mocked(listen)
          .mock.calls.find(([name]) => name === "pty-runtime")![1] as EventCallback<PtyRuntimeEvent>
        const frames: FrameRequestCallback[] = []
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
          frames.push(callback)
          return frames.length
        })
        const discovered = (id: number) =>
          discover({
            event: "pty-session",
            id,
            payload: { terminalId: started.terminalId, session },
          })
        const send = (reported: string | null, error?: string) =>
          receive({
            event: "pty-runtime",
            id: 1,
            payload: {
              terminalId: started.terminalId,
              kind: error ? "modelError" : "modelChange",
              activity: error ? "error" : null,
              model: reported,
              modelRole: null,
              thinkingLevel: null,
              configuredThinkingLevel: null,
              errorMessage: error ?? null,
              fallbackFrom: null,
              fallbackTo: null,
              fallbackRole: null,
              resolvedModelIsFallback: null,
            },
          })
        const flush = async () =>
          act(async () => frames.splice(0).forEach((callback) => callback(0)))
        const report = async (reported: string | null, error?: string) => {
          await act(async () => send(reported, error))
          expect(frames.length).toBe(1)
          await flush()
        }
        await act(async () => {
          launch.resolve(started)
          for (let tick = 0; tick < 6; tick++) await Promise.resolve()
          expect(container.querySelector(".terminal-tab")).toBeNull()
          discovered(2)
          send(null, "Synthetic unidentified failure before tab commit")
        })
        await flush()
        expect(container.textContent).toContain("Synthetic unidentified failure before tab commit")
        expect(container.querySelector(".transcript-panel")).toBeNull()
        await act(async () => terminalReady.get(started.terminalId)!(started.terminalId))
        const toolbar = element<HTMLSelectElement>(".session-model-select")
        expect(toolbar.value).toBe(model.selector)
        expect(toolbar.selectedOptions[0]?.textContent).toBe("Requested: new-model")
        expect(toolbar.getAttribute("aria-label")).toBe(
          "The requested model is not confirmed. Check the terminal.",
        )
        const pin = element<HTMLButtonElement>(".primary-provider-pin")
        expect(pin.disabled).toBe(true)
        await act(async () => pin.click())
        expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
        await report(null, "Synthetic unidentified failure after tab commit")
        expect(container.textContent).toContain("Synthetic unidentified failure after tab commit")
        await report(null)
        expect(toolbar.value).toBe(model.selector)
        expect(toolbar.selectedOptions[0]?.textContent).toBe("Requested: new-model")
        await report(model.selector)
        expect(toolbar.value).toBe(model.selector)
        expect(toolbar.selectedOptions[0]?.textContent).toBe("new-model")
        expect(toolbar.getAttribute("aria-label")).toBe("Current session model")
        expect(pin.disabled).toBe(false)
        await report("other/runtime-confirmed")
        await act(async () =>
          discover({
            event: "pty-session",
            id: 3,
            payload: { terminalId: started.terminalId, session },
          }),
        )
        expect(toolbar.value).toBe("other/runtime-confirmed")
        expect(toolbar.selectedOptions[0]?.textContent).toBe("other/runtime-confirmed")
      } else {
        expect(container.querySelector(".transcript-panel")).not.toBeNull()
        expect(select.value).toBe(model.selector)
        expect(confirm.disabled).toBe(false)
      }
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "write_terminal"),
      ).toHaveLength(0)
    },
  )

  it.each([
    ["en", "new"],
    ["ru", "new"],
    ["en", "pending"],
    ["ru", "pending"],
    ["en", "ready"],
    ["ru", "ready"],
  ] as const)(
    "preserves the literal reread path in terminal input (%s, %s)",
    async (language, lifecycle) => {
      const paths = [
        "C:/fixture/ordinary.jsonl",
        "C:/fixture/price-$$5.jsonl",
        "/synthetic/A $& B/history.jsonl",
        "C:/fixture/A $` B.jsonl",
        "/synthetic/A $' B/history.jsonl",
        "/synthetic/Проект 👩🏽‍💻 {path} $1/history.jsonl",
      ]
      for (const filePath of paths) {
        const session = { ...bootstrap.sessions[0], filePath }
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          settings: { ...bootstrap.settings, language },
          sessions: [session],
        })
        vi.mocked(api.startTerminal).mockClear()
        invokeMock.mockClear().mockImplementation((command: string) => {
          if (command === "write_terminal") return Promise.resolve()
          if (command === "read_session_transcript") {
            return Promise.resolve({
              session,
              entries: [],
              updatedAt: 1,
              truncated: false,
              malformedRecords: 0,
              incompleteLastRecord: false,
            })
          }
          throw new Error(`Unexpected reread fixture command: ${command}`)
        })
        terminalReady.clear()
        await act(async () => root.render(<App />))
        if (lifecycle !== "new") {
          await act(async () => element(".workspace-continuation .workspace-resume").click())
          if (lifecycle === "ready") {
            await act(async () => terminalReady.get(started.terminalId)!(started.terminalId))
          }
        }
        await act(async () => element(".session-transcript").click())
        await act(async () => element(".transcript-reread-button").click())
        expect(container.querySelector(".transcript-panel")).toBeNull()
        expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
          session.cwd,
          filePath,
          120,
          36,
          null,
          false,
        )
        const writes = () =>
          invokeMock.mock.calls.filter(([command]) => command === "write_terminal")
        expect(writes()).toHaveLength(lifecycle === "ready" ? 1 : 0)
        await act(async () => terminalReady.get(started.terminalId)!(started.terminalId))
        await act(async () => terminalReady.get(started.terminalId)!(started.terminalId))
        expect(writes()).toEqual([
          [
            "write_terminal",
            {
              terminalId: started.terminalId,
              data: `${t(language, "transcriptRereadPrompt").split("{path}").join(filePath)}\r`,
            },
            undefined,
          ],
        ])
        await act(async () => root.render(null))
      }
    },
  )
  it("cancels a pending project-bookmark read when a refreshed snapshot makes its path ambiguous", async () => {
    const source = bootstrap.sessions[0]
    const pending = deferred<SessionTranscript>()
    const bookmark = {
      path: source.filePath,
      sessionId: source.id,
      cwd: source.cwd,
      createdAt: source.createdAt,
      entryId: "marked",
    }
    const key = "omp-desktop:transcript-bookmarks-v1"
    const first = { ...bootstrap, settings: { ...bootstrap.settings, language: "en" as const } }
    vi.mocked(api.bootstrap).mockResolvedValue(first)
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_session_transcript") return pending.promise
      throw new Error(`Unexpected bookmark command: ${command}`)
    })
    localStorage.setItem(key, JSON.stringify([bookmark]))
    try {
      await act(async () => root.render(<App />))
      expect(invokeMock).not.toHaveBeenCalledWith(
        "read_session_transcript",
        expect.anything(),
        undefined,
      )
      await act(async () => element(".project-bookmark-disclosure").click())
      const bookmarkOpen = element<HTMLButtonElement>(".project-bookmarks li button")
      await act(async () => bookmarkOpen.click())
      expect(container.querySelector(".transcript-panel")).not.toBeNull()
      expect(container.querySelector(".transcript-reread-button")).toBeNull()

      vi.mocked(api.bootstrap).mockResolvedValue({
        ...first,
        sessions: [source, { ...source, cwd: "C:/fixture/elsewhere", projectKey: "elsewhere" }],
      })
      const subscription = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "single-instance")
      const receive = subscription![1] as EventCallback<SingleInstanceEvent>
      await act(async () => {
        receive({ event: "single-instance", id: 2, payload: { workspace: null, error: null } })
      })
      expect(container.querySelector(".project-bookmarks")).toBeNull()
      expect(container.querySelector(".transcript-panel")).toBeNull()
      await act(async () => {
        pending.resolve({
          session: source,
          entries: [
            {
              id: "marked",
              category: "dialogue",
              role: "user",
              timestamp: "1",
              text: "marked text",
              dialogueText: "marked text",
              bookmarkable: true,
            },
          ],
          updatedAt: 1,
          truncated: false,
          malformedRecords: 0,
          incompleteLastRecord: false,
        })
      })
      expect(container.querySelector(".transcript-panel")).toBeNull()
      expect(container.textContent).not.toContain("marked text")
      expect(api.startTerminal).not.toHaveBeenCalled()
    } finally {
      localStorage.removeItem(key)
    }
  })

  it.each(["queued", "sent", "ordinary"] as const)(
    "explains an unsent reread after terminal exit only while it was queued (%s)",
    async (lifecycle) => {
      const session = bootstrap.sessions[0]
      invokeMock.mockImplementation((command: string) => {
        if (command === "write_terminal") return Promise.resolve()
        if (command === "read_session_transcript") {
          return Promise.resolve({
            session,
            entries: [],
            updatedAt: 1,
            truncated: false,
            malformedRecords: 0,
            incompleteLastRecord: false,
          })
        }
        throw new Error(`Unexpected reread fixture command: ${command}`)
      })
      await act(async () => root.render(<App />))
      if (lifecycle === "ordinary") {
        await act(async () => element(".workspace-continuation .workspace-resume").click())
      } else {
        await act(async () => element(".session-transcript").click())
        await act(async () => element(".transcript-reread-button").click())
      }
      const ready = () => terminalReady.get(started.terminalId)!(started.terminalId)
      if (lifecycle === "sent") await act(async () => ready())

      const exit = terminalExits.get(started.terminalId)!
      const event: PtyExitEvent = {
        terminalId: started.terminalId,
        exitCode: 37,
        success: false,
        error: null,
      }
      await act(async () => exit(event))
      await act(async () => exit(event))
      await act(async () => ready())
      const notices = [...container.querySelectorAll(".error-toast .toast-message")].filter(
        (message) =>
          message.textContent === t(bootstrap.settings.language, "transcriptRereadNotSent"),
      )
      expect(notices).toHaveLength(lifecycle === "queued" ? 1 : 0)
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "write_terminal"),
      ).toHaveLength(lifecycle === "sent" ? 1 : 0)
    },
  )

  it("closes a transcript when external refresh removes its session", async () => {
    vi.mocked(api.bootstrap)
      .mockResolvedValueOnce(bootstrap)
      .mockResolvedValue({ ...bootstrap, sessions: [] })
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_session_transcript") {
        return Promise.resolve({
          session: bootstrap.sessions[0],
          entries: [],
          updatedAt: 1,
          truncated: false,
          malformedRecords: 0,
          incompleteLastRecord: false,
        })
      }
      throw new Error(`Unexpected transcript fixture command: ${command}`)
    })

    await act(async () => root.render(<App />))
    await act(async () => element(".session-transcript").click())
    expect(container.querySelector(".transcript-panel")).not.toBeNull()

    const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "single-instance")
    expect(subscription).toBeDefined()
    const receive = subscription![1] as EventCallback<SingleInstanceEvent>
    await act(async () => {
      receive({ event: "single-instance", id: 2, payload: { workspace: null, error: null } })
    })
    expect(container.querySelector(".transcript-panel")).toBeNull()
  })

  it("restores focus to the session list after deleting its focused final session", async () => {
    const deletion = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValue(deletion.promise)
    await act(async () => root.render(<App />))
    const button = element<HTMLButtonElement>(".session-delete")
    await act(async () => {
      button.focus()
      button.click()
    })
    await answerDeletion(true)
    await act(async () => deletion.resolve({ ...bootstrap, sessions: [] }))
    expect(button.isConnected).toBe(false)
    expect(document.activeElement).toBe(element(".session-list"))
    expect(element(".sidebar-empty")).toBeTruthy()
  })

  it("does not reclaim session focus after the user moved away during deletion", async () => {
    const deletion = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValue(deletion.promise)
    await act(async () => root.render(<App />))
    const button = element<HTMLButtonElement>(".session-delete")
    await act(async () => {
      button.focus()
      button.click()
    })
    await answerDeletion(true)
    const search = element<HTMLInputElement>(".project-sessions input")
    act(() => {
      search.focus()
      search.blur()
    })
    await act(async () => deletion.resolve({ ...bootstrap, sessions: [] }))
    expect(button.isConnected).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })

  it.each(["success", "failure"] as const)(
    "serializes workspace persistence past an older %s without rolling back the latest selection",
    async (outcome) => {
      const first = deferred<void>()
      const last = deferred<void>()
      const projects = workspacePayload("A", "B", "C")
      vi.mocked(api.bootstrap).mockResolvedValue(projects)
      vi.mocked(api.saveWorkspaceSelection)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(last.promise)
      await act(async () => root.render(<App />))
      await act(async () => element('.project-item[aria-label^="B,"]').click())
      await act(async () => element('.project-item[aria-label^="C,"]').click())
      expect(element(".project-item.is-active").textContent).toContain("C")
      // C cannot commit before A; B is superseded while queued.
      expect(api.saveWorkspaceSelection).toHaveBeenCalledTimes(1)
      await act(async () => {
        if (outcome === "success") first.resolve(undefined)
        else first.reject(new Error("Obsolete selection save failure"))
      })
      expect(api.saveWorkspaceSelection).toHaveBeenCalledTimes(2)
      expect(api.saveWorkspaceSelection).toHaveBeenLastCalledWith("C:/fixture/C")
      expect(container.textContent).not.toContain("Obsolete selection save failure")
      await act(async () => last.resolve(undefined))
      expect(element(".project-item.is-active").textContent).toContain("C")
      expect(container.textContent).toContain("C session")
      expect(api.bootstrap).toHaveBeenCalledTimes(1)
    },
  )

  it.each(["cancel", "success", "failure"] as const)(
    "reconnects a missing project only after confirming the exact paths (%s)",
    async (outcome) => {
      const old = {
        ...bootstrap.workspaces[0],
        path: "C:/fixture/old ",
        name: "Remembered project",
        pinned: true,
        directoryMissing: true,
        sessionCount: 0,
      }
      const newPath = "C:/fixture/ new {previous}"
      const newProject = {
        ...old,
        key: newPath.toLowerCase(),
        path: newPath,
        directoryMissing: false,
        sessionCount: 1,
      }
      const moved = { ...bootstrap.sessions[0], cwd: newPath, projectKey: newProject.key }
      const settings: BootstrapPayload["settings"] = {
        ...bootstrap.settings,
        language: "en",
        recentWorkspaces: [old.path],
      }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings,
        workspaces: [old],
        sessions: [],
      })
      const decision = deferred<boolean>()
      vi.mocked(open).mockResolvedValue(newPath)
      vi.mocked(confirm).mockReturnValue(decision.promise)
      if (outcome === "failure") {
        vi.mocked(api.reconnectWorkspace).mockRejectedValue(
          new Error("Fixture destination changed"),
        )
      } else {
        vi.mocked(api.reconnectWorkspace).mockResolvedValue({
          ...bootstrap,
          settings: { ...settings, recentWorkspaces: [newPath], lastWorkspace: newPath },
          workspaces: [newProject],
          sessions: [moved],
        })
      }
      await act(async () => root.render(<App />))
      expect(element(".project-item").textContent).toContain("Folder not found")
      expect(element(".workspace-home .workspace-runtime-note[role=status]").textContent).toContain(
        "Folder not found",
      )
      expect(element(".workspace-heading .workspace-new").textContent).toBe("Choose new folder")
      await act(async () => element(".workspace-heading .workspace-new").click())
      expect(vi.mocked(confirm).mock.calls[0]?.[0]).toContain(
        `Old folder: ${old.path}\nNew folder: ${newPath}`,
      )
      expect(api.reconnectWorkspace).not.toHaveBeenCalled()
      await act(async () => decision.resolve(outcome !== "cancel"))
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(api.addWorkspace).not.toHaveBeenCalled()
      if (outcome === "cancel") {
        expect(api.reconnectWorkspace).not.toHaveBeenCalled()
      } else {
        expect(api.reconnectWorkspace).toHaveBeenCalledExactlyOnceWith(old.path, newPath)
      }
      if (outcome === "success") {
        expect(element(".workspace-heading h1").textContent).toBe(old.name)
        expect(element(".workspace-heading .workspace-path span").textContent).toBe(newPath)
        expect(element(".workspace-continuation button[aria-label^='Read']")).toBeTruthy()
        expect(api.saveWorkspaceSelection).toHaveBeenLastCalledWith(newPath)
      } else {
        expect(element(".workspace-heading .workspace-path span").textContent).toBe(old.path)
        expect(element(".workspace-heading .workspace-new").textContent).toBe("Choose new folder")
      }
    },
  )

  it("adds folders from a mixed drop without trimming native paths or repeating identical paths", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(workspacePayload("A"))
    vi.mocked(api.addWorkspace)
      .mockRejectedValueOnce(new Error("Not a folder"))
      .mockResolvedValueOnce(workspacePayload("A", "项目 "))
    await act(async () => root.render(<App />))
    await act(async () =>
      folderDrop.prepare!([
        "C:/fixture/not-a-folder.txt",
        "C:/fixture/项目 ",
        "C:/fixture/项目 ",
      ])?.(),
    )
    expect(vi.mocked(api.addWorkspace).mock.calls).toEqual([
      ["C:/fixture/not-a-folder.txt"],
      ["C:/fixture/项目 "],
    ])
    expect(element(".project-item.is-active").textContent).toContain("项目")
    expect(container.textContent).toContain("Not a folder")
  })

  it.each(["geometry check", "workspace write"])(
    "keeps a newer project selection during the drop's %s",
    async (pending) => {
      const result = deferred<BootstrapPayload>()
      vi.mocked(api.bootstrap).mockResolvedValue(workspacePayload("A", "B"))
      vi.mocked(api.addWorkspace).mockReturnValue(result.promise)
      await act(async () => root.render(<App />))
      const accept = folderDrop.prepare!(["C:/fixture/C"])!
      if (pending === "workspace write") {
        await act(async () => {
          void accept()
        })
      }
      await act(async () => element('.project-item[aria-label^="B,"]').click())
      if (pending === "geometry check") {
        await act(async () => {
          void accept()
        })
      }
      await act(async () => result.resolve(workspacePayload("A", "B", "C")))
      expect(element(".project-item.is-active").textContent).toContain("B")
      expect(container.querySelector('.project-item[aria-label^="C,"]')).not.toBeNull()
    },
  )

  it("selects the last released project even when the preceding drop is accepted first", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue(workspacePayload("A"))
    vi.mocked(api.addWorkspace)
      .mockResolvedValueOnce(workspacePayload("A", "B"))
      .mockResolvedValueOnce(workspacePayload("A", "B", "C"))
    await act(async () => root.render(<App />))
    const first = folderDrop.prepare!(["C:/fixture/B"])!
    const second = folderDrop.prepare!(["C:/fixture/C"])!
    await act(async () => first())
    expect(element(".project-item.is-active").textContent).toContain("B")
    await act(async () => second())
    expect(element(".project-item.is-active").textContent).toContain("C")
    expect(container.querySelector('.project-item[aria-label^="B,"]')).not.toBeNull()
  })

  it("keeps a new terminal session while applying the latest dropped projects", async () => {
    const first = deferred<BootstrapPayload>()
    const second = deferred<BootstrapPayload>()
    const refresh = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap)
      .mockResolvedValueOnce(workspacePayload("A"))
      .mockReturnValueOnce(refresh.promise)
    vi.mocked(api.addWorkspace)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => root.render(<App />))
    await act(async () => {
      void folderDrop.prepare!(["C:/fixture/B"])?.()
      void folderDrop.prepare!(["C:/fixture/C"])?.()
    })
    const discovered = {
      ...workspacePayload("A").sessions[0],
      id: "new-pty-session",
      title: "New terminal session",
      filePath: "C:/fixture/sessions/new-pty.jsonl",
    }
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-session")![1] as EventCallback<PtySessionEvent>
    await act(async () =>
      receive({
        event: "pty-session",
        id: 1,
        payload: { terminalId: started.terminalId, session: discovered },
      }),
    )
    await act(async () => first.resolve(workspacePayload("A", "B")))
    const projects = workspacePayload("A", "B", "C")
    await act(async () => second.resolve(projects))
    await act(async () => refresh.resolve(projects))
    expect(element(".project-item.is-active").textContent).toContain("A")
    expect(container.querySelector('.project-item[aria-label^="B,"]')).not.toBeNull()
    expect(container.querySelector('.project-item[aria-label^="C,"]')).not.toBeNull()
    expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
      "New terminal session",
    )
  })

  it("keeps the latest requested workspace while reconciling an older successful mutation", async () => {
    const first = deferred<BootstrapPayload>()
    const second = deferred<BootstrapPayload>()
    const reconcile = deferred<BootstrapPayload>()
    vi.mocked(api.addWorkspace)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => root.render(<App />))
    vi.mocked(api.bootstrap).mockReturnValue(reconcile.promise)
    act(() => {
      requestWorkspace("A")
      requestWorkspace("B")
    })
    await act(async () => second.resolve(workspacePayload("B")))
    expect(element(".project-item.is-active").textContent).toContain("B")
    await act(async () => first.resolve(workspacePayload("A")))
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(container.textContent).toContain("B session")
    await act(async () => reconcile.resolve(workspacePayload("A", "B")))
    expect(
      [...container.querySelectorAll(".project-item strong")].map((item) => item.textContent),
    ).toEqual(["A", "B"])
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(container.textContent).toContain("B session")
    await act(async () => element<HTMLButtonElement>(".project-item").click())
    expect(container.textContent).toContain("A session")
  })

  it("does not switch to an older request while the latest one is still pending", async () => {
    const first = deferred<BootstrapPayload>()
    const second = deferred<BootstrapPayload>()
    vi.mocked(api.addWorkspace)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => root.render(<App />))
    act(() => {
      requestWorkspace("A")
      requestWorkspace("B")
    })
    await act(async () => first.resolve(workspacePayload("A")))
    expect(element(".project-item.is-active").textContent).toContain("Fixture")
    vi.mocked(api.bootstrap).mockResolvedValue(workspacePayload("A", "B"))
    await act(async () => second.resolve(workspacePayload("A", "B")))
    expect(element(".project-item.is-active").textContent).toContain("B")
  })

  it("suppresses superseded workspace errors but reports failure of the latest request", async () => {
    const first = deferred<BootstrapPayload>()
    const second = deferred<BootstrapPayload>()
    vi.mocked(api.addWorkspace)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => root.render(<App />))
    act(() => {
      requestWorkspace("A")
      requestWorkspace("B")
    })
    await act(async () => first.reject(new Error("Obsolete workspace failure")))
    expect(container.textContent).not.toContain("Obsolete workspace failure")
    await act(async () => second.reject(new Error("Current workspace failure")))
    expect(container.textContent).toContain("Current workspace failure")
    expect(element(".project-item.is-active").textContent).toContain("Fixture")
  })

  it.each(["success", "failure"] as const)(
    "ignores an initial bootstrap %s arriving after a workspace switch",
    async (outcome) => {
      const initial = deferred<BootstrapPayload>()
      vi.mocked(api.bootstrap).mockReturnValue(initial.promise)
      vi.mocked(api.addWorkspace).mockResolvedValue(workspacePayload("B"))
      await act(async () => root.render(<App />))
      await act(async () => requestWorkspace("B"))
      await act(async () => {
        if (outcome === "success") initial.resolve(bootstrap)
        else initial.reject(new Error("Obsolete bootstrap failure"))
      })
      expect(element(".project-item.is-active").textContent).toContain("B")
      expect(container.textContent).toContain("B session")
      expect(container.textContent).not.toContain("Obsolete bootstrap failure")
    },
  )

  it("loads committed workspaces when a startup switch fails after superseding the initial bootstrap", async () => {
    const initial = deferred<BootstrapPayload>()
    const addition = deferred<BootstrapPayload>()
    vi.mocked(api.bootstrap).mockReturnValueOnce(initial.promise).mockResolvedValue(bootstrap)
    vi.mocked(api.addWorkspace).mockReturnValue(addition.promise)
    await act(async () => root.render(<App />))
    act(() => requestWorkspace("Missing"))
    await act(async () => initial.resolve(bootstrap))
    await act(async () => addition.reject(new Error("Workspace no longer exists")))
    expect(element(".project-item.is-active").textContent).toContain("Fixture")
    expect(container.textContent).toContain("Workspace no longer exists")
  })

  it("does not reconcile or report workspace requests after unmount", async () => {
    const first = deferred<BootstrapPayload>()
    const second = deferred<BootstrapPayload>()
    vi.mocked(api.addWorkspace)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => root.render(<App />))
    act(() => {
      requestWorkspace("A")
      requestWorkspace("B")
    })
    act(() => root.render(null))
    const bootstrapCalls = vi.mocked(api.bootstrap).mock.calls.length
    await act(async () => {
      first.resolve(workspacePayload("A"))
      second.reject(new Error("Unmounted workspace failure"))
    })
    expect(api.bootstrap).toHaveBeenCalledTimes(bootstrapCalls)
    await act(async () => root.render(<App />))
    expect(element(".project-item.is-active").textContent).toContain("Fixture")
    expect(container.textContent).not.toContain("Unmounted workspace failure")
  })

  it("keeps an installed identity across a channel switch and exposes only explicit relaunch", async () => {
    const completed: DesktopUpdateStatus = {
      ...desktopUpdate,
      revision: "2",
      policyState: "changing",
      includePrereleases: null,
      update: null,
      installed: desktopUpdate.update,
      installState: "installed",
    }
    vi.mocked(api.desktopUpdateStatus).mockResolvedValue(completed)
    vi.mocked(api.desktopUpdateCheck).mockResolvedValue(completed)
    await act(async () => root.render(<App />))
    const notice = element(".update-toast")
    expect(notice.textContent).toContain(t("ru", "desktopUpdateInstalled"))
    const retry = notice.querySelector<HTMLButtonElement>(".primary")!
    expect(retry.textContent).toBe(t("ru", "desktopUpdateRelaunch"))
    expect(installClientUpdate).not.toHaveBeenCalled()
    await act(async () => retry.click())
    expect(installClientUpdate).toHaveBeenCalledExactlyOnceWith(completed.installed!.candidateId)
    expect(confirm).not.toHaveBeenCalled()
    expect(element(".update-toast").textContent).toContain(t("ru", "desktopUpdateInstalled"))
  })

  it.each([
    { version: "99.0.0", prerelease: true },
    { version: "99.0.0-rc.1", prerelease: false },
  ])(
    "uses GitHub flag $prerelease for the $version notice and explicit preinstall confirmation",
    async ({ version, prerelease }) => {
      const native: DesktopUpdateStatus = {
        ...desktopUpdate,
        includePrereleases: true,
        update: { ...desktopUpdate.update!, version, prerelease },
      }
      vi.mocked(api.desktopUpdateCheck).mockResolvedValue(native)
      vi.mocked(api.desktopUpdateStatus).mockResolvedValue(native)
      await act(async () => root.render(<App />))
      expect(Boolean(container.querySelector('[data-testid="desktop-update-prerelease"]'))).toBe(
        prerelease,
      )
      const choice = deferred<boolean>()
      vi.mocked(confirm).mockReturnValueOnce(choice.promise)
      act(() => installButton().click())
      if (prerelease) {
        expect(confirm).toHaveBeenCalledTimes(1)
        expect(vi.mocked(confirm).mock.calls[0][0]).toContain(version)
        expect(installClientUpdate).not.toHaveBeenCalled()
        await act(async () => choice.resolve(false))
        expect(installClientUpdate).not.toHaveBeenCalled()
      } else {
        await act(async () => Promise.resolve())
        expect(confirm).not.toHaveBeenCalled()
        expect(installClientUpdate).toHaveBeenCalledExactlyOnceWith(native.update!.candidateId)
      }
    },
  )

  it.each([".update-pill", ".update-toast .button.primary"])(
    "explains the missing project for OMP update from %s",
    async (selector) => {
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language: "en", lastWorkspace: null },
        workspaces: [],
        sessions: [],
      })
      vi.mocked(api.checkOmpUpdate).mockResolvedValue({
        hasUpdate: true,
        currentVersion: "18.1.19",
        latestVersion: "99.0.0",
        message: "Fixture runtime update",
      })
      await act(async () => root.render(<App />))
      expect(container.querySelector(".empty-workspace")).not.toBeNull()
      expect(container.textContent).not.toContain(t("en", "requireProjectDir"))
      await act(async () => element<HTMLButtonElement>(selector).click())
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(container.textContent).toContain(t("en", "requireProjectDir"))
    },
  )

  it.each([
    { verified: true, pty: false, remains: false },
    { verified: false, pty: false, remains: true },
    { verified: true, pty: true, remains: true },
  ])(
    "reconciles an externally updated OMP only with a verified check (verified=$verified, pty=$pty)",
    async ({ verified, pty, remains }) => {
      const installed = "18.1.20"
      vi.mocked(api.checkOmpUpdate).mockResolvedValue({
        hasUpdate: true,
        currentVersion: "18.1.19",
        latestVersion: installed,
        message: "",
      })
      await act(async () => root.render(<App />))
      expect(element(".update-pill").textContent).toContain(installed)
      expect(container.textContent).toContain(t("ru", "updateToastTitle"))

      if (pty) {
        const listener = vi
          .mocked(listen)
          .mock.calls.find(([event]) => event === "omp-update-notice")
        expect(listener).toBeDefined()
        const callback = listener![1] as EventCallback<{ terminalId: string }>
        await act(async () =>
          callback({
            event: "omp-update-notice",
            id: 1,
            payload: { terminalId: "terminal-fixture" },
          }),
        )
      }

      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        runtime: { ...bootstrap.runtime, ompVersion: `omp/${installed}` },
      })
      const check = {
        hasUpdate: false,
        currentVersion: installed,
        latestVersion: verified ? installed : null,
        confirmedCurrent: verified,
        message: "",
      }
      vi.mocked(api.checkOmpUpdate).mockResolvedValue(check)
      await act(async () =>
        element<HTMLButtonElement>(`button[title="${t("ru", "refresh")}"]`).click(),
      )

      expect(element(".runtime-pill").textContent).toContain(installed)
      expect(Boolean(container.querySelector(".update-pill"))).toBe(remains)
      expect(container.textContent?.includes(t("ru", "updateToastTitle"))).toBe(remains)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("starts the explicit OMP update normally with a selected project", async () => {
    vi.mocked(api.bootstrap).mockResolvedValue({
      ...bootstrap,
      settings: { ...bootstrap.settings, language: "en" },
    })
    vi.mocked(api.checkOmpUpdate).mockResolvedValue({
      hasUpdate: true,
      currentVersion: "18.1.19",
      latestVersion: "99.0.0",
      message: "Fixture runtime update",
    })
    await act(async () => root.render(<App />))
    await act(async () => element<HTMLButtonElement>(".update-pill").click())
    expect(api.startTerminal).toHaveBeenCalledExactlyOnceWith(
      bootstrap.workspaces[0].path,
      null,
      120,
      36,
      ["update"],
    )
    expect(container.textContent).not.toContain(t("en", "requireProjectDir"))
  })

  it.each(["session", "utility"] as const)(
    "guards a successful %s spawn before React publishes its tab",
    async (kind) => {
      const launch = deferred<TerminalStarted>()
      vi.mocked(api.startTerminal).mockReturnValue(launch.promise)
      if (kind === "utility") {
        vi.mocked(api.checkOmpUpdate).mockResolvedValue({
          hasUpdate: true,
          currentVersion: "18.1.19",
          latestVersion: "99.0.0",
          message: "Fixture runtime update",
        })
      }
      await act(async () => root.render(<App />))
      await act(async () => {
        element(kind === "session" ? ".new-session-button" : ".update-pill").click()
        launch.resolve(started)
        // Drain spawn continuations while act still holds the React commit.
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        expect(container.querySelector(".terminal-tab")).toBeNull()
        // Exercise the real updater action, not the disabled button's separate UI guard.
        await updaterAction.install!()
      })
      expect(installClientUpdate).not.toHaveBeenCalled()
      expect(confirm).not.toHaveBeenCalled()

      // Publication releases the transient gate, but the live process still requires consent.
      const confirmation = deferred<boolean>()
      vi.mocked(confirm).mockReturnValue(confirmation.promise)
      await act(async () => installButton().click())
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(installClientUpdate).not.toHaveBeenCalled()
      await act(async () => confirmation.resolve(false))
      expect(installClientUpdate).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])(
    "retains provider-pin focus across a replacement terminal without reclaiming external focus (%s)",
    async (externalFocus) => {
      const restart = deferred<TerminalStarted>()
      vi.mocked(api.setTerminalPrimaryProviderPin).mockReturnValue(restart.promise)
      await mountAndResume()
      const outside = document.createElement("button")
      document.body.appendChild(outside)
      try {
        const pin = element<HTMLButtonElement>(".primary-provider-pin")
        act(() => {
          pin.focus()
          pin.click()
        })
        expect(pin.disabled).toBe(true)
        expect(document.activeElement).toBe(element(".session-controls"))
        if (externalFocus) act(() => outside.focus())
        await act(async () =>
          restart.resolve({ ...started, terminalId: "terminal-restarted", processId: 102 }),
        )
        const currentPin = element<HTMLButtonElement>(".primary-provider-pin")
        expect(currentPin.disabled).toBe(false)
        expect(currentPin.getAttribute("aria-checked")).toBe("true")
        expect(document.activeElement).toBe(externalFocus ? outside : currentPin)
      } finally {
        outside.remove()
      }
    },
  )

  it("preserves a cue from the new native terminal while provider-pin restart awaits its response", async () => {
    const restart = deferred<TerminalStarted>()
    vi.mocked(api.setTerminalPrimaryProviderPin).mockReturnValue(restart.promise)
    await mountAndResume()
    act(() => element(".primary-provider-pin").click())
    const receive = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "pty-runtime")![1] as EventCallback<PtyRuntimeEvent>
    const send = (
      kind: PtyRuntimeEvent["kind"],
      toolApprovalScope: number,
      terminalId = "approval-after-restart",
    ) =>
      receive({
        event: "pty-runtime",
        id: 1,
        payload: {
          terminalId,
          kind,
          toolApprovalScope,
          activity: null,
          model: null,
          modelRole: null,
          thinkingLevel: null,
          configuredThinkingLevel: null,
          errorMessage: null,
          fallbackFrom: null,
          fallbackTo: null,
          fallbackRole: null,
          resolvedModelIsFallback: null,
        },
      })
    await act(async () => send("toolApprovalPending", 42))
    expect(container.querySelector(".terminal-tab-approval")).toBeNull()
    await act(async () =>
      restart.resolve({
        ...started,
        terminalId: "approval-after-restart",
        toolApprovalScope: 42,
      }),
    )
    expect(container.querySelector(".terminal-tab-approval")).not.toBeNull()
    await act(async () => send("toolApprovalCleared", 41))
    expect(container.querySelector(".terminal-tab-approval")).not.toBeNull()
    await act(async () => send("toolApprovalCleared", 42))
    expect(container.querySelector(".terminal-tab-approval")).toBeNull()
  })

  it("does not start a Desktop installer while provider-pin restart is pending, even before a render", async () => {
    const restart = deferred<TerminalStarted>()
    vi.mocked(api.setTerminalPrimaryProviderPin).mockReturnValue(restart.promise)
    await mountAndResume()
    const install = installButton()
    act(() => {
      element(".primary-provider-pin").click()
      install.click()
    })
    expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledTimes(1)
    expect(confirm).not.toHaveBeenCalled()
    expect(installClientUpdate).not.toHaveBeenCalled()
    await act(async () => installButton().click())
    expect(installClientUpdate).not.toHaveBeenCalled()
    await act(async () => restart.reject(new Error("Fixture restart failure")))
    await act(async () => installButton().click())
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(installClientUpdate).toHaveBeenCalledTimes(1)
  })

  it("blocks pin and new launches during confirmation and install, then releases them on failure", async () => {
    const confirmation = deferred<boolean>()
    const installer = deferred<void>()
    vi.mocked(confirm).mockReturnValue(confirmation.promise)
    vi.mocked(installClientUpdate).mockReturnValue(installer.promise)
    await mountAndResume()
    const pin = element<HTMLButtonElement>(".primary-provider-pin")
    const launch = element<HTMLButtonElement>(".new-tab-button")
    act(() => {
      installButton().click()
      pin.click()
      launch.click()
    })
    expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
    expect(api.startTerminal).toHaveBeenCalledTimes(1)
    expect(pin.disabled).toBe(true)
    expect(installClientUpdate).not.toHaveBeenCalled()
    await act(async () => confirmation.resolve(true))
    expect(installClientUpdate).toHaveBeenCalledTimes(1)
    act(() => pin.click())
    expect(api.setTerminalPrimaryProviderPin).not.toHaveBeenCalled()
    expect(element<HTMLSelectElement>(".session-model-select").disabled).toBe(false)
    await act(async () => installer.reject(new Error("Fixture install failure")))
    expect(pin.disabled).toBe(false)
    await act(async () => pin.click())
    expect(api.setTerminalPrimaryProviderPin).toHaveBeenCalledTimes(1)
  })

  it("names one open terminal and searches by either name without editing the saved title", async () => {
    await mountAndResume()
    const original = element(".terminal-tab-label").textContent
    const trigger = element<HTMLButtonElement>(".terminal-tab-label-trigger")
    const field = () => element<HTMLInputElement>(".terminal-tab-label-dialog input")
    const edit = async (input: HTMLInputElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }
    await act(async () => trigger.click())
    expect(document.activeElement).toBe(field())
    await edit(field(), "x".repeat(81))
    expect(field().value).toHaveLength(81)
    expect(field().getAttribute("aria-invalid")).toBe("true")
    expect(element<HTMLButtonElement>(".terminal-tab-label-dialog [type=submit]").disabled).toBe(
      true,
    )

    await edit(field(), "  Заметки по миграции  ")
    await act(async () => element(".terminal-tab-label-dialog [type=submit]").click())
    expect(document.activeElement).toBe(trigger)
    expect(element(".terminal-tab-label").textContent).toBe("Заметки по миграции")
    expect(api.startTerminal).toHaveBeenCalledTimes(1)

    vi.mocked(api.startTerminal).mockResolvedValue({ ...started, terminalId: "terminal-2" })
    await act(async () => element(".new-tab-button").click())
    expect(element(".terminal-tab.is-active .terminal-tab-label").textContent).not.toBe(
      "Заметки по миграции",
    )
    await act(async () => element(".terminal-tab-picker-trigger").click())
    const query = element<HTMLInputElement>(".terminal-tab-picker input")
    await edit(query, "МИГРАЦИИ")
    let result = element(".terminal-tab-picker-result")
    expect(container.querySelectorAll(".terminal-tab-picker-result")).toHaveLength(1)
    expect(result.textContent).toContain(original)
    await edit(query, original ?? "")
    result = element(".terminal-tab-picker-result")
    expect(container.querySelectorAll(".terminal-tab-picker-result")).toHaveLength(1)
    expect(result.textContent).toContain("Заметки по миграции")
    await act(async () => result.click())

    await act(async () => trigger.click())
    await edit(field(), "Unapplied")
    await act(async () =>
      field().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(element(".terminal-tab.is-active .terminal-tab-label").textContent).toBe(
      "Заметки по миграции",
    )
    await act(async () => trigger.click())
    const reset = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".terminal-tab-label-buttons button"),
    ).find((button) => button.textContent?.includes("автоматическое"))
    expect(reset).toBeDefined()
    await act(async () => reset?.click())
    expect(element(".terminal-tab.is-active .terminal-tab-label").textContent).toBe(original)
    expect(api.startTerminal).toHaveBeenCalledTimes(2)
    expect(invokeMock.mock.calls.some(([command]) => command === "set_session_title_pin")).toBe(
      false,
    )
  })

  it("explicitly focuses a tab picked from search even when it is already active", async () => {
    await mountAndResume()
    const terminal = (id: string) => element<HTMLElement>(`[data-terminal-id="${id}"]`)
    const sequence = (id: string) => Number(terminal(id).dataset.focusSequence)
    const openPicker = async () => {
      const trigger = element<HTMLButtonElement>(".terminal-tab-picker-trigger")
      trigger.focus()
      await act(async () => trigger.click())
    }
    const before = sequence(started.terminalId)
    await openPicker()
    await act(async () =>
      element<HTMLButtonElement>(".terminal-tab-picker-result[aria-current]").click(),
    )
    expect(sequence(started.terminalId)).toBeGreaterThan(before)
    expect(terminal(started.terminalId).dataset.active).toBe("true")
    expect(container.querySelector(".terminal-tab-picker")).toBeNull()
    expect(api.startTerminal).toHaveBeenCalledTimes(1)

    vi.mocked(api.startTerminal).mockResolvedValue({
      ...started,
      terminalId: "terminal-2",
      processId: 102,
    })
    await act(async () => element<HTMLButtonElement>(".new-tab-button").click())
    const priorSequence = sequence(started.terminalId)
    await openPicker()
    await act(async () =>
      element<HTMLButtonElement>(".terminal-tab-picker-result:not([aria-current])").click(),
    )
    expect(terminal(started.terminalId).dataset.active).toBe("true")
    expect(sequence(started.terminalId)).toBeGreaterThan(priorSequence)
    expect(api.startTerminal).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["default", "qualified"],
    ["resume", "qualified"],
    ["default", "literal"],
    ["resume", "literal"],
    ["default", "ambiguous"],
    ["resume", "ambiguous"],
  ] as const)(
    "preserves %s %s catalog identity during launch initialization",
    async (source, kind) => {
      const initial = config("Initial")
      const target = {
        ...initial.models[0],
        provider: "beta",
        id: kind === "literal" ? "shared:high" : "shared",
        selector: kind === "literal" ? "beta/shared:high" : "beta/shared",
        name: "Intended model",
        thinking: ["high"],
      }
      const collision = {
        ...initial.models[0],
        provider: "alpha",
        id: kind === "ambiguous" ? "shared" : target.selector,
        selector: kind === "ambiguous" ? "alpha/shared" : `alpha/${target.selector}`,
        name: "Other declaration",
        thinking: ["low"],
      }
      const selector = kind === "ambiguous" ? "shared" : target.selector
      vi.mocked(api.loadOmpConfig).mockResolvedValue({
        ...initial,
        defaultThinkingLevel: "off",
        models: [collision, target],
        roles: initial.roles.map((role) => ({
          ...role,
          selector: source === "default" ? selector : role.selector,
        })),
      })
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        sessions: bootstrap.sessions.map((session) => ({
          ...session,
          model: source === "resume" ? selector : null,
          configuredThinkingLevel: "off",
        })),
      })
      await mountAndResume()
      expect(element<HTMLSelectElement>(".session-model-select").value).toBe(selector)
      const thinking = element<HTMLSelectElement>(".session-thinking-select")
      expect(thinking.disabled).toBe(kind === "ambiguous")
      if (kind !== "ambiguous") {
        expect(thinking.value).toBe("off")
        expect([...thinking.options].map((option) => option.value)).toEqual(["off", "auto", "high"])
      }
      expect(api.switchTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["default", "resume"] as const)(
    "retains ambiguous literal selectors through %s initialization without resolving a different stripped ID",
    async (source) => {
      const initial = config("Initial")
      const make = (provider: string, id: string) => ({
        ...initial.models[0],
        provider,
        id,
        selector: `${provider}/${id}`,
        name: `${provider} ${id}`,
      })
      vi.mocked(api.loadOmpConfig).mockResolvedValue({
        ...initial,
        models: [
          make("alpha", "shared:high"),
          make("beta", "shared:high"),
          make("gamma", "shared"),
        ],
        roles: initial.roles.map((role) => ({
          ...role,
          selector: source === "default" ? "shared:high" : role.selector,
        })),
      })
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        sessions: bootstrap.sessions.map((session) => ({
          ...session,
          model: source === "resume" ? "shared:high" : null,
        })),
      })
      await mountAndResume()
      expect(element<HTMLSelectElement>(".session-model-select").value).toBe("shared:high")
      expect(element<HTMLSelectElement>(".session-thinking-select").disabled).toBe(true)
      expect(api.switchTerminal).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])(
    "passes exact selected catalog identity and thinking metadata to the switch boundary (%s)",
    async (literal) => {
      const initial = config("Initial")
      const target = {
        ...initial.models[0],
        provider: "beta",
        id: literal ? "shared:high" : "shared",
        selector: literal ? "beta/shared:high" : "beta/shared",
        name: "Intended model",
        thinking: ["high"],
      }
      const collision = {
        ...initial.models[0],
        provider: "alpha",
        id: target.selector,
        selector: `alpha/${target.selector}`,
        name: "Raw ID collision",
        thinking: ["low"],
      }
      vi.mocked(api.loadOmpConfig).mockResolvedValue({
        ...initial,
        models: [...initial.models, collision, target],
      })
      const pending = deferred<Awaited<ReturnType<typeof api.switchTerminal>>>()
      vi.mocked(api.switchTerminal).mockReturnValue(pending.promise)
      await mountAndResume()
      await act(async () => {
        const select = element<HTMLSelectElement>(".session-model-select")
        select.value = target.selector
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(api.switchTerminal).toHaveBeenCalledTimes(1)
      expect(vi.mocked(api.switchTerminal).mock.calls[0].slice(0, 4)).toEqual([
        started.terminalId,
        target.selector,
        "high",
        ["off", "auto", "high"],
      ])
      expect(element<HTMLSelectElement>(".session-model-select").disabled).toBe(true)
      await act(async () => pending.reject(new Error("Synthetic switch failure")))
      expect(element<HTMLSelectElement>(".session-model-select").disabled).toBe(false)
    },
  )

  it.each(["send", "discard"] as const)(
    "retains open tab search while pending %s recovery requests terminal focus",
    async (action) => {
      const initial = config("Initial")
      const alternate = config("Alternate").models[0]
      vi.mocked(api.loadOmpConfig).mockResolvedValue({
        ...initial,
        models: [...initial.models, alternate],
      })
      const recovery = {
        terminalId: started.terminalId,
        generation: 3,
        token: "synthetic-recovery",
        byteCount: 25,
        state: "pending" as const,
      }
      vi.mocked(api.switchTerminal).mockRejectedValue({
        code: "terminal_switch_input_recovery",
        message: "Preserved draft",
        recovery,
      })
      const pending = deferred<void>()
      vi.mocked(
        action === "send" ? api.sendSwitchInputRecovery : api.discardSwitchInputRecovery,
      ).mockReturnValue(pending.promise)
      await mountAndResume()
      await act(async () => {
        const selector = element<HTMLSelectElement>(".session-model-select")
        selector.value = alternate.selector
        selector.dispatchEvent(new Event("change", { bubbles: true }))
      })
      const recoveryButtons = element(
        ".switch-input-recovery-actions",
      ).querySelectorAll<HTMLButtonElement>("button")
      await act(async () => recoveryButtons[action === "send" ? 0 : 1].click())
      const before = Number(element<HTMLElement>("[data-terminal-id]").dataset.focusSequence)
      await act(async () => element<HTMLButtonElement>(".terminal-tab-picker-trigger").click())
      const input = element<HTMLInputElement>(".terminal-tab-picker input")
      expect(document.activeElement).toBe(input)
      await act(async () => pending.resolve(undefined))
      expect(container.querySelector(".switch-input-recovery")).toBeNull()
      expect(
        Number(element<HTMLElement>("[data-terminal-id]").dataset.focusSequence),
      ).toBeGreaterThan(before)
      expect(container.querySelector(".terminal-tab-picker input")).toBe(input)
      expect(document.activeElement).toBe(input)
    },
  )

  it.each(["error", "string"] as const)(
    "reports a rejected recovery confirmation (%s) without marking the input as sent",
    async (failureKind) => {
      const initial = config("Initial")
      const alternate = config("Alternate").models[0]
      vi.mocked(api.loadOmpConfig).mockResolvedValue({
        ...initial,
        models: [...initial.models, alternate],
      })
      const recovery = {
        terminalId: started.terminalId,
        generation: 3,
        token: "synthetic-confirmation-recovery",
        byteCount: 25,
        state: "pending" as const,
      }
      vi.mocked(api.switchTerminal).mockRejectedValue({
        code: "terminal_switch_input_recovery",
        message: "Preserved draft",
        recovery,
      })
      const confirmation = deferred<boolean>()
      vi.mocked(confirm).mockReturnValueOnce(confirmation.promise)
      await mountAndResume()
      await act(async () => {
        const selector = element<HTMLSelectElement>(".session-model-select")
        selector.value = alternate.selector
        selector.dispatchEvent(new Event("change", { bubbles: true }))
      })
      const buttons = () =>
        element(".switch-input-recovery-actions").querySelectorAll<HTMLButtonElement>("button")
      const focusSequence = element<HTMLElement>("[data-terminal-id]").dataset.focusSequence
      await act(async () => buttons()[0].click())
      expect(api.sendSwitchInputRecovery).not.toHaveBeenCalled()
      const message = "Synthetic recovery confirmation unavailable"
      await act(async () =>
        confirmation.reject(failureKind === "error" ? new Error(message) : message),
      )
      expect(container.querySelector(".error-toast")?.textContent).toContain(message)
      expect(container.querySelector(".switch-input-recovery.is-failedSend")).toBeNull()
      expect(buttons()[0].disabled).toBe(false)
      expect(buttons()[1].disabled).toBe(false)
      expect(element<HTMLElement>("[data-terminal-id]").dataset.focusSequence).toBe(focusSequence)
      expect(api.sendSwitchInputRecovery).not.toHaveBeenCalled()
      expect(api.discardSwitchInputRecovery).not.toHaveBeenCalled()

      vi.mocked(confirm).mockResolvedValueOnce(false)
      await act(async () => buttons()[0].click())
      expect(api.sendSwitchInputRecovery).not.toHaveBeenCalled()
      expect(buttons()[0].disabled).toBe(false)

      await act(async () => buttons()[0].click())
      expect(api.sendSwitchInputRecovery).toHaveBeenCalledExactlyOnceWith(
        started.terminalId,
        recovery.generation,
        recovery.token,
      )
      expect(api.discardSwitchInputRecovery).not.toHaveBeenCalled()
      expect(container.querySelector(".switch-input-recovery")).toBeNull()
    },
  )

  it("lets the user discard preserved input after an unstructured send failure without offering a duplicate send", async () => {
    const initial = config("Initial")
    const alternate = config("Alternate").models[0]
    vi.mocked(api.loadOmpConfig).mockResolvedValue({
      ...initial,
      models: [...initial.models, alternate],
    })
    const recovery = {
      terminalId: started.terminalId,
      generation: 3,
      token: "opaque-recovery",
      byteCount: 25,
      state: "pending" as const,
    }
    vi.mocked(api.switchTerminal).mockRejectedValue({
      code: "terminal_switch_input_recovery",
      message: "Preserved draft",
      recovery,
    })
    const send = deferred<void>()
    vi.mocked(api.sendSwitchInputRecovery).mockReturnValue(send.promise)
    await mountAndResume()
    act(() => {
      const selector = element<HTMLSelectElement>(".session-model-select")
      selector.value = alternate.selector
      selector.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => {})
    const actions = () => element(".switch-input-recovery-actions")
    const buttons = () => actions().querySelectorAll<HTMLButtonElement>("button")
    expect(buttons()[0].disabled).toBe(false)
    await act(async () => buttons()[0].click())
    expect(api.sendSwitchInputRecovery).toHaveBeenCalledWith(
      started.terminalId,
      recovery.generation,
      recovery.token,
    )
    expect(buttons()[1].disabled).toBe(true)
    await act(async () => send.reject(new Error("Transport dropped after write")))
    expect(buttons()[0].disabled).toBe(true)
    expect(buttons()[1].disabled).toBe(false)
    expect(actions().closest(".switch-input-recovery")?.classList.contains("is-failedSend")).toBe(
      true,
    )
    await act(async () => buttons()[1].click())
    expect(api.discardSwitchInputRecovery).toHaveBeenCalledWith(
      started.terminalId,
      recovery.generation,
      recovery.token,
    )
    expect(api.sendSwitchInputRecovery).toHaveBeenCalledTimes(1)
    expect(container.querySelector(".switch-input-recovery")).toBeNull()
  })

  it("keeps the current project and reports a repeat-launch path resolution failure", async () => {
    await act(async () => root.render(<App />))
    const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "single-instance")
    expect(subscription).toBeDefined()
    const receive = subscription![1] as EventCallback<SingleInstanceEvent>
    await act(async () =>
      receive({
        event: "single-instance",
        id: 1,
        payload: { workspace: null, error: "Audit launch path needs an absolute directory" },
      }),
    )
    expect(element(".project-item.is-active").textContent).toContain("Fixture")
    expect(container.querySelector(".error-toast")?.textContent).toContain(
      "Audit launch path needs an absolute directory",
    )
    expect(api.addWorkspace).not.toHaveBeenCalled()
  })

  it.each(["newer", "unchanged"] as const)(
    "reconciles a late pty-session bootstrap with %s user selection",
    async (choice) => {
      const projects = {
        ...bootstrap,
        sessions: [
          bootstrap.sessions[0],
          {
            ...bootstrap.sessions[0],
            id: "second-session",
            title: "Second session",
            filePath: "C:/fixture/sessions/second.jsonl",
            updatedAt: 0,
          },
        ],
      }
      const pending = deferred<BootstrapPayload>()
      vi.mocked(api.bootstrap).mockResolvedValueOnce(projects).mockReturnValueOnce(pending.promise)
      await mountAndResume()
      const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "pty-session")
      expect(subscription).toBeDefined()
      const receive = subscription![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 1,
          payload: { terminalId: started.terminalId, session: projects.sessions[0] },
        }),
      )
      if (choice === "newer") {
        act(() => element('.session-select[aria-label="Second session"]').click())
      }
      await act(async () => pending.resolve(projects))
      expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
        choice === "newer" ? "Second session" : projects.sessions[0].title,
      )
    },
  )

  it.each(["resolve", "reject"] as const)(
    "keeps the latest terminal's session selected when its bootstrap %ss after an older terminal refresh",
    async (settlement) => {
      const projects = {
        ...bootstrap,
        sessions: [
          bootstrap.sessions[0],
          {
            ...bootstrap.sessions[0],
            id: "second-session",
            title: "Second session",
            filePath: "C:/fixture/sessions/second.jsonl",
            updatedAt: 0,
          },
        ],
      }
      const first = deferred<BootstrapPayload>()
      const second = deferred<BootstrapPayload>()
      const secondTerminal = { ...started, terminalId: "terminal-2", processId: 102 }
      vi.mocked(api.bootstrap)
        .mockResolvedValueOnce(projects)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
      vi.mocked(api.startTerminal)
        .mockResolvedValueOnce(started)
        .mockResolvedValueOnce(secondTerminal)
      await mountAndResume()
      await act(async () => element(".new-tab-button").click())
      expect(container.querySelectorAll(".terminal-tab")).toHaveLength(2)
      const subscription = vi.mocked(listen).mock.calls.find(([event]) => event === "pty-session")
      expect(subscription).toBeDefined()
      const receive = subscription![1] as EventCallback<PtySessionEvent>
      await act(async () =>
        receive({
          event: "pty-session",
          id: 1,
          payload: { terminalId: started.terminalId, session: projects.sessions[0] },
        }),
      )
      await act(async () =>
        receive({
          event: "pty-session",
          id: 2,
          payload: { terminalId: secondTerminal.terminalId, session: projects.sessions[1] },
        }),
      )
      expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
        "Second session",
      )
      await act(async () => first.resolve(projects))
      expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
        "Second session",
      )
      expect(element('.session-select[aria-label="Fixture session"]')).toBeTruthy()
      await act(async () => {
        if (settlement === "resolve") second.resolve(projects)
        else second.reject(new Error("Second terminal refresh failed"))
      })
      expect(element('.session-select[aria-pressed="true"]').getAttribute("aria-label")).toBe(
        "Second session",
      )
      expect(element('.session-select[aria-label="Fixture session"]')).toBeTruthy()
      if (settlement === "reject") {
        expect(container.querySelector(".error-toast")?.textContent).toContain(
          "Second terminal refresh failed",
        )
      }
    },
  )

  it.each(["close", "escape", "backdrop"] as const)(
    "keeps pending Settings open after accidental %s and preserves a failed draft",
    async (route) => {
      const pending = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
      vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(pending.promise)
      await act(async () => root.render(<App />))
      await openAndChangeSettings()
      act(() => element(".settings-actions .primary").click())
      act(() => {
        if (route === "escape") {
          element(".settings-panel").dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          )
        } else if (route === "backdrop") {
          element(".settings-backdrop").dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true }),
          )
        } else {
          element(".settings-header button").click()
        }
      })
      expect(container.querySelector('[aria-labelledby="settings-title"]')).not.toBeNull()
      await act(async () => pending.reject(new Error("Pending draft save failed")))
      expect(element<HTMLSelectElement>("#app-font-size").value).toBe("18")
      expect(container.querySelector(".settings-save-error")?.textContent).toContain(
        "Pending draft save failed",
      )
      expect(container.querySelector('[role="alertdialog"]')).toBeNull()
      expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
    },
  )

  it.each(["cancel", "incidents", "resources"] as const)(
    "shows a late Save failure after Settings leaves through %s",
    async (route) => {
      const pending = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
      vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(pending.promise)
      await act(async () => root.render(<App />))
      await openAndChangeSettings()
      act(() => element(".settings-actions .primary").click())
      await act(async () => {
        const selectors = {
          cancel: ".settings-actions .secondary",
          incidents: ".incident-center-trigger",
          resources: ".resource-health-trigger",
        }
        element(selectors[route]).click()
      })
      expect(container.querySelector('[aria-labelledby="settings-title"]')).toBeNull()
      await act(async () => pending.reject(new Error("Audit Save failure after unmount")))
      expect(container.querySelector(".error-toast")?.textContent).toContain(
        "Audit Save failure after unmount",
      )
      expect(document.documentElement.style.fontSize).toBe("16px")
    },
  )

  it.each(["ru", "en"] as const)(
    "reports only committed Save changes inside the open %s dialog, including repeated saves",
    async (language) => {
      const initial = { ...bootstrap, settings: { ...bootstrap.settings, language } }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      await act(async () =>
        root.render(
          <StrictMode>
            <App />
          </StrictMode>,
        ),
      )
      await openAndChangeSettings()
      const status = element(".settings-save-status")
      expect(status.textContent).toBe("")
      expect(status.getAttribute("role")).toBe("status")
      expect(status.getAttribute("aria-atomic")).toBe("true")
      for (const [submitted, newer] of [
        [18, 20],
        [20, 22],
      ]) {
        const pending = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
        vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(pending.promise)
        act(() => element(".settings-actions .primary").click())
        expect(status.textContent).toBe(t(language, "saving"))
        expect(container.querySelector(".notice-toast")).toBeNull()
        const size = element<HTMLSelectElement>("#app-font-size")
        act(() => {
          size.focus()
          size.value = String(newer)
          size.dispatchEvent(new Event("change", { bubbles: true }))
        })
        expect(api.saveSettingsBundle).toHaveBeenLastCalledWith(
          expect.objectContaining({ update: expect.objectContaining({ appFontSize: submitted }) }),
        )
        await act(async () =>
          pending.resolve({
            bootstrap: { ...initial, settings: { ...initial.settings, appFontSize: submitted } },
            ompConfig: config("Saved"),
          }),
        )
        expect(element(".settings-save-status")).toBe(status)
        expect(status.textContent).toBe(
          language === "ru"
            ? "Отправленные изменения настроек сохранены. Более поздние правки не включены."
            : "Submitted settings changes were saved. Later edits are not included.",
        )
        expect(size.value).toBe(String(newer))
        expect(document.activeElement).toBe(size)
        expect(element<HTMLButtonElement>(".settings-actions .primary").disabled).toBe(false)
        expect(container.querySelector(".notice-toast")).toBeNull()
      }
      vi.mocked(api.bootstrap).mockResolvedValueOnce({
        ...initial,
        settings: { ...initial.settings, appFontSize: 20 },
      })
      vi.mocked(api.saveSettingsBundle).mockRejectedValueOnce(new Error("Next Save failed"))
      await act(async () => element(".settings-actions .primary").click())
      expect(status.textContent).toBe("")
      expect(element(".settings-save-error").textContent).toContain("Next Save failed")
      expect(container.querySelector(".notice-toast")).toBeNull()
      expect(api.saveSettingsBundle).toHaveBeenCalledTimes(3)
    },
  )

  it.each(["cancel", "incidents", "resources"] as const)(
    "reports a committed Save once after Settings leaves through %s",
    async (route) => {
      const pending = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
      vi.mocked(api.saveSettingsBundle).mockReturnValueOnce(pending.promise)
      await act(async () => root.render(<App />))
      await openAndChangeSettings()
      act(() => element(".settings-actions .primary").click())
      await act(async () => {
        const selectors = {
          cancel: ".settings-actions .secondary",
          incidents: ".incident-center-trigger",
          resources: ".resource-health-trigger",
        }
        element(selectors[route]).click()
      })
      expect(container.querySelector(".notice-toast")).toBeNull()
      await act(async () =>
        pending.resolve({
          bootstrap: { ...bootstrap, settings: { ...bootstrap.settings, appFontSize: 18 } },
          ompConfig: config("Saved"),
        }),
      )
      expect(container.querySelector('[aria-labelledby="settings-title"]')).toBeNull()
      expect(document.documentElement.style.fontSize).toBe("18px")
      expect(container.querySelectorAll(".notice-toast")).toHaveLength(1)
      expect(element(".notice-toast").textContent).toBe(
        "Отправленные изменения настроек сохранены. Более поздние правки не включены.",
      )
      expect(element(".notice-toast").getAttribute("role")).toBe("status")
      expect(api.saveSettingsBundle).toHaveBeenCalledTimes(1)
      if (route === "cancel") {
        await act(async () => element(".runtime-pill").click())
        expect(element<HTMLSelectElement>("#app-font-size").value).toBe("18")
        expect(element(".settings-save-status").textContent).toBe("")
        expect(container.querySelectorAll(".notice-toast")).toHaveLength(1)
      }
    },
  )

  it("keeps a reopened draft and its pending Save distinct from an older successful Save", async () => {
    const first = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
    const second = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
    vi.mocked(api.saveSettingsBundle)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => root.render(<App />))
    await openAndChangeSettings()
    act(() => element(".settings-actions .primary").click())
    act(() => element(".settings-actions .secondary").click())
    await openAndChangeSettings()
    act(() => {
      const size = element<HTMLSelectElement>("#app-font-size")
      size.value = "20"
      size.dispatchEvent(new Event("change", { bubbles: true }))
    })
    act(() => element(".settings-actions .primary").click())
    await act(async () =>
      first.resolve({
        bootstrap: { ...bootstrap, settings: { ...bootstrap.settings, appFontSize: 18 } },
        ompConfig: config("First"),
      }),
    )
    expect(element<HTMLSelectElement>("#app-font-size").value).toBe("20")
    expect(element(".settings-save-status").textContent).toBe(t("ru", "saving"))
    expect(container.querySelectorAll(".notice-toast")).toHaveLength(1)
    // The first write committed; the second error is not evidence of rollback.
    vi.mocked(api.bootstrap).mockResolvedValueOnce({
      ...bootstrap,
      settings: { ...bootstrap.settings, appFontSize: 18 },
    })
    await act(async () => second.reject(new Error("Second Save failed")))
    expect(element(".settings-save-status").textContent).toBe("")
    expect(container.querySelectorAll(".notice-toast")).toHaveLength(1)
    expect(element(".settings-save-error").textContent).toContain("Second Save failed")
    expect(document.documentElement.style.fontSize).toBe("18px")
    expect(api.saveSettingsBundle).toHaveBeenCalledTimes(2)
  })

  it.each(["save", "refresh"] as const)(
    "recovers from a Settings %s failure through Retry without showing a duplicate toast",
    async (operation) => {
      const actual = await vi.importActual<typeof api>("./api")
      vi.mocked(api.bootstrap).mockImplementation(actual.bootstrap)
      vi.mocked(api.saveSettingsBundle).mockImplementation(actual.saveSettingsBundle)
      const pending = deferred<unknown>()
      const restored = {
        ...bootstrap,
        sessions: [{ ...bootstrap.sessions[0], title: "Recovered session" }],
      }
      const unavailable = {
        code: "settings_unavailable",
        message: "Audit settings storage unavailable",
        details: "Audit disk unavailable",
        settingsPath: "C:/fixture/settings.json",
        backupPath: null,
        failureStage: "read",
      }
      let bootstrapRequests = 0
      invokeMock.mockImplementation((command) => {
        if (command === "bootstrap") {
          ++bootstrapRequests
          // Read-only Save reconciliation must not silently repair unavailable storage.
          if (operation === "save" && bootstrapRequests === 2) return Promise.reject(unavailable)
          return Promise.resolve(bootstrapRequests === 1 ? bootstrap : restored)
        }
        if (command === "recheck_omp_runtime") return Promise.resolve(bootstrap.runtime)
        if (command === (operation === "save" ? "save_settings_bundle" : "refresh_omp_config")) {
          return pending.promise
        }
        return Promise.resolve()
      })
      await act(async () => root.render(<App />))
      await openAndChangeSettings()
      act(() =>
        element(
          operation === "save" ? ".settings-actions .primary" : ".runtime-card button",
        ).click(),
      )
      await act(async () => pending.reject(unavailable))
      expect(container.querySelector('[aria-labelledby="settings-title"]')).toBeNull()
      expect(container.querySelector(".settings-recovery-card")?.textContent).toContain(
        "Audit disk unavailable",
      )
      expect(container.querySelector(".error-toast")).toBeNull()
      expect(container.querySelector(".notice-toast")).toBeNull()
      await act(async () => element(".settings-recovery-actions button:nth-child(2)").click())
      expect(container.querySelector(".settings-recovery-screen")).toBeNull()
      expect(element(".project-item.is-active").textContent).toContain("Fixture")
      expect(element('.session-select[aria-label="Recovered session"]')).toBeTruthy()
      expect(document.documentElement.style.fontSize).toBe("16px")
      expect(container.querySelector(".error-toast")).toBeNull()
    },
  )

  it("reuses a fresh role baseline but waits for current assignments after expiry", async () => {
    let clock = 1_700_000_000_000
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock)
    const refreshed = deferred<OmpConfigSnapshot>()
    vi.mocked(api.loadOmpConfig)
      .mockResolvedValueOnce(config("Cached"))
      .mockReturnValue(refreshed.promise)
    try {
      await act(async () => root.render(<App />))
      await act(async () => element(".runtime-pill").click())
      act(() => element("#settings-tab-models").click())
      expect(element(".role-row .model-picker-trigger").textContent).toContain("Cached")
      expect(container.querySelector(".settings-loading-banner")).toBeNull()
      await act(async () => element(".settings-header button").click())
      clock += api.OMP_CONFIG_STALE_MS + 1
      await act(async () => element(".runtime-pill").click())
      expect(container.querySelector(".settings-loading-banner")).not.toBeNull()
      act(() => element("#settings-tab-models").click())
      expect(container.querySelector(".role-row")).toBeNull()
      await act(async () => refreshed.resolve(config("Current")))
      expect(element(".role-row .model-picker-trigger").textContent).toContain("Current")
      expect(container.querySelector(".settings-loading-banner")).toBeNull()
    } finally {
      now.mockRestore()
    }
  })
  it("keeps post-save models when initial App and Settings requests resolve late after a save without config", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    const panelInitial = deferred<OmpConfigSnapshot>()
    const fresh = deferred<OmpConfigSnapshot>()
    vi.mocked(api.loadOmpConfig)
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(panelInitial.promise)
      .mockReturnValue(fresh.promise)
    vi.mocked(api.saveSettingsBundle).mockResolvedValue({
      bootstrap: { ...bootstrap, settings: { ...bootstrap.settings, appFontSize: 18 } },
      ompConfig: null,
    })
    await mountAndResume()
    await openAndChangeSettings()
    await act(async () => element(".settings-actions .primary").click())
    expect(api.saveSettingsBundle).toHaveBeenCalledWith(
      expect.objectContaining({ ompConfig: null }),
    )
    await act(async () => fresh.resolve(config("Fresh")))
    expect(element<HTMLSelectElement>(".session-model-select").value).toBe("provider/Fresh")
    await act(async () => {
      initial.resolve(config("StaleApp"))
      panelInitial.resolve(config("StalePanel"))
    })
    expect(element<HTMLSelectElement>(".session-model-select").value).toBe("provider/Fresh")
    expect(container.querySelector(".settings-save-error")).toBeNull()
    expect(document.documentElement.style.fontSize).toBe("18px")
  })

  it("accepts a returned save snapshot and ignores an older App failure", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    vi.mocked(api.loadOmpConfig).mockReturnValueOnce(initial.promise)
    vi.mocked(api.saveSettingsBundle).mockResolvedValue({
      bootstrap: { ...bootstrap, settings: { ...bootstrap.settings, appFontSize: 18 } },
      ompConfig: config("Saved"),
    })
    await mountAndResume()
    await openAndChangeSettings()
    await act(async () => element(".settings-actions .primary").click())
    expect(element<HTMLSelectElement>(".session-model-select").value).toBe("provider/Saved")
    await act(async () => initial.reject(new Error("Stale App load failed")))
    expect(element<HTMLSelectElement>(".session-model-select").value).toBe("provider/Saved")
    expect(container.textContent).not.toContain("Stale App load failed")
  })

  it("keeps later config drafts through the App Save acknowledgement and saves only their delta", async () => {
    const actual = await vi.importActual<typeof api>("./api")
    vi.mocked(api.saveSettingsBundle).mockImplementation(actual.saveSettingsBundle)
    const pending = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
    const savedBootstrap = { ...bootstrap, settings: { ...bootstrap.settings, appFontSize: 18 } }
    let saves = 0
    invokeMock.mockImplementation((command) => {
      if (command === "save_settings_bundle") {
        return ++saves === 1
          ? pending.promise
          : Promise.resolve({
              bootstrap: savedBootstrap,
              ompConfig: { ...config("Initial"), autoResume: true },
            })
      }
      return Promise.resolve()
    })
    await act(async () => root.render(<App />))
    await openAndChangeSettings()
    act(() => element("#settings-tab-behavior").click())
    act(() => element<HTMLInputElement>(".settings-options input").click())
    const save = element<HTMLButtonElement>(".settings-actions .primary")
    act(() => save.click())
    expect(save.disabled).toBe(true)
    expect(element<HTMLInputElement>(".settings-options input").matches(":disabled")).toBe(false)
    act(() => element<HTMLInputElement>(".settings-options input").click())
    act(() => element<HTMLInputElement>(".settings-options label:nth-child(2) input").click())
    await act(async () =>
      pending.resolve({
        bootstrap: savedBootstrap,
        ompConfig: { ...config("Initial"), advisorEnabled: true },
      }),
    )
    expect(document.documentElement.style.fontSize).toBe("18px")
    expect(element<HTMLInputElement>(".settings-options input").checked).toBe(false)
    expect(element<HTMLInputElement>(".settings-options label:nth-child(2) input").checked).toBe(
      true,
    )
    expect(save.disabled).toBe(false)
    expect(saves).toBe(1)
    await act(async () => save.click())
    const requests = invokeMock.mock.calls
      .filter(([command]) => command === "save_settings_bundle")
      .map(([, args]) => args.request)
    expect(requests).toHaveLength(2)
    expect(requests[0].ompConfig).toMatchObject({ advisorEnabled: true, autoResume: undefined })
    expect(requests[1].ompConfig).toMatchObject({
      advisorEnabled: false,
      autoResume: true,
      roles: {},
      customProviderUpserts: [],
    })
    expect(save.disabled).toBe(true)
    expect(container.querySelector(".settings-save-error")).toBeNull()
    act(() => element(".settings-header button").click())
    await act(async () => element(".runtime-pill").click())
    act(() => element("#settings-tab-behavior").click())
    expect(element<HTMLInputElement>(".settings-options input").checked).toBe(false)
    expect(element<HTMLInputElement>(".settings-options label:nth-child(2) input").checked).toBe(
      true,
    )
    expect(element<HTMLButtonElement>(".settings-actions .primary").disabled).toBe(true)
  })

  it.each(["disable", "reenable", "restore-proxy", "revert-proxy"] as const)(
    "reconciles %s intent with proxy settings committed after this panel opened",
    async (edit) => {
      const actual = await vi.importActual<typeof api>("./api")
      vi.mocked(api.saveSettingsBundle).mockImplementation(actual.saveSettingsBundle)
      const first = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
      const second = deferred<Awaited<ReturnType<typeof api.saveSettingsBundle>>>()
      const initial: OmpConfigSnapshot = {
        ...config("Initial"),
        models: [
          ...config("Initial").models,
          {
            ...config("Initial").models[0],
            provider: "other-provider",
            selector: "other-provider/Initial",
          },
        ],
        credentials: ["provider", "other-provider"].map((provider) => ({
          provider,
          keyName: "SYNTHETIC_KEY",
          source: "environment",
          status: "ready",
          available: true,
          modelCount: 1,
          custom: false,
          baseUrl: null,
          api: null,
        })),
      }
      vi.mocked(api.loadOmpConfig).mockResolvedValue(initial)
      const proxyConfig = { ...initial, proxyProviders: ["other-provider", "provider"] }
      const proxyBootstrap = {
        ...bootstrap,
        settings: { ...bootstrap.settings, proxyProviders: proxyConfig.proxyProviders },
      }
      const finalConfig = {
        ...initial,
        advisorEnabled: true,
        disabledProviders: edit === "disable" ? ["provider"] : [],
        proxyProviders: ["other-provider"],
      }
      let saves = 0
      invokeMock.mockImplementation((command) => {
        if (command === "save_settings_bundle") {
          return ++saves === 1
            ? first.promise
            : saves === 2
              ? second.promise
              : Promise.resolve({
                  bootstrap: {
                    ...bootstrap,
                    settings: { ...bootstrap.settings, proxyProviders: finalConfig.proxyProviders },
                  },
                  ompConfig: finalConfig,
                })
        }
        return Promise.resolve()
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".runtime-pill").click())
      act(() => element("#settings-tab-providers").click())
      for (const input of container.querySelectorAll<HTMLInputElement>(
        ".provider-proxy-toggle input",
      ))
        act(() => input.click())
      await act(async () => element(".settings-actions .primary").click())
      act(() => element(".settings-actions .secondary").click())
      await act(async () => element(".runtime-pill").click())
      act(() => element("#settings-tab-providers").click())
      await act(async () => first.resolve({ bootstrap: proxyBootstrap, ompConfig: proxyConfig }))
      // A reopened panel keeps its drafts when another panel's Save completes.
      expect(element<HTMLInputElement>(".provider-proxy-toggle input").checked).toBe(false)
      act(() => element("#settings-tab-behavior").click())
      act(() => element<HTMLInputElement>(".settings-options input").click())
      const save = element<HTMLButtonElement>(".settings-actions .primary")
      await act(async () => save.click())
      const requests = () =>
        invokeMock.mock.calls
          .filter(([command]) => command === "save_settings_bundle")
          .map(([, args]) => args.request)
      expect(requests()[0].ompConfig.proxyProviders).toEqual(["other-provider", "provider"])
      expect(requests()[1].ompConfig).toMatchObject({
        advisorEnabled: true,
        proxyProviders: undefined,
      })
      act(() => element("#settings-tab-providers").click())
      const enabled = element<HTMLInputElement>(".provider-enabled-toggle input")
      const proxy = element<HTMLInputElement>(".provider-proxy-toggle input")
      if (edit === "revert-proxy") {
        act(() => proxy.click())
        act(() => proxy.click())
      } else {
        act(() => enabled.click())
        expect(proxy.checked).toBe(false)
        if (edit !== "disable") act(() => enabled.click())
        if (edit === "restore-proxy") act(() => proxy.click())
      }
      await act(async () =>
        second.resolve({
          bootstrap: proxyBootstrap,
          ompConfig: { ...proxyConfig, advisorEnabled: true },
        }),
      )
      const pendingClear = edit === "disable" || edit === "reenable"
      expect(enabled.checked).toBe(edit !== "disable")
      expect(proxy.checked).toBe(!pendingClear)
      expect(proxy.matches(":disabled")).toBe(edit === "disable")
      expect(
        container.querySelectorAll<HTMLInputElement>(".provider-proxy-toggle input")[1].checked,
      ).toBe(true)
      expect(save.disabled).toBe(!pendingClear)
      expect(saves).toBe(2)
      if (pendingClear) {
        await act(async () => save.click())
        expect(requests()[2].ompConfig).toMatchObject({
          advisorEnabled: undefined,
          disabledProviders: edit === "disable" ? ["provider"] : undefined,
          proxyProviders: ["other-provider"],
        })
        expect(proxy.checked).toBe(false)
        expect(save.disabled).toBe(true)
        expect(saves).toBe(3)
      }
    },
  )
  describe("resource sampling invalidations", () => {
    let nextSample: (path: string | null) => Promise<ResourceHealthSnapshot>
    const pending = new Set<() => void>()

    function snapshot(severity: "ok" | "warning" | "critical" = "ok"): ResourceHealthSnapshot {
      return {
        sampledAt: Date.now(),
        severity,
        memory: {
          availableBytes: 8 * 1024 ** 3,
          totalBytes: 16 * 1024 ** 3,
          usedSwapBytes: 0,
          totalSwapBytes: 0,
          availableSeverity: severity,
          swapSeverity: "ok",
          severity,
        },
        volumes: [
          {
            mountPath: "C:/",
            availableBytes: 20 * 1024 ** 3,
            totalBytes: 100 * 1024 ** 3,
            purposes: ["sessions", "workspace"],
            severity: "ok",
          },
        ],
        unavailableVolumes: [],
        processes: [{ source: "desktop", processId: 1, terminalId: null, residentBytes: 1024 }],
      }
    }
    function holdSample() {
      const request = deferred<ResourceHealthSnapshot>()
      const release = () => request.resolve(snapshot())
      pending.add(release)
      return request
    }
    const sampleCalls = () =>
      invokeMock.mock.calls.filter(([command]) => command === "sample_resource_health")
    const summary = () => element(".resource-summary").textContent
    async function advance(ms: number) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    }
    async function visibility(state: DocumentVisibilityState) {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state)
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"))
      })
    }
    async function mountResources() {
      await act(async () => root.render(<App />))
      await advance(30_000)
      await act(async () => element(".resource-health-trigger").click())
      expect(summary()).toBe(t("ru", "resourceOk"))
      invokeMock.mockClear()
    }
    async function selectProject(name: string) {
      await act(async () => element(".resource-panel-header button").click())
      await act(async () => element(`.project-item[aria-label^="${name},"]`).click())
      await act(async () => element(".resource-health-trigger").click())
    }

    beforeEach(async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date("2026-10-28T04:00:00Z"))
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
      vi.mocked(api.bootstrap).mockResolvedValue(workspacePayload("A", "B", "C"))
      const actual = await vi.importActual<typeof api>("./api")
      vi.mocked(api.sampleResourceHealth)
        .mockReset()
        .mockImplementation(actual.sampleResourceHealth)
      nextSample = () => Promise.resolve(snapshot())
      invokeMock.mockImplementation((command: string, args?: { workspacePath?: string | null }) => {
        if (command === "sample_resource_health") return nextSample(args?.workspacePath ?? null)
        throw new Error(`Unexpected resource fixture command: ${command}`)
      })
    })
    afterEach(async () => {
      await act(async () => {
        for (const release of pending) release()
      })
      pending.clear()
      vi.mocked(api.sampleResourceHealth)
        .mockReset()
        .mockRejectedValue(new Error("No resource sample in this fixture"))
      vi.useRealTimers()
    })

    it.each([false, true])(
      "samples bootstrap workspace without waiting for the timer (StrictMode=%s)",
      async (strict) => {
        const initial = holdSample()
        nextSample = () => initial.promise
        await act(async () =>
          root.render(
            strict ? (
              <StrictMode>
                <App />
              </StrictMode>
            ) : (
              <App />
            ),
          ),
        )
        expect(sampleCalls()).toHaveLength(1)
        expect(sampleCalls()[0][1]).toEqual({ workspacePath: null })
        await act(async () => element(".resource-health-trigger").click())
        expect(summary()).toBe(t("ru", "resourceLoading"))
        nextSample = () => Promise.resolve(snapshot("critical"))
        await act(async () => initial.resolve(snapshot("warning")))
        expect(sampleCalls()).toHaveLength(2)
        expect(sampleCalls()[1][1]).toEqual({ workspacePath: "C:/fixture/A" })
        expect(summary()).toBe(t("ru", "resourceCritical"))
      },
    )

    it("shows current terminal context beside a matching resource measurement without starting another terminal", async () => {
      await mountResources()
      await act(async () => element(".resource-panel-header button").click())
      const processId = started.processId
      if (processId === null) throw new Error("The synthetic terminal needs a process ID")
      nextSample = () =>
        Promise.resolve({
          ...snapshot(),
          processes: [
            {
              source: "omp",
              terminalId: started.terminalId,
              processId,
              residentBytes: 1024,
            },
          ],
        })
      await act(async () => element(".new-session-button").click())
      const title = element(".terminal-tab-label").textContent ?? ""
      expect(title).not.toBe("")
      await act(async () => element(".resource-health-trigger").click())
      expect(container.querySelector(".resource-process-tab")).toBeNull()
      await advance(30_000)
      expect(element(".resource-process-tab").textContent).toContain(
        t("ru", "resourceCurrentTab").replace("{title}", title),
      )
      expect(element(".resource-process-tab").textContent).toContain(started.cwd)
      expect(element(".resource-process").textContent).toContain(started.terminalId)
      expect(vi.mocked(api.startTerminal)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(api.switchTerminal)).not.toHaveBeenCalled()
    })

    it("samples the current workspace immediately after an obsolete request settles", async () => {
      await mountResources()
      const old = holdSample()
      const current = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await selectProject("B")
      expect(summary()).toBe(t("ru", "resourceLoading"))
      expect(sampleCalls()).toHaveLength(1)
      nextSample = () => current.promise
      await act(async () => old.resolve(snapshot("warning")))
      expect(sampleCalls()).toHaveLength(2)
      expect(sampleCalls().at(-1)?.[1]).toEqual({ workspacePath: "C:/fixture/B" })
      expect(summary()).toBe(t("ru", "resourceLoading"))
      await act(async () => current.resolve(snapshot("critical")))
      expect(summary()).toBe(t("ru", "resourceCritical"))
    })

    it("coalesces A to B to C into one current-workspace sample after an old rejection", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await selectProject("B")
      await selectProject("C")
      nextSample = () => Promise.resolve(snapshot("critical"))
      await act(async () => old.reject(new Error("Obsolete A failed")))
      expect(sampleCalls()).toHaveLength(2)
      expect(sampleCalls().at(-1)?.[1]).toEqual({ workspacePath: "C:/fixture/C" })
      expect(summary()).toBe(t("ru", "resourceCritical"))
      expect(container.textContent).not.toContain("Obsolete A failed")
    })

    it("does not run queued catch-up while hidden and samples the current workspace on return", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await selectProject("B")
      await visibility("hidden")
      nextSample = () => Promise.resolve(snapshot("critical"))
      await act(async () => old.resolve(snapshot("warning")))
      await advance(90_000)
      expect(sampleCalls()).toHaveLength(1)
      await visibility("visible")
      expect(sampleCalls()).toHaveLength(2)
      expect(sampleCalls().at(-1)?.[1]).toEqual({ workspacePath: "C:/fixture/B" })
      expect(summary()).toBe(t("ru", "resourceCritical"))
    })

    it("coalesces repeated visibility returns without overlapping or interval-induced catch-up", async () => {
      await mountResources()
      const old = holdSample()
      const current = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await visibility("hidden")
      await visibility("visible")
      await visibility("hidden")
      await visibility("visible")
      await advance(90_000)
      expect(sampleCalls()).toHaveLength(1)
      nextSample = () => current.promise
      await act(async () => old.resolve(snapshot("warning")))
      expect(sampleCalls()).toHaveLength(2)
      await advance(90_000)
      expect(sampleCalls()).toHaveLength(2)
      await act(async () => current.resolve(snapshot("critical")))
      expect(sampleCalls()).toHaveLength(2)
      expect(summary()).toBe(t("ru", "resourceCritical"))
    })

    it("skips periodic ticks instead of creating a continuous refresh backlog", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(90_000)
      expect(sampleCalls()).toHaveLength(1)
      nextSample = () => Promise.resolve(snapshot("critical"))
      await act(async () => old.resolve(snapshot()))
      expect(sampleCalls()).toHaveLength(1)
      await advance(29_999)
      expect(sampleCalls()).toHaveLength(1)
      await advance(1)
      expect(sampleCalls()).toHaveLength(2)
    })

    it("does not retry a rejected catch-up until another explicit invalidation or periodic tick", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await selectProject("B")
      nextSample = () => Promise.reject(new Error("Current sample failed"))
      await act(async () => old.resolve(snapshot()))
      expect(sampleCalls()).toHaveLength(2)
      expect(summary()).toBe(t("ru", "resourceUnavailable"))
      expect(container.textContent).toContain("Current sample failed")
      await advance(1)
      expect(sampleCalls()).toHaveLength(2)
      nextSample = () => Promise.resolve(snapshot("critical"))
      await visibility("hidden")
      await visibility("visible")
      expect(sampleCalls()).toHaveLength(3)
      expect(summary()).toBe(t("ru", "resourceCritical"))
    })

    it("discards queued catch-up on unmount without accepting the late result", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await selectProject("B")
      await act(async () => root.render(null))
      nextSample = () => Promise.resolve(snapshot("critical"))
      await act(async () => old.resolve(snapshot("warning")))
      await advance(90_000)
      expect(sampleCalls()).toHaveLength(1)
      expect(container.textContent).toBe("")
    })

    it("uses the latest language effect after a pending sample is superseded", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      const refreshed = workspacePayload("A", "B", "C")
      refreshed.settings = { ...refreshed.settings, language: "en" }
      vi.mocked(api.bootstrap).mockResolvedValue(refreshed)
      await act(async () => element(".resource-panel-header button").click())
      await act(async () => element(`[title="${t("ru", "refresh")}"]`).click())
      await act(async () => element(".resource-health-trigger").click())
      expect(summary()).toBe(t("en", "resourceLoading"))
      nextSample = () => Promise.reject({ code: "resource_health_failed" })
      await act(async () => old.resolve(snapshot("warning")))
      expect(sampleCalls()).toHaveLength(2)
      expect(summary()).toBe(t("en", "resourceUnavailable"))
      expect(container.textContent).toContain("Failed to check system resources")
    })

    it("keeps partial measurements intact when a queued refresh succeeds", async () => {
      await mountResources()
      const old = holdSample()
      nextSample = () => old.promise
      await advance(30_000)
      await selectProject("B")
      const partial = snapshot()
      partial.severity = "warning"
      partial.unavailableVolumes = [
        { path: "C:/fixture/B", purpose: "workspace", error: "Synthetic missing path" },
      ]
      nextSample = () => Promise.resolve(partial)
      await act(async () => old.resolve(snapshot()))
      expect(sampleCalls()).toHaveLength(2)
      expect(summary()).toBe(t("ru", "resourceWarning"))
      expect(element(".resource-health-badge").textContent).toBe("1")
      expect(container.textContent).toContain(t("ru", "resourcePartial"))
      expect(container.querySelectorAll(".resource-panel meter")).toHaveLength(2)
      expect(container.querySelectorAll(".resource-process")).toHaveLength(1)
      expect(container.querySelector(".resource-action")).toBeNull()
      nextSample = () => Promise.resolve(snapshot())
      await advance(30_000)
      expect(summary()).toBe(t("ru", "resourceOk"))
      expect(container.querySelector(".resource-health-badge")).toBeNull()
    })
  })

  it.each(["en", "ru"] as const)(
    "localizes OMP import failure without losing raw diagnostic in %s UI",
    async (language) => {
      const payload = {
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        runtime: { ...bootstrap.runtime, language },
      }
      const path = "C:/fixture/active session.jsonl"
      const raw = `[session_lease_active] Сессия используется активным терминалом: ${path} <img src=x onerror=alert(1)>`
      vi.mocked(api.bootstrap).mockResolvedValue(payload)
      vi.mocked(open).mockResolvedValue(path)
      invokeMock.mockImplementation((command: string) => {
        if (command === "import_sessions")
          return Promise.resolve({
            bootstrap: payload,
            items: [{ sourcePath: path, destinationPath: null, status: "failed", message: raw }],
          } satisfies ImportBatchPayload)
        throw new Error(`Unexpected research command: ${command}`)
      })
      await act(async () => root.render(<App />))
      await act(async () => element(`[title="${t(language, "importSession")}"]`).click())
      await act(async () => element('[aria-labelledby="omp-import-title"] .primary').click())
      expect(container.textContent).toContain(raw)
      expect(container.textContent).toContain(
        language === "ru"
          ? "Невозможно импортировать: сессия используется"
          : "Cannot import: the session is in use",
      )
      expect(container.querySelector('[aria-labelledby="omp-import-title"]')).not.toBeNull()
      expect(container.querySelector(".error-toast img")).toBeNull()
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "import_sessions"),
      ).toHaveLength(1)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("retains long import diagnostics in the bounded toast title", async () => {
    const language = "en" as const
    const payload = {
      ...bootstrap,
      settings: { ...bootstrap.settings, language },
      runtime: { ...bootstrap.runtime, language },
    }
    const path = "C:/fixture/" + "x".repeat(300) + "/active session.jsonl"
    const raw = `[session_lease_active] Сессия используется активным терминалом: ${path} <img src=x onerror=alert(1)>`
    vi.mocked(api.bootstrap).mockResolvedValue(payload)
    vi.mocked(open).mockResolvedValue(path)
    invokeMock.mockImplementation((command: string) => {
      if (command === "import_sessions")
        return Promise.resolve({
          bootstrap: payload,
          items: [{ sourcePath: path, destinationPath: null, status: "failed", message: raw }],
        } satisfies ImportBatchPayload)
      throw new Error(`Unexpected research command: ${command}`)
    })
    await act(async () => root.render(<App />))
    await act(async () => element(`[title="${t(language, "importSession")}"]`).click())
    await act(async () => element('[aria-labelledby="omp-import-title"] .primary').click())
    expect(element(".error-toast .toast-message").title).toBe(
      `Cannot import: the session is in use\n${raw}`,
    )
    expect(element(".error-toast .toast-message").textContent!.length).toBeLessThanOrEqual(221)
    expect(container.textContent).toContain("Cannot import: the session is in use")
    expect(container.querySelector('[aria-labelledby="omp-import-title"]')).not.toBeNull()
    expect(container.querySelector(".error-toast img")).toBeNull()
    expect(invokeMock.mock.calls.filter(([command]) => command === "import_sessions")).toHaveLength(
      1,
    )
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it("localizes Codex partial failure and retains context and retry target in English UI", async () => {
    const payload = {
      ...bootstrap,
      settings: { ...bootstrap.settings, language: "en" as const },
      runtime: { ...bootstrap.runtime, language: "en" as const },
    }
    const source = "C:/fixture/codex/source.jsonl"
    const destination = "C:/fixture/sessions/blocked target.jsonl"
    const raw = `[session_lease_active] Сессия используется активным терминалом: ${destination}`
    vi.mocked(api.bootstrap).mockResolvedValue(payload)
    invokeMock.mockImplementation((command: string) => {
      if (command === "list_codex_sessions")
        return Promise.resolve([
          {
            id: "research",
            title: "Research source",
            cwd: "C:/fixture/project",
            filePath: source,
            createdAt: "2026-09-27T00:00:00.000Z",
            updatedAt: 1,
            model: null,
            preview: "Synthetic",
          },
        ])
      if (command === "import_sessions")
        return Promise.resolve({
          bootstrap: payload,
          items: [{ sourcePath: source, destinationPath: null, status: "failed", message: raw }],
        } satisfies ImportBatchPayload)
      throw new Error(`Unexpected research command: ${command}`)
    })
    await act(async () => root.render(<App />))
    await act(async () => element('[title="Import from Codex"]').click())
    await act(async () =>
      element<HTMLInputElement>(".codex-import-panel .codex-item input").click(),
    )
    await act(async () => element(".codex-import-panel .primary").click())
    expect(container.textContent).toContain(raw)
    expect(container.textContent).toContain("Cannot import: the session is in use")
    expect(element<HTMLInputElement>(".codex-import-panel .codex-item input").checked).toBe(true)
    expect(container.querySelector(".codex-import-panel")).not.toBeNull()
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(api.errorMessage(raw, "en")).toBe(
      "This session is already open in another OMP Desktop process",
    )
    expect(api.errorMessage(raw, "en")).not.toContain(destination)
  })
  it.each(["ru", "en"] as const)(
    "preserves known OMP results when refresh fails (%s)",
    async (language) => {
      const payload = { ...bootstrap, settings: { ...bootstrap.settings, language } }
      vi.mocked(api.bootstrap).mockResolvedValue(payload)
      const path = "C:/fixture/refresh-import.jsonl"
      vi.mocked(open).mockResolvedValue(path)
      invokeMock.mockImplementation((command: string) => {
        if (command === "import_sessions")
          return Promise.resolve({
            bootstrap: null,
            items: [
              {
                sourcePath: path,
                destinationPath: "C:/fixture/destination.jsonl",
                status: "imported",
                message: null,
              },
            ],
            refreshError: {
              code: "session_import_refresh_failed",
              message: "Backend fallback",
              details: "Synthetic scan failure",
            },
          } satisfies ImportBatchPayload)
        throw new Error(command)
      })
      await act(async () => root.render(<App />))
      const sessionsBefore = [...container.querySelectorAll(".session-item")].map(
        (x) => x.textContent,
      )
      await act(async () => element(`[title="${t(language, "importSession")}"]`).click())
      await act(async () => element('[aria-labelledby="omp-import-title"] .primary').click())
      expect(container.querySelector('[aria-labelledby="omp-import-title"]')).toBeNull()
      expect([...container.querySelectorAll(".session-item")].map((x) => x.textContent)).toEqual(
        sessionsBefore,
      )
      expect(container.textContent).toContain(
        language === "en"
          ? "the session list could not refresh"
          : "не удалось обновить список сессий",
      )
      expect(container.textContent).toContain("Synthetic scan failure")
      expect(api.bootstrap).toHaveBeenCalledTimes(1)
      expect(
        invokeMock.mock.calls.filter(([command]) => command === "import_sessions"),
      ).toHaveLength(1)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("keeps only failed Codex sources selected when refresh fails", async () => {
    const fixture = await openImportFeedbackFixture(2)
    fixture.setOutcome(async (batch) => ({
      bootstrap: null,
      items: batch.map((request, index) => ({
        sourcePath: request.path,
        destinationPath: index === 0 ? "C:/fixture/copied.jsonl" : null,
        status: index === 0 ? "copied" : "failed",
        message: index === 0 ? null : "Synthetic item failure",
      })),
      refreshError: { code: "session_import_refresh_failed", message: "fallback", details: null },
    }))
    await act(async () => element(".codex-import-panel .primary").click())
    const selected = [...container.querySelectorAll<HTMLInputElement>(".codex-item input")].map(
      (x) => x.checked,
    )
    expect(selected).toEqual([false, true])
    expect(element(".codex-import-error").textContent).toContain("Synthetic item failure")
    expect(container.textContent).toContain("не удалось обновить список сессий")
    expect(fixture.batches).toHaveLength(1)
    expect(api.bootstrap).toHaveBeenCalledTimes(1)
    await act(async () => element(".codex-import-panel .primary").click())
    expect(fixture.batches[1].map((x) => x.path)).toEqual([fixture.sources[1]])
    expect(api.startTerminal).not.toHaveBeenCalled()
  })

  it.each(["en", "ru", "zh"] as const)(
    "renders a complete 1024-unit deletion identity before explicit consent (%s)",
    async (language) => {
      const filePath =
        "/fixture/" + "p".repeat(1024 - "/fixture/".length - ".jsonl".length) + ".jsonl"
      const session = { ...bootstrap.sessions[0], filePath, title: "Long synthetic target" }
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        sessions: [session],
      })
      vi.mocked(confirm).mockResolvedValue(false)
      await act(async () => root.render(<App />))
      const opener = element<HTMLButtonElement>(".session-delete")
      await act(async () => {
        opener.focus()
        opener.click()
      })
      const dialog = deletionDialog()
      const path = dialog.querySelector(".session-deletion-path")
      expect(path?.textContent).toBe(filePath)
      expect(path?.getAttribute("dir")).toBe("ltr")
      expect(dialog.getAttribute("role")).toBe("alertdialog")
      expect(dialog.getAttribute("aria-modal")).toBe("true")
      expect(dialog.querySelector("h2")?.textContent).toBe(t(language, "deleteSession"))
      expect(container.querySelector(".app-shell")?.hasAttribute("inert")).toBe(true)
      expect(document.activeElement).toBe(dialog)
      expect(api.deleteSession).not.toHaveBeenCalled()
      expect(confirm).not.toHaveBeenCalled()
      // The first Tab is the scrollable exact identity, not the Delete button.
      await act(async () =>
        dialog.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
        ),
      )
      expect(document.activeElement).toBe(dialog.querySelector(".session-deletion-scroll"))
      await act(async () =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      )
      expect(document.querySelector(".session-deletion-dialog")).toBeNull()
      expect(container.querySelector(".app-shell")?.hasAttribute("inert")).toBe(false)
      expect(document.activeElement).toBe(opener)
      expect(api.deleteSession).not.toHaveBeenCalled()
    },
  )

  function expectedDeletionMessage(
    session: SessionSummary,
    language: Parameters<typeof t>[0],
    warning: string,
    target?: string,
  ) {
    return [
      target ?? t(language, "sessionDetailsFile") + ": " + session.filePath,
      "",
      warning,
      "",
      t(language, "sessionDetailsWorkspace") + ": " + session.cwd,
      t(language, "sessionDetailsCreated") + ": " + session.createdAt,
    ].join("\n")
  }

  it.each(["en", "ru", "zh"] as const)(
    "preserves literal names in removal and deletion confirmations (%s)",
    async (language) => {
      const labels = [
        "Ordinary name",
        "Price $$5",
        "A $& B",
        "A $\` B",
        "A $' B",
        "Проект 👩🏽‍💻 {name} {title} $1",
      ]
      vi.mocked(confirm).mockResolvedValue(false)
      for (const label of labels) {
        vi.mocked(api.bootstrap).mockResolvedValue({
          ...bootstrap,
          settings: { ...bootstrap.settings, language },
          workspaces: [{ ...bootstrap.workspaces[0], name: label }],
          sessions: [{ ...bootstrap.sessions[0], title: label }],
        })
        await act(async () => root.render(<App />))
        await act(async () => element(".project-item-row.is-active .project-remove").click())
        const projectTemplate = t(language, "removeProjectConfirm").split("{name}")
        expect(confirm).toHaveBeenLastCalledWith(projectTemplate.join(label), {
          title: t(language, "removeProject"),
          kind: "warning",
        })
        await act(async () => element(".session-delete").click())
        const sessionTemplate = t(language, "deleteSessionConfirm").split("{title}")
        const displayed = label.includes("\u200d")
          ? '"' +
            label.replace("\u200d", "\\u{200d}") +
            '" (' +
            t(language, "deleteSessionEscaped") +
            ")"
          : label
        expect(deletionMessage()).toBe(
          expectedDeletionMessage(bootstrap.sessions[0], language, sessionTemplate.join(displayed)),
        )
        await answerDeletion(false)
        await act(async () => root.render(null))
      }
      expect(confirm).toHaveBeenCalledTimes(labels.length)
      expect(api.removeWorkspace).not.toHaveBeenCalled()
      expect(api.deleteSession).not.toHaveBeenCalled()
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["en", "ru", "zh"] as const)(
    "keeps confirmed removal and deletion bound to their original paths (%s)",
    async (language) => {
      const name = "Synthetic $& $$ $\` $' {name} {title}"
      const target = {
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        workspaces: [{ ...bootstrap.workspaces[0], name }],
        sessions: [{ ...bootstrap.sessions[0], title: name }],
      }
      vi.mocked(api.bootstrap).mockResolvedValue(target)
      vi.mocked(api.removeWorkspace).mockResolvedValue({
        ...target,
        workspaces: [],
        sessions: [],
      })
      vi.mocked(api.deleteSession).mockResolvedValue({ ...target, sessions: [] })
      await act(async () => root.render(<App />))
      await act(async () => element(".project-item-row.is-active .project-remove").click())
      expect(confirm).toHaveBeenLastCalledWith(
        t(language, "removeProjectConfirm").split("{name}").join(name),
        { title: t(language, "removeProject"), kind: "warning" },
      )
      expect(api.removeWorkspace).toHaveBeenCalledExactlyOnceWith(target.workspaces[0].path)
      await act(async () => root.render(null))
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      expect(deletionMessage()).toBe(
        expectedDeletionMessage(
          target.sessions[0],
          language,
          t(language, "deleteSessionConfirm").split("{title}").join(name),
        ),
      )
      const accept = deletionDialog().querySelector<HTMLButtonElement>(".session-deletion-accept")!
      await act(async () => {
        accept.click()
        accept.click()
      })
      expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(target.sessions[0].filePath, false)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["en", "ru", "zh"] as const)(
    "offers distinguishable permanent deletion confirmations for identical history labels (%s)",
    async (language) => {
      const fixture = workspacePayload("Alpha", "Beta")
      fixture.settings = { ...fixture.settings, language }
      fixture.runtime = { ...fixture.runtime, language }
      fixture.workspaces = fixture.workspaces.map((workspace) => ({ ...workspace, name: "Twin" }))
      fixture.sessions = fixture.sessions.map((session, index) => ({
        ...session,
        id: "shared-imported-id",
        title: "Repeated $& {title} session",
        createdAt: "2026-12-0" + (index + 1) + "T08:00:00Z",
        filePath: "C:/fixture/sessions/" + (index ? "копия-B" : "原件-A") + "-{$'}-$&.jsonl",
      }))
      vi.mocked(api.bootstrap).mockResolvedValue(fixture)
      await act(async () => root.render(<App />))
      const messages: string[] = []
      for (const workspace of fixture.workspaces) {
        const project = [...container.querySelectorAll<HTMLButtonElement>(".project-item")].find(
          (item) => item.title.split("\n").includes(workspace.path),
        )!
        await act(async () => project.click())
        await act(async () => element(".session-delete").click())
        messages.push(deletionMessage())
        await answerDeletion(false)
      }
      expect(messages).toHaveLength(2)
      expect(messages[0]).not.toBe(messages[1])
      for (const [index, session] of fixture.sessions.entries()) {
        expect(messages[index]).toContain(
          t(language, "sessionDetailsWorkspace") + ": " + session.cwd,
        )
        expect(messages[index]).toContain(
          t(language, "sessionDetailsFile") + ": " + session.filePath,
        )
        expect(messages[index]).toContain(
          t(language, "sessionDetailsCreated") + ": " + session.createdAt,
        )
        expect(messages[index]).not.toContain(fixture.sessions[1 - index].filePath)
      }
      expect(api.deleteSession).not.toHaveBeenCalled()
      vi.mocked(api.deleteSession).mockResolvedValue({
        ...fixture,
        sessions: [fixture.sessions[0]],
      })
      await act(async () => element(".session-delete").click())
      await answerDeletion(true)
      expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(fixture.sessions[1].filePath, false)
      expect(api.startTerminal).not.toHaveBeenCalled()
      expect(api.removeWorkspace).not.toHaveBeenCalled()
    },
  )

  function receiveDeletionRefresh() {
    const receive = vi
      .mocked(listen)
      .mock.calls.find(
        ([event]) => event === "single-instance",
      )![1] as EventCallback<SingleInstanceEvent>
    receive({ event: "single-instance", id: 1123, payload: { workspace: null, error: null } })
  }

  it.each([false, true] as const)(
    "retains an already-updated newer single-instance workspace after late acknowledged deletion (force=%s)",
    async (force) => {
      const initial = workspacePayload("Alpha")
      const updated = workspacePayload("Alpha", "Beta")
      updated.sessions = updated.sessions.filter((row) => row.projectKey === "beta")
      let fresh = initial
      vi.mocked(api.bootstrap).mockImplementation(async () => fresh)
      vi.mocked(api.addWorkspace).mockImplementation(async () => fresh)
      const oldReceipt = deferred<BootstrapPayload>()
      if (force)
        vi.mocked(api.deleteSession).mockRejectedValueOnce(
          staleDeletionLease(initial.sessions[0].filePath),
        )
      vi.mocked(api.deleteSession).mockReturnValueOnce(oldReceipt.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      await answerDeletion(true)
      if (force) await answerDeletion(true, true)
      fresh = updated
      await act(async () => requestWorkspace("Beta"))
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      await act(async () => element(".session-select").click())
      const reads = vi.mocked(api.bootstrap).mock.calls.length
      await act(async () => oldReceipt.resolve({ ...initial, sessions: [] }))
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      expect(element(".session-item.is-selected").textContent).toContain("Beta session")
      expect(api.bootstrap).toHaveBeenCalledTimes(reads)
      expect(vi.mocked(api.deleteSession).mock.calls).toEqual(
        force
          ? [
              [initial.sessions[0].filePath, false],
              [initial.sessions[0].filePath, true],
            ]
          : [[initial.sessions[0].filePath, false]],
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each([false, true] as const)(
    "reconciles once without applying a stale successful deletion snapshot (force=%s)",
    async (force) => {
      const initial = workspacePayload("Alpha")
      const updated = workspacePayload("Alpha", "Beta")
      const reconciled = {
        ...updated,
        sessions: updated.sessions.filter((row) => row.projectKey === "beta"),
      }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      vi.mocked(api.addWorkspace).mockResolvedValue(updated)
      const oldReceipt = deferred<BootstrapPayload>()
      const freshReceipt = deferred<BootstrapPayload>()
      if (force)
        vi.mocked(api.deleteSession).mockRejectedValueOnce(
          staleDeletionLease(initial.sessions[0].filePath),
        )
      vi.mocked(api.deleteSession).mockReturnValueOnce(oldReceipt.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      await answerDeletion(true)
      if (force) await answerDeletion(true, true)
      await act(async () => requestWorkspace("Beta"))
      await act(async () => element(".session-select").click())
      vi.mocked(api.bootstrap).mockReturnValueOnce(freshReceipt.promise)
      const reads = vi.mocked(api.bootstrap).mock.calls.length
      await act(async () => oldReceipt.resolve({ ...initial, sessions: [] }))
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      expect(element(".session-item.is-selected").textContent).toContain("Beta session")
      expect(api.bootstrap).toHaveBeenCalledTimes(reads + 1)
      await act(async () => freshReceipt.resolve(reconciled))
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      expect(element(".session-item.is-selected").textContent).toContain("Beta session")
      expect(api.bootstrap).toHaveBeenCalledTimes(reads + 1)
      expect(vi.mocked(api.deleteSession).mock.calls).toEqual(
        force
          ? [
              [initial.sessions[0].filePath, false],
              [initial.sessions[0].filePath, true],
            ]
          : [[initial.sessions[0].filePath, false]],
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each([false, true] as const)(
    "lets an in-flight bootstrap settle before one necessary deletion reconciliation (stale scan=%s)",
    async (staleScan) => {
      const initial = workspacePayload("Alpha", "Beta")
      const scanned = workspacePayload("Alpha", "Beta", "Gamma")
      const reconciled = {
        ...scanned,
        sessions: scanned.sessions.filter((row) => row.projectKey !== "alpha"),
      }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      const oldReceipt = deferred<BootstrapPayload>()
      const pendingScan = deferred<BootstrapPayload>()
      const reread = deferred<BootstrapPayload>()
      vi.mocked(api.deleteSession).mockReturnValueOnce(oldReceipt.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      await answerDeletion(true)
      await act(async () => element('.project-item[aria-label^="Beta,"]').click())
      await act(async () => element(".session-select").click())
      vi.mocked(api.bootstrap)
        .mockReturnValueOnce(pendingScan.promise)
        .mockReturnValueOnce(reread.promise)
      await act(async () => receiveDeletionRefresh())
      const reads = vi.mocked(api.bootstrap).mock.calls.length
      await act(async () =>
        oldReceipt.resolve({
          ...initial,
          sessions: initial.sessions.filter((row) => row.projectKey === "beta"),
        }),
      )
      expect(api.bootstrap).toHaveBeenCalledTimes(reads)
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      expect(element(".session-item.is-selected").textContent).toContain("Beta session")
      expect(element<HTMLButtonElement>(".session-delete").disabled).toBe(false)
      await act(async () => pendingScan.resolve(staleScan ? scanned : reconciled))
      expect(container.querySelector('.project-item[aria-label^="Gamma,"]')).not.toBeNull()
      expect(api.bootstrap).toHaveBeenCalledTimes(reads + Number(staleScan))
      if (staleScan) await act(async () => reread.resolve(reconciled))
      expect(api.bootstrap).toHaveBeenCalledTimes(reads + Number(staleScan))
      expect(element(".project-item.is-active").textContent).toContain("Beta")
      expect(element(".session-item.is-selected").textContent).toContain("Beta session")
      expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(initial.sessions[0].filePath, false)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("uses the revision of the actual forced deletion attempt, not the failed initial attempt", async () => {
    const fixture = workspacePayload("Alpha")
    const updated = workspacePayload("Alpha", "Beta")
    vi.mocked(api.bootstrap).mockResolvedValue(fixture)
    vi.mocked(api.deleteSession).mockRejectedValueOnce(
      staleDeletionLease(fixture.sessions[0].filePath),
    )
    const receipt = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValueOnce(receipt.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".session-delete").click())
    await answerDeletion(true)
    vi.mocked(api.bootstrap).mockResolvedValueOnce(updated)
    await act(async () => receiveDeletionRefresh())
    expect(container.querySelector('.project-item[aria-label^="Beta,"]')).not.toBeNull()
    await answerDeletion(true, true)
    const reads = vi.mocked(api.bootstrap).mock.calls.length
    await act(async () =>
      receipt.resolve({
        ...updated,
        sessions: updated.sessions.filter((row) => row.projectKey === "beta"),
      }),
    )
    expect(api.bootstrap).toHaveBeenCalledTimes(reads)
    expect(container.querySelector(".session-item")).toBeNull()
    expect(container.querySelector('.project-item[aria-label^="Beta,"]')).not.toBeNull()
    expect(vi.mocked(api.deleteSession).mock.calls).toEqual([
      [fixture.sessions[0].filePath, false],
      [fixture.sessions[0].filePath, true],
    ])
  })

  it("keeps an active settings recovery screen after a late successful deletion receipt", async () => {
    const fixture = workspacePayload("Alpha")
    vi.mocked(api.bootstrap).mockResolvedValue(fixture)
    const receipt = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValueOnce(receipt.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".session-delete").click())
    await answerDeletion(true)
    vi.mocked(api.bootstrap).mockRejectedValueOnce({
      code: "settings_unavailable",
      message: "Settings unavailable",
      details: "Synthetic active recovery",
      settingsPath: "C:/fixture/settings.json",
      backupPath: null,
      failureStage: "read",
    })
    await act(async () => receiveDeletionRefresh())
    expect(container.querySelector(".settings-recovery-card")?.textContent).toContain(
      "Synthetic active recovery",
    )
    const reads = vi.mocked(api.bootstrap).mock.calls.length
    await act(async () => receipt.resolve({ ...fixture, sessions: [] }))
    expect(container.querySelector(".settings-recovery-card")?.textContent).toContain(
      "Synthetic active recovery",
    )
    expect(api.bootstrap).toHaveBeenCalledTimes(reads)
    expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(fixture.sessions[0].filePath, false)
  })

  it("a newer deletion prompt supersedes the older in-flight deletion readback", async () => {
    const initial = workspacePayload("Alpha")
    const updated = workspacePayload("Alpha", "Beta")
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.addWorkspace).mockResolvedValue(updated)
    const receipt = deferred<BootstrapPayload>()
    const readback = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValueOnce(receipt.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".session-delete").click())
    await answerDeletion(true)
    await act(async () => requestWorkspace("Beta"))
    vi.mocked(api.bootstrap).mockReturnValueOnce(readback.promise)
    const reads = vi.mocked(api.bootstrap).mock.calls.length
    await act(async () => receipt.resolve({ ...initial, sessions: [] }))
    expect(api.bootstrap).toHaveBeenCalledTimes(reads + 1)
    await act(async () => element(".session-delete").click())
    expect(deletionDialog().querySelector(".session-deletion-path")?.textContent).toBe(
      updated.sessions[1].filePath,
    )
    await act(async () => readback.resolve(workspacePayload("Gamma")))
    expect(element(".project-item.is-active").textContent).toContain("Beta")
    expect(deletionDialog().querySelector(".session-deletion-path")?.textContent).toBe(
      updated.sessions[1].filePath,
    )
    await answerDeletion(false)
    expect(api.bootstrap).toHaveBeenCalledTimes(reads + 1)
    expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(initial.sessions[0].filePath, false)
  })

  it("a late receipt preserves a newer selected replacement at the same literal path", async () => {
    const initial = workspacePayload("Alpha")
    const row = initial.sessions[0]
    const replacement = {
      ...row,
      id: "replacement-id",
      createdAt: "2026-12-27T09:00:00Z",
      title: "Replacement",
    }
    const updated = { ...initial, sessions: [replacement] }
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    const receipt = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValueOnce(receipt.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".session-delete").click())
    await answerDeletion(true)
    vi.mocked(api.bootstrap).mockResolvedValueOnce(updated)
    await act(async () => receiveDeletionRefresh())
    await act(async () => element(".session-select").click())
    expect(element(".session-item.is-selected").textContent).toContain("Replacement")
    const reads = vi.mocked(api.bootstrap).mock.calls.length
    await act(async () => receipt.resolve({ ...initial, sessions: [] }))
    expect(element(".session-item.is-selected").textContent).toContain("Replacement")
    expect(api.bootstrap).toHaveBeenCalledTimes(reads)
    expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(row.filePath, false)
  })

  it.each(["current", "stale-needs-read", "stale-already-updated"] as const)(
    "acknowledged deletion of a completed tab has only its necessary catalog read (%s)",
    async (mode) => {
      const initial = workspacePayload("Alpha")
      const updated = workspacePayload("Alpha", "Beta")
      const reconciled = {
        ...updated,
        sessions: updated.sessions.filter((row) => row.projectKey === "beta"),
      }
      vi.mocked(api.bootstrap).mockResolvedValue(initial)
      vi.mocked(api.addWorkspace).mockResolvedValue(
        mode === "stale-already-updated" ? reconciled : updated,
      )
      vi.mocked(api.startTerminal).mockResolvedValue({
        ...started,
        cwd: initial.workspaces[0].path,
      })
      const oldReceipt = deferred<BootstrapPayload>()
      const readback = deferred<BootstrapPayload>()
      const close = deferred<undefined>()
      const originalInvoke = invokeMock.getMockImplementation()
      invokeMock.mockImplementation((command, args) =>
        command === "close_terminal" ? close.promise : originalInvoke?.(command, args),
      )
      vi.mocked(api.deleteSession).mockReturnValueOnce(oldReceipt.promise)
      await act(async () => root.render(<App />))
      await act(async () => element(".session-select").click())
      await act(async () => element(".workspace-resume").click())
      await act(async () =>
        terminalExits.get(started.terminalId)!({
          terminalId: started.terminalId,
          exitCode: 0,
          success: true,
          error: null,
        }),
      )
      expect(element<HTMLButtonElement>(".session-delete").disabled).toBe(false)
      await act(async () => element(".session-delete").click())
      await answerDeletion(true)
      if (mode !== "current") await act(async () => requestWorkspace("Beta"))
      if (mode === "stale-needs-read")
        vi.mocked(api.bootstrap).mockReturnValueOnce(readback.promise)
      const reads = vi.mocked(api.bootstrap).mock.calls.length
      await act(async () => oldReceipt.resolve({ ...initial, sessions: [] }))
      expect(invokeMock).toHaveBeenCalledWith(
        "close_terminal",
        { terminalId: started.terminalId },
        undefined,
      )
      expect(container.querySelector(".tab-close")).toBeNull()
      const expectedReads = reads + Number(mode === "stale-needs-read")
      expect(api.bootstrap).toHaveBeenCalledTimes(expectedReads)
      await act(async () => close.resolve(undefined))
      expect(api.bootstrap).toHaveBeenCalledTimes(expectedReads)
      if (mode === "stale-needs-read") await act(async () => readback.resolve(reconciled))
      if (mode !== "current") {
        expect(element(".project-item.is-active").textContent).toContain("Beta")
        expect(element(".session-item").textContent).toContain("Beta session")
      } else {
        expect(container.querySelector(".session-item")).toBeNull()
      }
      expect(api.bootstrap).toHaveBeenCalledTimes(expectedReads)
      expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(initial.sessions[0].filePath, false)
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "close_terminal")).toHaveLength(1)
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "close_saved_terminal")).toHaveLength(
        0,
      )
    },
  )

  it("ordinary completed tab still refreshes the catalog once after native close", async () => {
    const initial = workspacePayload("Alpha")
    vi.mocked(api.bootstrap).mockResolvedValue(initial)
    vi.mocked(api.startTerminal).mockResolvedValue({ ...started, cwd: initial.workspaces[0].path })
    const close = deferred<undefined>()
    const originalInvoke = invokeMock.getMockImplementation()
    invokeMock.mockImplementation((command, args) =>
      command === "close_terminal" ? close.promise : originalInvoke?.(command, args),
    )
    await act(async () => root.render(<App />))
    await act(async () => element(".workspace-new").click())
    await act(async () =>
      terminalExits.get(started.terminalId)!({
        terminalId: started.terminalId,
        exitCode: 0,
        success: true,
        error: null,
      }),
    )
    const reads = vi.mocked(api.bootstrap).mock.calls.length
    await act(async () => element(".tab-close").click())
    expect(invokeMock).toHaveBeenCalledWith(
      "close_terminal",
      { terminalId: started.terminalId },
      undefined,
    )
    expect(api.bootstrap).toHaveBeenCalledTimes(reads)
    await act(async () => close.resolve(undefined))
    expect(api.bootstrap).toHaveBeenCalledTimes(reads + 1)
    expect(api.deleteSession).not.toHaveBeenCalled()
  })

  function staleDeletionLease(filePath: string) {
    return {
      code: "session_lease_stale",
      message: "Synthetic stale lease",
      details: JSON.stringify({
        metadataState: "valid",
        ownerPid: 230,
        ownerStartedAt: null,
        acquiredAt: null,
        sessionPath: filePath,
      }),
    }
  }

  it.each([
    ["en", false],
    ["ru", false],
    ["zh", false],
    ["en", true],
    ["ru", true],
    ["zh", true],
  ] as const)(
    "repeats the exact recorded deletion target in the stale lease confirmation (%s, retry=%s)",
    async (language, retry) => {
      const session = {
        ...bootstrap.sessions[0],
        title: "Repeated title",
        filePath: "C:/fixture/sessions/target-$&-{owner}\u200b.jsonl",
      }
      const fixture = {
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        sessions: [session],
      }
      vi.mocked(api.bootstrap).mockResolvedValue(fixture)
      vi.mocked(api.deleteSession).mockRejectedValueOnce(staleDeletionLease(session.filePath))
      vi.mocked(api.deleteSession).mockResolvedValueOnce({ ...fixture, sessions: [] })
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      const firstPath = deletionDialog().querySelector(".session-deletion-path")?.textContent
      const oldAccept = deletionDialog().querySelector<HTMLButtonElement>(
        ".session-deletion-accept",
      )!
      await answerDeletion(true)
      const second = deletionDialog()
      expect(second.querySelector(".session-deletion-path")?.textContent).toBe(firstPath)
      expect(second.querySelector("h2")?.textContent).toBe(t(language, "reclaimSessionLeaseTitle"))
      expect(deletionMessage()).toBe(
        expectedDeletionMessage(
          session,
          language,
          t(language, "reclaimSessionLeaseDeleteConfirm").replace(
            "{owner}",
            t(language, "sessionLeaseOwnerPid").replace("{pid}", "230"),
          ),
          t(language, "sessionDetailsFile") +
            " (" +
            t(language, "deleteSessionEscaped") +
            '): "C:/fixture/sessions/target-$&-{owner}\\u{200b}.jsonl"',
        ),
      )
      const retryButton = second.querySelector<HTMLButtonElement>(".session-deletion-accept")!
      expect(retryButton.disabled).toBe(true)
      await act(async () => {
        oldAccept.click()
        retryButton.click()
      })
      expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(session.filePath, false)
      await answerDeletion(retry, true)
      expect(vi.mocked(api.deleteSession).mock.calls).toEqual(
        retry
          ? [
              [session.filePath, false],
              [session.filePath, true],
            ]
          : [[session.filePath, false]],
      )
      expect(confirm).not.toHaveBeenCalled()
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("keeps literal Windows paths and represents recorded control characters without forging dialog lines", async () => {
    const session = {
      ...bootstrap.sessions[0],
      filePath: "C:\\fixture\\sessions\\target-$&.jsonl",
      title: "Test\nHistory file: imitation\u0000\u202e",
      createdAt: "",
    }
    const fixture = {
      ...bootstrap,
      settings: { ...bootstrap.settings, language: "en" as const },
      sessions: [session],
    }
    vi.mocked(api.bootstrap).mockResolvedValue(fixture)
    await act(async () => root.render(<App />))
    await act(async () => element(".session-delete").click())
    expect(deletionMessage().split("\n")).toEqual([
      "History file: " + session.filePath,
      "",
      'Delete session “"Test\\u{000a}History file: imitation\\u{0000}\\u{202e}" (escaped)”? Its JSONL file and related artifacts will be permanently removed.',
      "",
      "Recorded project folder: " + session.cwd,
      "Recorded creation timestamp: Not recorded",
    ])
    await answerDeletion(false)
    expect(api.deleteSession).not.toHaveBeenCalled()
  })

  it.each(["en", "ru", "zh"] as const)(
    "distinguishes an ignorable character in the requested file path (%s)",
    async (language) => {
      const fixture = workspacePayload("Alpha", "Beta")
      fixture.settings = { ...fixture.settings, language }
      fixture.runtime = { ...fixture.runtime, language }
      fixture.sessions = fixture.sessions.map((session, index) => ({
        ...session,
        id: "shared-id",
        title: "Same",
        filePath: index ? "/fixture/copy\u200b.jsonl" : "/fixture/copy.jsonl",
      }))
      vi.mocked(api.bootstrap).mockResolvedValue(fixture)
      await act(async () => root.render(<App />))
      const messages: string[] = []
      for (const workspace of fixture.workspaces) {
        const project = [...container.querySelectorAll<HTMLButtonElement>(".project-item")].find(
          (item) => item.title.split("\n").includes(workspace.path),
        )!
        await act(async () => project.click())
        await act(async () => element(".session-delete").click())
        messages.push(deletionMessage().split("\n")[0])
        await answerDeletion(false)
      }
      expect(messages).toEqual([
        t(language, "sessionDetailsFile") + ": /fixture/copy.jsonl",
        t(language, "sessionDetailsFile") +
          " (" +
          t(language, "deleteSessionEscaped") +
          '): "/fixture/copy\\u{200b}.jsonl"',
      ])
      expect(api.deleteSession).not.toHaveBeenCalled()
      vi.mocked(api.deleteSession).mockResolvedValue({
        ...fixture,
        sessions: [fixture.sessions[0]],
      })
      await act(async () => element(".session-delete").click())
      await answerDeletion(true)
      expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(fixture.sessions[1].filePath, false)
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["en", "ru", "zh"] as const)(
    "keeps first-line path intact with excessive recorded title/date and refuses an unshowable path (%s)",
    async (language) => {
      const path = "/fixture/" + "p".repeat(900) + ".jsonl"
      const session = {
        ...bootstrap.sessions[0],
        filePath: path,
        title: "文e\u0301".repeat(2000),
        createdAt: "дата".repeat(4000),
      }
      const fixture = {
        ...bootstrap,
        settings: { ...bootstrap.settings, language },
        sessions: [session],
      }
      vi.mocked(api.bootstrap).mockResolvedValue(fixture)
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      const message = deletionMessage()
      expect(message.split("\n")[0]).toBe(t(language, "sessionDetailsFile") + ": " + path)
      expect(message.match(/…/g)).toHaveLength(2)
      expect(message.length).toBeLessThan(1600)
      expect(api.deleteSession).not.toHaveBeenCalled()
      await answerDeletion(false)
      await act(async () => root.render(null))
      vi.mocked(api.bootstrap).mockResolvedValue({
        ...fixture,
        sessions: [{ ...session, filePath: "/fixture/" + "\u200b".repeat(300) + ".jsonl" }],
      })
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      expect(document.querySelector(".session-deletion-dialog")).toBeNull()
      expect(confirm).not.toHaveBeenCalled()
      expect(container.textContent).toContain(t(language, "deleteSessionPathTooLong"))
      expect(api.deleteSession).not.toHaveBeenCalled()
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each(["initial", "before-reclaim", "during-reclaim"] as const)(
    "refuses stale deletion consent after workspace selection changes (%s)",
    async (stage) => {
      const fixture = workspacePayload("Alpha", "Beta")
      vi.mocked(api.bootstrap).mockResolvedValue(fixture)
      const deletion = deferred<BootstrapPayload>()
      vi.mocked(api.deleteSession).mockReturnValueOnce(deletion.promise)
      await act(async () => root.render(<App />))
      const target = fixture.sessions[0]
      await act(async () => element(".session-delete").click())
      const other = [...container.querySelectorAll<HTMLButtonElement>(".project-item")].find(
        (item) => item.title.split("\n").includes(fixture.workspaces[1].path),
      )!
      if (stage !== "initial") {
        await answerDeletion(true)
        expect(api.deleteSession).toHaveBeenCalledExactlyOnceWith(target.filePath, false)
        if (stage === "during-reclaim")
          await act(async () => deletion.reject(staleDeletionLease(target.filePath)))
      }
      // Equivalent to an external workspace intent while the modal/IPC is active.
      // jsdom does not implement native pointer suppression for inert.
      await act(async () => other.click())
      if (stage === "initial") await answerDeletion(true)
      else if (stage === "before-reclaim")
        await act(async () => deletion.reject(staleDeletionLease(target.filePath)))
      else await answerDeletion(true, true)
      expect(document.querySelector(".session-deletion-dialog")).toBeNull()
      expect(vi.mocked(api.deleteSession).mock.calls).toEqual(
        stage === "initial" ? [] : [[target.filePath, false]],
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it.each([false, true] as const)(
    "refuses a replaced catalog identity at the same literal path (reclaim=%s)",
    async (reclaim) => {
      const session = { ...bootstrap.sessions[0], title: "Same visible title" }
      let snapshot = { ...bootstrap, sessions: [session] }
      vi.mocked(api.bootstrap).mockImplementation(async () => snapshot)
      if (reclaim)
        vi.mocked(api.deleteSession).mockRejectedValueOnce(staleDeletionLease(session.filePath))
      await act(async () => root.render(<App />))
      await act(async () => element(".session-delete").click())
      if (reclaim) await answerDeletion(true)
      snapshot = {
        ...snapshot,
        sessions: [{ ...session, id: "replacement-id", createdAt: "2026-12-27T09:30:00Z" }],
      }
      const subscription = vi
        .mocked(listen)
        .mock.calls.find(([event]) => event === "single-instance")
      const receive = subscription![1] as EventCallback<SingleInstanceEvent>
      await act(async () =>
        receive({ event: "single-instance", id: 920, payload: { workspace: null, error: null } }),
      )
      expect(deletionDialog().querySelector(".session-deletion-path")?.textContent).toBe(
        session.filePath,
      )
      await answerDeletion(true, reclaim)
      expect(document.querySelector(".session-deletion-dialog")).toBeNull()
      expect(vi.mocked(api.deleteSession).mock.calls).toEqual(
        reclaim ? [[session.filePath, false]] : [],
      )
      expect(api.startTerminal).not.toHaveBeenCalled()
    },
  )

  it("does not replay Enter, an old consent or desktop shortcuts through the deletion dialog", async () => {
    const fixture = workspacePayload("Alpha", "Beta")
    vi.mocked(api.bootstrap).mockResolvedValue(fixture)
    const deletion = deferred<BootstrapPayload>()
    vi.mocked(api.deleteSession).mockReturnValueOnce(deletion.promise)
    await act(async () => root.render(<App />))
    await act(async () => element(".session-delete").click())
    const dialog = deletionDialog()
    const accept = dialog.querySelector<HTMLButtonElement>(".session-deletion-accept")!
    await act(async () => {
      accept.focus()
      const repeat = new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
      })
      accept.dispatchEvent(repeat)
      expect(repeat.defaultPrevented).toBe(true)
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          ctrlKey: true,
          code: "KeyN",
          bubbles: true,
          cancelable: true,
        }),
      )
      accept.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }))
    })
    expect(api.deleteSession).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
    await answerDeletion(true)
    expect(api.deleteSession).toHaveBeenCalledTimes(1)
    await act(async () => {
      accept.click()
      element(".session-delete").click()
    })
    expect(api.deleteSession).toHaveBeenCalledTimes(1)
    expect(document.querySelector(".session-deletion-dialog")).toBeNull()
    await act(async () => deletion.reject(new Error("synthetic refused")))
    expect(element<HTMLButtonElement>(".session-delete").disabled).toBe(false)
  })

  it("reports a rejected workspace removal dialog without mutating the workspace", async () => {
    const projects = workspacePayload("A", "B")
    projects.settings = { ...projects.settings, lastWorkspace: "C:/fixture/B" }
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    vi.mocked(confirm).mockRejectedValueOnce(new Error("synthetic dialog unavailable"))
    await act(async () => root.render(<App />))
    await act(async () => element(".project-item-row.is-active .project-remove").click())
    expect(container.textContent).toContain("synthetic dialog unavailable")
    expect(api.removeWorkspace).not.toHaveBeenCalled()
    expect(api.deleteSession).not.toHaveBeenCalled()
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(element(".project-item.is-active").textContent).toContain("B")
    expect(container.querySelectorAll(".project-item")).toHaveLength(2)
    expect(element<HTMLButtonElement>(".project-item-row.is-active .project-remove").disabled).toBe(
      false,
    )
    vi.mocked(confirm).mockResolvedValueOnce(false)
    await act(async () => element(".project-item-row.is-active .project-remove").click())
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(api.removeWorkspace).not.toHaveBeenCalled()
  })
  it("reveals and focuses a native pin hidden by the date filter", async () => {
    const projects = workspacePayload("A", "B")
    projects.settings = {
      ...projects.settings,
      lastWorkspace: "C:/fixture/A",
      railMode: "expanded",
      language: "en",
    }
    const pinned = projects.sessions.find((session) => session.cwd === "C:/fixture/A")!
    pinned.updatedAt = new Date(2000, 0, 1).getTime()
    vi.mocked(api.bootstrap).mockResolvedValue(projects)
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "pick_native_session_pins") return [pinned.id]
      return undefined
    })
    await act(async () => root.render(<App />))
    const date = element<HTMLSelectElement>(".session-date-filter select")
    await act(async () => {
      date.value = "today"
      date.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(container.querySelector(".session-select")).toBeNull()
    await act(async () => element('button[aria-label="Pinned in OMP"]').click())
    const dialog = element('section[aria-labelledby="native-session-pins-title"]')
    await act(async () => {
      const choose = Array.from(dialog.querySelectorAll("button")).find((item) =>
        item.textContent?.includes("Choose file"),
      )
      choose?.click()
    })
    const row = Array.from(dialog.querySelectorAll("button")).find(
      (item) => item.getAttribute("aria-label") === `Find in history: ${pinned.title}`,
    )!
    expect(row).toBeDefined()
    await act(async () => {
      row.focus()
      row.click()
    })
    expect(
      container.querySelector('section[aria-labelledby="native-session-pins-title"]'),
    ).toBeNull()
    expect(date.value).toBe("all")
    const active = element(".session-item.is-selected .session-select")
    expect(active.getAttribute("aria-label")).toBe(pinned.title)
    expect(document.activeElement).toBe(active)
    expect(api.startTerminal).not.toHaveBeenCalled()
    expect(invokeMock.mock.calls.some(([command]) => command === "read_session_transcript")).toBe(
      false,
    )
  })
})
