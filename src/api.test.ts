import { afterEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))

import {
  backendErrorCode,
  bootstrap,
  resolveStartupWorkspace,
  addWorkspace,
  startTerminal,
  errorMessage,
  deleteSession,
  discardSwitchInputRecovery,
  sendSwitchInputRecovery,
  settingsUnavailableDetails,
  sessionLeaseConflictDetails,
  subscribeSettingsUnavailable,
  switchInputRecoveryDetails,
  listSavedDelegatedAgents,
  readSavedDelegatedDialogue,
} from "./api"
import type { SessionSummary } from "./types"

afterEach(() => {
  invokeMock.mockReset()
})

it("passes explicit effort only as a separate optional resume field", async () => {
  await startTerminal(
    "/project",
    "/session.jsonl",
    120,
    36,
    null,
    false,
    null,
    { selector: "provider/model", thinkingLevel: "high" },
    { id: "session-id", cwd: "/project", createdAt: "2026-01-03T00:00:00Z" },
  )
  expect(invokeMock).toHaveBeenCalledExactlyOnceWith(
    "start_terminal",
    {
      request: {
        cwd: "/project",
        resumePath: "/session.jsonl",
        cols: 120,
        rows: 36,
        args: null,
        forceSessionLease: false,
        resumeModelSelector: "provider/model",
        resumeIdentity: { id: "session-id", cwd: "/project", createdAt: "2026-01-03T00:00:00Z" },
        resumeThinkingLevel: "high",
      },
    },
    undefined,
  )
})

describe("backend error codes", () => {
  it.each([
    ["ru", "Не удалось зафиксировать название сессии"],
    ["en", "Failed to save the session title"],
    ["zh", "保存会话标题失败"],
  ] as const)(
    "localizes native session-title save failures in %s without exposing details",
    (lang, expected) => {
      const error = {
        code: "session_title_pin_failed",
        message: "Не удалось зафиксировать название сессии",
        details: "/synthetic/private/settings.json: write failed",
      }
      expect(errorMessage(error, lang)).toBe(expected)
      expect(errorMessage(JSON.stringify(error), lang)).toBe(expected)
      expect(errorMessage(error, lang, { includeDetails: true })).toBe(
        `${expected}: ${error.details}`,
      )
    },
  )

  it("classifies a terminal restart that failed after stopping the old process", () => {
    const error = "[terminal_restart_stopped] Не удалось запустить OMP"

    expect(backendErrorCode(error)).toBe("terminal_restart_stopped")
    expect(errorMessage(error, "ru")).toBe("Не удалось запустить OMP")
  })

  it("does not classify preflight errors as stopped restarts", () => {
    const error = "Сессия OMP ещё не готова к перезапуску"

    expect(backendErrorCode(error)).toBeNull()
    expect(errorMessage(error, "ru")).toBe(error)
  })

  it("bounds plain backend errors and tolerates circular rejection values", () => {
    const oversized = "x".repeat(9_000)
    const bounded = errorMessage(oversized, "en")
    expect(bounded).toHaveLength(8 * 1024 + 1)
    expect(bounded.endsWith("…")).toBe(true)

    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(errorMessage(circular, "en")).toBe("[object Object]")
  })

  it("localizes backend rejection of active session deletion", () => {
    const error = {
      code: "session_active_delete",
      message: "Не удалось удалить сессию",
      details: "Сессия используется активным терминалом",
    }

    expect(errorMessage(error, "ru")).toBe("Сначала остановите активную сессию OMP")
    expect(errorMessage(error, "en")).toBe("Stop the active OMP session before deleting it")
  })

  it("keeps Chinese error classification and literal details without a Russian fallback", () => {
    const details = " /synthetic/路径/$&/history.jsonl "
    const error = { code: "settings_save_failed", message: "Сбой сохранения", details }
    expect(errorMessage(error, "zh")).toBe("保存设置失败")
    expect(errorMessage(error, "zh", { includeDetails: true })).toBe(
      `保存设置失败: ${details.trim()}`,
    )
    expect(errorMessage(undefined, "zh")).toBe("未知错误")
    expect(errorMessage({ code: "future_error", message: "Literal native detail" }, "zh")).toBe(
      "Literal native detail",
    )
  })

  it("exposes bounded failure reasons only when a caller requests details", () => {
    const error = {
      code: "settings_save_failed",
      message: "Could not save",
      details: "Provider ID is already in use",
    }
    expect(errorMessage(error, "en")).not.toContain(error.details)
    expect(errorMessage(JSON.stringify(error), "en", { includeDetails: true })).toContain(
      error.details,
    )
    const bounded = errorMessage({ ...error, details: "x".repeat(9_000) }, "en", {
      includeDetails: true,
    })
    expect(bounded).not.toContain("x".repeat(8 * 1024 + 1))
    expect(bounded.endsWith("…")).toBe(true)
  })

  it("preserves structured settings recovery metadata", () => {
    const error = {
      code: "settings_unavailable",
      message: "Settings unavailable",
      details: "permission denied",
      settingsPath: "C:\\Users\\Test\\settings.json",
      backupPath: "C:\\Users\\Test\\settings.backup.json",
      failureStage: "defaults_write",
    }

    expect(settingsUnavailableDetails(error)).toEqual({
      ...error,
      code: "settings_unavailable",
    })
    expect(errorMessage(error, "en")).toBe("OMP Desktop settings are unavailable")
  })

  it("notifies the recovery surface for a settings-dependent IPC failure", async () => {
    const error = {
      code: "settings_unavailable",
      message: "Settings unavailable",
      details: "read failed",
      settingsPath: "/tmp/omp/settings.json",
      backupPath: null,
      failureStage: "read",
    }
    invokeMock.mockRejectedValueOnce(error)
    const observed = vi.fn()
    const unsubscribe = subscribeSettingsUnavailable(observed)

    await expect(bootstrap()).rejects.toEqual(error)
    expect(observed).toHaveBeenCalledOnce()
    expect(observed).toHaveBeenCalledWith(settingsUnavailableDetails(error))

    unsubscribe()
  })

  it("keeps failed-switch recovery metadata-only", () => {
    const error = {
      code: "terminal_switch_input_recovery",
      message: "switch failed",
      recovery: {
        terminalId: "terminal-1",
        state: "pending",
        generation: 7,
        byteCount: 23,
        token: "opaque-token",
        buffer: "secret input must not cross IPC",
      },
    }

    expect(switchInputRecoveryDetails(error)).toEqual({
      terminalId: "terminal-1",
      state: "pending",
      generation: 7,
      byteCount: 23,
      token: "opaque-token",
    })
    expect(JSON.stringify(switchInputRecoveryDetails(error))).not.toContain("secret input")
  })

  it("sends explicit stale-lease reclaim intent for session deletion", async () => {
    invokeMock.mockResolvedValue({})

    await deleteSession("C:\\sessions\\session.jsonl")
    await deleteSession("C:\\sessions\\session.jsonl", true)

    expect(invokeMock).toHaveBeenNthCalledWith(
      1,
      "delete_session",
      { path: "C:\\sessions\\session.jsonl", forceSessionLease: false },
      undefined,
    )
    expect(invokeMock).toHaveBeenNthCalledWith(
      2,
      "delete_session",
      { path: "C:\\sessions\\session.jsonl", forceSessionLease: true },
      undefined,
    )
  })

  it("sends only recovery identity to send and discard commands", async () => {
    invokeMock.mockResolvedValue(undefined)

    await sendSwitchInputRecovery("terminal-1", 7, "opaque-token")
    await discardSwitchInputRecovery("terminal-1", 7, "opaque-token")

    const request = {
      request: { terminalId: "terminal-1", generation: 7, token: "opaque-token" },
    }
    expect(invokeMock).toHaveBeenNthCalledWith(1, "send_switch_input_recovery", request, undefined)
    expect(invokeMock).toHaveBeenNthCalledWith(
      2,
      "discard_switch_input_recovery",
      request,
      undefined,
    )
  })
})

describe("session lease conflict metadata", () => {
  const pending = {
    metadataState: "reclaim_pending",
    ownerPid: 4242,
    ownerStartedAt: "synthetic-start",
    acquiredAt: "synthetic-time",
    sessionPath: "/synthetic/session.jsonl",
  }

  it.each(["session_lease_stale", "session_lease_active"])(
    "retains the recorded owner of interrupted reclaim for %s",
    (code) => {
      const details = JSON.stringify(pending)
      expect(sessionLeaseConflictDetails(`[${code}] ${details}`)).toEqual(pending)
      expect(sessionLeaseConflictDetails({ code, details })).toEqual(pending)
    },
  )

  it.each(["valid", "corrupt", "missing"])("preserves the existing %s metadata state", (state) => {
    const details = { ...pending, metadataState: state }
    expect(
      sessionLeaseConflictDetails({
        code: "session_lease_stale",
        details: JSON.stringify(details),
      }),
    ).toEqual(details)
  })

  it("retains pending reclaim metadata when the previous owner is unknown", () => {
    const details = {
      ...pending,
      ownerPid: null,
      ownerStartedAt: null,
      acquiredAt: null,
    }
    expect(
      sessionLeaseConflictDetails({
        code: "session_lease_stale",
        details: JSON.stringify(details),
      }),
    ).toEqual(details)
  })

  it.each([
    { ...pending, metadataState: "future_state" },
    { ...pending, ownerPid: "4242" },
    { ...pending, ownerPid: 1.5 },
    { ...pending, ownerStartedAt: 42 },
    { ...pending, acquiredAt: 42 },
    { ...pending, sessionPath: null },
  ])("still rejects unsupported or malformed metadata: %j", (details) => {
    expect(
      sessionLeaseConflictDetails({
        code: "session_lease_stale",
        details: JSON.stringify(details),
      }),
    ).toBeNull()
  })

  it("does not infer lease metadata from malformed JSON or unrelated errors", () => {
    expect(
      sessionLeaseConflictDetails({ code: "session_lease_stale", details: "invalid JSON" }),
    ).toBeNull()
    expect(
      sessionLeaseConflictDetails({
        code: "session_lease_failed",
        details: JSON.stringify(pending),
      }),
    ).toBeNull()
  })
})

describe("startup workspace resolution ordering", () => {
  it("serializes resolution with snapshots but keeps independent terminal IPC live", async () => {
    let release!: (value: unknown) => void
    const pending = new Promise((resolve) => {
      release = resolve
    })
    invokeMock.mockImplementation((command) =>
      command === "resolve_startup_workspace" ? pending : Promise.resolve({}),
    )
    const resolution = resolveStartupWorkspace("/fixture/requested", "continue")
    const next = addWorkspace("/fixture/newer")
    await startTerminal("/fixture/existing", null)
    expect(invokeMock.mock.calls.map(([command]) => command)).not.toContain("add_workspace")
    expect(invokeMock).toHaveBeenCalledWith(
      "resolve_startup_workspace",
      { requestedPath: "/fixture/requested", action: "continue" },
      undefined,
    )
    expect(invokeMock.mock.calls.map(([command]) => command)).toContain("start_terminal")
    release({})
    await resolution
    await next
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual([
      "start_terminal",
      "resolve_startup_workspace",
      "add_workspace",
    ])
  })

  it("releases the snapshot queue after failed retry and passes the exact expected path", async () => {
    invokeMock
      .mockRejectedValueOnce(new Error("prior snapshot unavailable"))
      .mockResolvedValueOnce({})
    const path = "./fixture/with spaces/../requested"
    const retry = resolveStartupWorkspace(path, "retry")
    const next = bootstrap()
    await expect(retry).rejects.toThrow("prior snapshot unavailable")
    await next
    expect(invokeMock).toHaveBeenNthCalledWith(
      1,
      "resolve_startup_workspace",
      { requestedPath: path, action: "retry" },
      undefined,
    )
    expect(invokeMock).toHaveBeenNthCalledWith(2, "bootstrap", undefined, undefined)
  })
})

it("localizes folder reconnect errors without exposing backend details", () => {
  const error = {
    code: "workspace_reconnect_destination_presets",
    message: "Не удалось изменить папку проекта",
    details: "synthetic backend detail",
  }
  expect(errorMessage(error, "ru")).toBe(
    "В выбранной папке уже есть пресеты запуска. Папка проекта не изменена.",
  )
  expect(errorMessage(error, "en")).toBe(
    "The selected folder already has launch presets. The project folder was not changed.",
  )
  expect(errorMessage(error, "zh")).toBe("所选文件夹已有启动预设，项目文件夹未更改。")
  expect(errorMessage({ ...error, code: "workspace_reconnect_failed" }, "en")).toBe(
    "Could not change the project folder",
  )
})

it("binds an explicit saved subagent read to its exact parent and listed child revision", async () => {
  const session: SessionSummary = {
    id: "parent-id",
    cwd: "/project  世界",
    createdAt: "2026-02-20T10:20:30.000Z",
    filePath: "/sessions/exact  path.jsonl",
    title: "Parent",
    pinnedTitle: null,
    projectKey: "project",
    updatedAt: 0,
    parentSessionPath: null,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }
  const agent = {
    agentId: "Review-A",
    sessionId: "child-id",
    revision: "a".repeat(64),
    createdAt: session.createdAt,
  }
  invokeMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
  const request = {
    id: session.id,
    cwd: session.cwd,
    path: session.filePath,
    createdAt: session.createdAt,
  }
  await expect(listSavedDelegatedAgents(session)).resolves.toBeNull()
  expect(invokeMock).toHaveBeenNthCalledWith(
    1,
    "list_saved_delegated_agents",
    { request },
    undefined,
  )
  await expect(readSavedDelegatedDialogue(session, agent)).resolves.toBeNull()
  expect(invokeMock).toHaveBeenNthCalledWith(
    2,
    "read_saved_delegated_dialogue",
    {
      request,
      agentId: agent.agentId,
      expectedSessionId: agent.sessionId,
      expectedRevision: agent.revision,
    },
    undefined,
  )
  expect(invokeMock).toHaveBeenCalledTimes(2)
})
