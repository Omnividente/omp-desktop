import { describe, expect, it } from "vitest"
import {
  applyRuntimeEventToTab,
  isWaitingForToolApproval,
  rememberPendingRuntimeTab,
  type PendingRuntimeTab,
  runtimeEventFeedback,
  suppressTransientProxyError,
} from "./runtimeEvents"
import type { PtyRuntimeEvent, TerminalTab } from "./types"

const tab: TerminalTab = {
  id: "terminal-1",
  label: "Session",
  pinnedTitle: null,
  cwd: "/tmp/project",
  processId: 1,
  sessionId: "session-1",
  sessionPath: "/tmp/session.jsonl",
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  currentModel: "provider/primary",
  currentModelRole: "default",
  currentThinking: "medium",
  currentThinkingConfigured: "medium",
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}

function event(overrides: Partial<PtyRuntimeEvent>): PtyRuntimeEvent {
  return {
    terminalId: "terminal-1",
    kind: "activity",
    model: null,
    modelRole: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    activity: null,
    errorMessage: null,
    fallbackFrom: null,
    fallbackTo: null,
    fallbackRole: null,
    resolvedModelIsFallback: null,
    ...overrides,
  }
}

describe("runtime event contract", () => {
  it("scopes passive approval to the exact process activation, independent of path spelling", () => {
    const live = { ...tab, toolApprovalScope: 17 }
    const pending = event({ kind: "toolApprovalPending", toolApprovalScope: 17 })
    expect(applyRuntimeEventToTab({ ...live, id: "other" }, pending)).not.toHaveProperty(
      "toolApprovalPendingScope",
    )
    const waiting = applyRuntimeEventToTab(
      { ...live, sessionPath: "/tmp/alias/session.jsonl" },
      pending,
    )
    expect(isWaitingForToolApproval(waiting)).toBe(true)
    expect(waiting.activity).toBe("idle")
    expect(runtimeEventFeedback(pending)).toBeNull()
    const stillWaiting = applyRuntimeEventToTab(waiting, event({ activity: "thinking" }))
    expect(isWaitingForToolApproval(stillWaiting)).toBe(true)
    const returnedToOldPath = {
      ...stillWaiting,
      sessionPath: tab.sessionPath,
      toolApprovalScope: 19,
    }
    expect(isWaitingForToolApproval(returnedToOldPath)).toBe(false)
    expect(applyRuntimeEventToTab(returnedToOldPath, pending)).toBe(returnedToOldPath)
    const cleared = applyRuntimeEventToTab(
      stillWaiting,
      event({ kind: "toolApprovalCleared", toolApprovalScope: 17 }),
    )
    expect(isWaitingForToolApproval(cleared)).toBe(false)
    expect(cleared.activity).toBe("thinking")
  })

  it.each([true, null])(
    "accepts a scoped fallback return after %s without inheriting effort",
    (flag) => {
      const live = { ...tab, requiresLiveSelection: true, toolApprovalScope: 17 }
      const retry = applyRuntimeEventToTab(
        live,
        event({
          kind: "modelChange",
          model: "provider/backup",
          modelRole: "fallback",
          resolvedModelIsFallback: flag,
          toolApprovalScope: 17,
          selectorThrough: 20,
        }),
      )
      expect(retry.selection?.phase).toBe("temporary")
      const restored = event({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "fallback",
        resolvedModelIsFallback: false,
        toolApprovalScope: 17,
        selectorThrough: 30,
      })
      expect(applyRuntimeEventToTab(retry, { ...restored, toolApprovalScope: 18 })).toBe(retry)
      expect(applyRuntimeEventToTab(retry, { ...restored, selectorThrough: 19 })).toBe(retry)
      expect(applyRuntimeEventToTab(retry, restored)).toMatchObject({
        currentModel: "provider/primary",
        currentModelRole: "default",
        currentThinking: undefined,
        selection: {
          phase: "bound",
          through: 30,
          modelEvidence: { selector: "provider/primary", scope: 17, generation: 0 },
        },
      })
    },
  )

  it.each([true, false])(
    "keeps effort unknown across a fallback return gap (scoped: %s)",
    (scoped) => {
      const stamp = (through: number) =>
        scoped ? { toolApprovalScope: 17, selectorThrough: through } : {}
      const retry = applyRuntimeEventToTab(
        tab,
        event({
          kind: "modelChange",
          model: "provider/backup",
          modelRole: "fallback",
          resolvedModelIsFallback: true,
          ...stamp(10),
        }),
      )
      const temporary = applyRuntimeEventToTab(
        retry,
        event({
          kind: "thinkingLevelChange",
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
          ...stamp(20),
        }),
      )
      const back = applyRuntimeEventToTab(
        temporary,
        event({
          kind: "modelChange",
          model: "provider/primary",
          modelRole: "fallback",
          resolvedModelIsFallback: false,
          ...stamp(30),
        }),
      )
      expect(back.currentModel).toBe("provider/primary")
      expect(back.currentThinking).toBeUndefined()
      expect(back.currentThinkingConfigured).toBeUndefined()
      expect(back.currentThinkingReset).toBeUndefined()
      expect(
        applyRuntimeEventToTab(
          back,
          event({
            kind: "thinkingLevelChange",
            thinkingLevel: "medium",
            configuredThinkingLevel: "auto",
            ...stamp(40),
          }),
        ),
      ).toMatchObject({ currentThinking: "medium", currentThinkingConfigured: "auto" })
    },
  )

  it("applies model-change payload to the terminal tab", () => {
    const updated = applyRuntimeEventToTab(
      tab,
      event({
        kind: "modelChange",
        model: "provider/new",
        modelRole: "review",
        resolvedModelIsFallback: true,
      }),
    )

    expect(updated.currentModel).toBe("provider/new")
    expect(updated.currentModelRole).toBe("review")
  })

  it("clears both levels only when the runtime reports a thinking reset", () => {
    const sustained = {
      ...tab,
      currentThinking: "persistent",
      currentThinkingConfigured: "persistent",
    }
    const modelChanged = applyRuntimeEventToTab(
      sustained,
      event({ kind: "modelChange", model: "provider/no-reasoning" }),
    )
    expect(modelChanged.currentThinking).toBe("persistent")
    expect(modelChanged.currentThinkingConfigured).toBe("persistent")

    const reset = applyRuntimeEventToTab(modelChanged, event({ kind: "thinkingLevelChange" }))
    expect(reset.currentThinking).toBeNull()
    expect(reset.currentThinkingConfigured).toBeNull()
    expect(reset.currentThinkingReset).toBe(true)
    const activity = applyRuntimeEventToTab(reset, event({ activity: "idle" }))
    expect(activity.currentThinkingReset).toBe(true)
    const explicit = applyRuntimeEventToTab(
      activity,
      event({ kind: "thinkingLevelChange", thinkingLevel: "off", configuredThinkingLevel: "off" }),
    )
    expect(explicit.currentThinkingReset).toBe(false)
    expect(explicit.currentThinkingConfigured).toBe("off")
  })

  it("uses fallback metadata without treating the upstream role as a fallback marker", () => {
    const fallback = event({
      kind: "retryFallbackApplied",
      model: "provider/fallback",
      fallbackFrom: "provider/primary",
      fallbackTo: "provider/fallback:high",
      fallbackRole: "default",
      activity: "thinking",
    })

    expect(runtimeEventFeedback(fallback)).toEqual({ kind: "fallback", model: "fallback" })
    expect(applyRuntimeEventToTab(tab, fallback)).toMatchObject({
      currentModel: "provider/fallback",
      currentModelRole: "default",
      activity: "thinking",
    })
    expect(fallback.fallbackRole).toBe("default")
  })

  it.each([
    ["openai/gpt-5.6:high", "openai/gpt-5.6", "gpt-5.6"],
    ["ollama/llama3.1:8b", "ollama/llama3.1:8b", "llama3.1:8b"],
    ["ollama/llama3.1:8b:high", "ollama/llama3.1:8b", "llama3.1:8b"],
    ["ollama/llama3.1:8b:internal", "ollama/llama3.1:8b:internal", "llama3.1:8b:internal"],
  ])(
    "keeps fallbackTo exact while applying %s as currentModel %s",
    (fallbackTo, model, feedbackModel) => {
      const fallback = event({
        kind: "retryFallbackApplied",
        model,
        fallbackTo,
        activity: "thinking",
      })

      expect(runtimeEventFeedback(fallback)).toEqual({
        kind: "fallback",
        model: feedbackModel,
      })
      expect(applyRuntimeEventToTab(tab, fallback).currentModel).toBe(model)
      expect(fallback.fallbackTo).toBe(fallbackTo)
    },
  )

  it("preserves the exact model error for frontend feedback", () => {
    const message = "Cloud API error (429):\n  Individual quota reached"
    const failure = event({
      kind: "modelError",
      activity: "error",
      errorMessage: message,
    })

    expect(runtimeEventFeedback(failure)).toEqual({ kind: "error", message })
    expect(applyRuntimeEventToTab(tab, failure).activity).toBe("error")
  })

  it("does not enqueue a blank runtime error toast", () => {
    expect(
      runtimeEventFeedback(event({ kind: "modelError", activity: "error", errorMessage: "  \n " })),
    ).toBeNull()
  })
})

describe("proxy runtime policy", () => {
  it("suppresses one proxy account error and surfaces a consecutive failure", () => {
    const pending = new Set<string>()
    const failure = event({
      kind: "modelError",
      activity: "error",
      errorMessage: "Previous response owner account is unavailable",
    })

    expect(suppressTransientProxyError(pending, failure, "codex-lb/gpt-5.6", ["codex-lb"])).toBe(
      true,
    )
    expect(suppressTransientProxyError(pending, failure, "codex-lb/gpt-5.6", ["codex-lb"])).toBe(
      false,
    )
  })

  it("re-arms proxy suppression after successful activity", () => {
    const pending = new Set<string>()
    const failure = event({ kind: "modelError", activity: "error", errorMessage: "quota" })
    expect(suppressTransientProxyError(pending, failure, "codex-lb/gpt-5.6", ["codex-lb"])).toBe(
      true,
    )

    expect(
      suppressTransientProxyError(
        pending,
        event({ kind: "activity", activity: "thinking" }),
        "codex-lb/gpt-5.6",
        ["codex-lb"],
      ),
    ).toBe(false)
    expect(suppressTransientProxyError(pending, failure, "codex-lb/gpt-5.6", ["codex-lb"])).toBe(
      true,
    )
  })

  it("never suppresses errors from ordinary providers", () => {
    expect(
      suppressTransientProxyError(
        new Set<string>(),
        event({ kind: "modelError", activity: "error", errorMessage: "quota" }),
        "openai/gpt-5.6",
        ["codex-lb"],
      ),
    ).toBe(false)
  })
})

describe("pending runtime publication", () => {
  it("bounds orphan identities and retains latest state without keeping event arrays", () => {
    const pending = new Map<string, PendingRuntimeTab>()
    for (let i = 0; i < 65; i++)
      rememberPendingRuntimeTab(pending, event({ terminalId: `t${i}`, activity: "thinking" }))
    expect(pending.size).toBe(64)
    expect(pending.has("t0")).toBe(false)
    for (let i = 0; i < 1000; i++)
      rememberPendingRuntimeTab(pending, event({ terminalId: "t64", activity: "idle" }))
    rememberPendingRuntimeTab(
      pending,
      event({ terminalId: "t64", activity: "thinking", model: "provider/latest" }),
    )
    expect(pending.size).toBe(64)
    expect(pending.get("t64")).toMatchObject({
      activity: "thinking",
      currentModel: "provider/latest",
      completedResponseVersion: 1000,
    })
  })
  it("matches direct reduction while absent runtime fields preserve launch metadata", () => {
    const pending = new Map<string, PendingRuntimeTab>()
    const events = [
      event({ model: null, modelRole: "ignored", activity: "idle" }),
      event({ activity: "thinking" }),
    ]
    for (const item of events) rememberPendingRuntimeTab(pending, item)
    const published = {
      ...tab,
      ...Object.fromEntries(
        Object.entries(pending.get(tab.id)!).filter(([, value]) => value !== undefined),
      ),
    }
    expect(published).toEqual(events.reduce(applyRuntimeEventToTab, tab))
    expect(published.currentModelRole).toBe("default")
    expect(published.currentThinking).toBe("medium")
  })
})
