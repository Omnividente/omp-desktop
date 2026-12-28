import { describe, expect, it } from "vitest"
import {
  MAX_RUNTIME_INCIDENTS,
  activeRuntimeTerminalCount,
  applyRuntimeIncidentEvent,
  clearResolvedRuntimeIncidents,
  createRuntimeIncidentState,
  endRuntimeIncidentTerminal,
  runtimeHealthStatus,
  type RuntimeIncidentState,
} from "./runtimeIncidents"
import type { PtyRuntimeEvent } from "./types"

function runtimeEvent(overrides: Partial<PtyRuntimeEvent> = {}): PtyRuntimeEvent {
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

function fallbackEvent(overrides: Partial<PtyRuntimeEvent> = {}): PtyRuntimeEvent {
  return runtimeEvent({
    kind: "retryFallbackApplied",
    model: "provider/fallback",
    modelRole: null,
    activity: "thinking",
    fallbackFrom: "provider/primary",
    fallbackTo: "provider/fallback:high",
    fallbackRole: "default",
    ...overrides,
  })
}

function errorEvent(overrides: Partial<PtyRuntimeEvent> = {}): PtyRuntimeEvent {
  return runtimeEvent({
    kind: "modelError",
    modelRole: "default",
    activity: "error",
    errorMessage: "stream error: 429 Too Many Requests",
    ...overrides,
  })
}

function apply(
  state: RuntimeIncidentState,
  event: unknown,
  now: number,
  label = "Session A",
): RuntimeIncidentState {
  return applyRuntimeIncidentEvent(state, event, now, label)
}

describe("runtime incident grouping", () => {
  it("opens one active fallback group with exact transition metadata", () => {
    const state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({
      id: "runtime-incident-1",
      terminalId: "terminal-1",
      terminalLabel: "Session A",
      kind: "fallback",
      sourceKind: "retryFallbackApplied",
      status: "active",
      role: "default",
      fallbackFrom: "provider/primary",
      fallbackTo: "provider/fallback:high",
      count: 1,
      firstSeenAt: 1_000,
      lastSeenAt: 1_000,
      resolvedAt: null,
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
  })

  it.each([10, 100])("coalesces %i exact fallback repeats into one group", (count) => {
    let state = createRuntimeIncidentState(0)
    for (let index = 0; index < count; index += 1) {
      state = apply(state, fallbackEvent(), 1_000 + index)
    }

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0].count).toBe(count)
    expect(state.incidents[0].lastSeenAt).toBe(999 + count)
  })

  it("coalesces 100 exact error repeats into one group", () => {
    let state = createRuntimeIncidentState(0)
    for (let index = 0; index < 100; index += 1) {
      state = apply(state, errorEvent(), 2_000 + index)
    }

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({ kind: "modelError", count: 100 })
  })

  it("keeps an error activity visible when the backend has no reason", () => {
    const state = apply(
      createRuntimeIncidentState(0),
      runtimeEvent({ kind: "activity", activity: "error" }),
      2_500,
    )

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({
      kind: "runtimeError",
      sourceKind: "activity",
      status: "active",
      reason: null,
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")
  })

  it("does not duplicate an active detailed error with a generic activity snapshot", () => {
    let state = apply(createRuntimeIncidentState(0), errorEvent(), 2_500)
    state = apply(state, runtimeEvent({ kind: "activity", activity: "error" }), 2_600)

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({ kind: "modelError", count: 1 })
  })

  it("upgrades a generic active error when detailed evidence arrives", () => {
    let state = apply(
      createRuntimeIncidentState(0),
      runtimeEvent({ kind: "activity", activity: "error" }),
      2_500,
    )
    state = apply(state, errorEvent(), 2_600)

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({
      kind: "modelError",
      sourceKind: "modelError",
      reason: "stream error: 429 Too Many Requests",
      count: 1,
      firstSeenAt: 2_500,
      lastSeenAt: 2_600,
    })
  })

  it("keeps a model error visible when its reason is blank", () => {
    const state = apply(createRuntimeIncidentState(0), errorEvent({ errorMessage: "  \n " }), 2_600)

    expect(state.incidents[0]).toMatchObject({ kind: "modelError", reason: null })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")
  })

  it("keeps different terminals, event kinds, roles, transitions, and reasons separate", () => {
    const variants = [
      errorEvent(),
      errorEvent({ terminalId: "terminal-2" }),
      errorEvent({ kind: "runtimeError" }),
      errorEvent({ modelRole: "review" }),
      errorEvent({ fallbackRole: "review" }),
      errorEvent({ fallbackFrom: "provider/other" }),
      errorEvent({ fallbackTo: "provider/other-fallback" }),
      errorEvent({ errorMessage: "stream error: 503 unavailable" }),
    ]
    let state = createRuntimeIncidentState(0)
    variants.forEach((event, index) => {
      state = apply(state, event, 3_000 + index)
    })

    expect(state.incidents).toHaveLength(variants.length)
    expect(new Set(state.incidents.map((incident) => incident.groupingKey)).size).toBe(
      variants.length,
    )
  })

  it("keeps different fallback roles and from-to edges separate", () => {
    const variants = [
      fallbackEvent(),
      fallbackEvent({ fallbackRole: "review" }),
      fallbackEvent({ fallbackFrom: "provider/other" }),
      fallbackEvent({ fallbackTo: "provider/another:high", model: "provider/another" }),
      fallbackEvent({ errorMessage: "quota exhausted" }),
    ]
    let state = createRuntimeIncidentState(0)
    variants.forEach((event, index) => {
      state = apply(state, event, 4_000 + index)
    })

    expect(state.incidents).toHaveLength(variants.length)
  })
})

describe("runtime incident transitions", () => {
  it.each(["thinking", "idle"] as const)("resolves an error after %s activity", (activity) => {
    let state = apply(createRuntimeIncidentState(0), errorEvent(), 1_000)
    state = apply(state, runtimeEvent({ kind: "activity", activity }), 1_100)

    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolvedAt: 1_100,
      resolutionReason: "recovered",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")
  })

  it("resolves errors through fallback and keeps fallback active", () => {
    let state = apply(createRuntimeIncidentState(0), errorEvent(), 1_000)
    state = apply(state, fallbackEvent(), 1_100)

    expect(state.incidents).toHaveLength(2)
    expect(state.incidents.find((incident) => incident.kind === "modelError")).toMatchObject({
      status: "resolved",
      resolutionReason: "recoveredThroughFallback",
    })
    expect(state.incidents.find((incident) => incident.kind === "fallback")).toMatchObject({
      status: "active",
      role: "default",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
  })

  it("preserves fallback through thinking and idle activity", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(state, runtimeEvent({ kind: "activity", activity: "thinking" }), 1_100)
    state = apply(state, runtimeEvent({ kind: "activity", activity: "idle" }), 1_200)

    expect(state.incidents[0].status).toBe("active")
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
  })

  it("resolves fallback only on explicit non-fallback model change or terminal end", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/unknown",
        modelRole: null,
        resolvedModelIsFallback: null,
      }),
      1_100,
    )
    expect(state.incidents[0].status).toBe("active")

    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "default",
        resolvedModelIsFallback: null,
      }),
      1_200,
    )
    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolutionReason: "primaryRestored",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")

    state = apply(state, fallbackEvent(), 1_300)
    state = endRuntimeIncidentTerminal(state, "terminal-1", 1_400)
    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolutionReason: "terminalEnded",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")
  })

  it("gives error priority over fallback and returns to fallback after recovery", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(state, errorEvent(), 1_100)

    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")
    expect(activeRuntimeTerminalCount(state)).toBe(1)

    state = apply(state, runtimeEvent({ kind: "activity", activity: "thinking" }), 1_200)
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
  })

  it("does not call a model change recovery until runtime activity resumes", () => {
    let state = apply(createRuntimeIncidentState(0), errorEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "default",
        resolvedModelIsFallback: false,
      }),
      1_100,
    )

    expect(state.incidents[0].status).toBe("active")
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")

    state = apply(state, runtimeEvent({ kind: "activity", activity: "idle" }), 1_200)
    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolutionReason: "recovered",
    })
  })

  it("creates generic fallback history when modelChange is the only fallback signal", () => {
    const state = apply(
      createRuntimeIncidentState(0),
      runtimeEvent({
        kind: "modelChange",
        model: "provider/fallback",
        modelRole: "default",
        resolvedModelIsFallback: true,
      }),
      1_000,
    )

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({
      kind: "fallback",
      sourceKind: "modelChange",
      role: "default",
      fallbackFrom: null,
      fallbackTo: "provider/fallback",
      status: "active",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
  })

  it("normalizes the fallback role sentinel and resolves it through a concrete role", () => {
    let state = apply(
      createRuntimeIncidentState(0),
      runtimeEvent({
        kind: "modelChange",
        model: "provider/fallback",
        modelRole: "fallback",
        resolvedModelIsFallback: null,
      }),
      1_000,
    )

    expect(state.incidents[0]).toMatchObject({ kind: "fallback", role: null, status: "active" })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")

    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/fallback",
        modelRole: "default",
        resolvedModelIsFallback: null,
      }),
      1_050,
    )
    expect(state.incidents[0].status).toBe("active")
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")

    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "default",
        resolvedModelIsFallback: null,
      }),
      1_100,
    )
    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolutionReason: "primaryRestored",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")
  })

  it("does not duplicate a retry transition when matching modelChange arrives", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/fallback",
        modelRole: "default",
        resolvedModelIsFallback: true,
      }),
      1_100,
    )

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({ sourceKind: "retryFallbackApplied", count: 1 })
  })

  it("keeps retry fallback active when a matching model change omits the boolean", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/fallback",
        modelRole: "default",
        resolvedModelIsFallback: null,
      }),
      1_100,
    )

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({
      sourceKind: "retryFallbackApplied",
      status: "active",
      count: 1,
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")

    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: null,
        modelRole: "default",
        resolvedModelIsFallback: null,
      }),
      1_150,
    )
    expect(state.incidents[0].status).toBe("active")

    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "default",
        resolvedModelIsFallback: null,
      }),
      1_200,
    )
    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolutionReason: "primaryRestored",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")
  })

  it("resolves only the primary incident on a fallback return marker", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(state, fallbackEvent({ fallbackRole: "review" }), 1_050)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "fallback",
        resolvedModelIsFallback: false,
      }),
      1_100,
    )
    expect(state.incidents.find((item) => item.role === "default")?.resolutionReason).toBe(
      "primaryRestored",
    )
    expect(state.incidents.find((item) => item.role === "review")?.status).toBe("active")
  })

  it("gives an explicit primary signal priority over a matching fallback target", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/fallback",
        modelRole: "default",
        resolvedModelIsFallback: false,
      }),
      1_100,
    )

    expect(state.incidents[0]).toMatchObject({
      status: "resolved",
      resolutionReason: "primaryRestored",
    })
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")
  })

  it("reopens a resolved exact incident on recurrence", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        model: "provider/primary",
        modelRole: "default",
        resolvedModelIsFallback: false,
      }),
      1_100,
    )
    state = apply(state, fallbackEvent(), 1_200)

    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({
      status: "active",
      count: 2,
      firstSeenAt: 1_000,
      lastSeenAt: 1_200,
      resolvedAt: null,
      resolutionReason: null,
    })
  })

  it("resolves concrete and unknown fallback roles without clearing unrelated roles", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      fallbackEvent({
        model: "provider/review-fallback",
        fallbackTo: "provider/review-fallback",
        fallbackRole: "review",
      }),
      1_100,
    )
    state = apply(
      state,
      fallbackEvent({
        model: "provider/unknown-fallback",
        fallbackTo: "provider/unknown-fallback",
        fallbackRole: null,
      }),
      1_150,
    )
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        modelRole: "default",
        resolvedModelIsFallback: false,
      }),
      1_200,
    )

    expect(state.incidents.find((incident) => incident.role === "default")?.status).toBe("resolved")
    expect(
      state.incidents.find((incident) => incident.fallbackTo === "provider/unknown-fallback")
        ?.status,
    ).toBe("resolved")
    expect(state.incidents.find((incident) => incident.role === "review")?.status).toBe("active")

    state = apply(
      state,
      runtimeEvent({ kind: "modelChange", resolvedModelIsFallback: false }),
      1_300,
    )
    expect(state.incidents.find((incident) => incident.role === "review")?.status).toBe("active")

    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        modelRole: "review",
        resolvedModelIsFallback: false,
      }),
      1_400,
    )
    expect(state.incidents.every((incident) => incident.status === "resolved")).toBe(true)
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("normal")
  })

  it("leaves incident state unchanged for thinkingLevelChange", () => {
    const state = apply(createRuntimeIncidentState(0), errorEvent(), 1_000)
    const next = apply(
      state,
      runtimeEvent({ kind: "thinkingLevelChange", thinkingLevel: "high" }),
      1_100,
    )
    expect(next).toBe(state)
  })
})

describe("runtime incident bounds and cleanup", () => {
  it("clear resolved never removes active incidents", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(
      state,
      runtimeEvent({ kind: "modelChange", modelRole: "default", resolvedModelIsFallback: false }),
      1_100,
    )
    state = apply(state, errorEvent({ terminalId: "terminal-2" }), 1_200, "Session B")

    state = clearResolvedRuntimeIncidents(state, 1_300)
    expect(state.incidents).toHaveLength(1)
    expect(state.incidents[0]).toMatchObject({ terminalId: "terminal-2", status: "active" })
    expect(runtimeHealthStatus(state, "terminal-2")).toBe("error")
  })

  it("terminal exit/close is idempotent and clears health", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1_000)
    state = apply(state, errorEvent(), 1_100)

    const ended = endRuntimeIncidentTerminal(state, "terminal-1", 1_200)
    const repeated = endRuntimeIncidentTerminal(ended, "terminal-1", 1_300)

    expect(repeated).toBe(ended)
    expect(ended.incidents.every((incident) => incident.status === "resolved")).toBe(true)
    expect(ended.incidents.every((incident) => incident.resolvedAt === 1_200)).toBe(true)
    expect(runtimeHealthStatus(ended, "terminal-1")).toBe("normal")
  })

  it("keeps 1,000+ distinct groups within the hard limit", () => {
    let state = createRuntimeIncidentState(0)
    for (let index = 0; index < 1_250; index += 1) {
      state = apply(state, errorEvent({ errorMessage: `exact failure ${index}` }), 10_000 + index)
    }

    expect(state.incidents).toHaveLength(MAX_RUNTIME_INCIDENTS)
    expect(state.incidents.some((incident) => incident.reason === "exact failure 0")).toBe(false)
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")
  })

  it("evicts the oldest resolved group before any active group", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1)
    state = apply(
      state,
      runtimeEvent({ kind: "modelChange", modelRole: "default", resolvedModelIsFallback: false }),
      2,
    )
    for (let index = 0; index < MAX_RUNTIME_INCIDENTS - 1; index += 1) {
      state = apply(state, errorEvent({ errorMessage: `active ${index}` }), 10 + index)
    }
    state = apply(state, errorEvent({ errorMessage: "overflow" }), 10_000)

    expect(state.incidents).toHaveLength(MAX_RUNTIME_INCIDENTS)
    expect(state.incidents.some((incident) => incident.kind === "fallback")).toBe(false)
    expect(state.incidents.filter((incident) => incident.status === "active")).toHaveLength(
      MAX_RUNTIME_INCIDENTS,
    )
  })

  it("preserves one active incident per terminal before evicting duplicate groups", () => {
    let state = apply(
      createRuntimeIncidentState(0),
      fallbackEvent({ terminalId: "terminal-fallback" }),
      1,
    )
    for (let index = 0; index < MAX_RUNTIME_INCIDENTS; index += 1) {
      state = apply(
        state,
        errorEvent({ terminalId: "terminal-errors", errorMessage: `failure ${index}` }),
        10 + index,
      )
    }

    expect(state.incidents).toHaveLength(MAX_RUNTIME_INCIDENTS)
    expect(
      state.incidents.some(
        (incident) => incident.terminalId === "terminal-fallback" && incident.status === "active",
      ),
    ).toBe(true)
    expect(runtimeHealthStatus(state, "terminal-fallback")).toBe("fallback")
    expect(activeRuntimeTerminalCount(state)).toBe(2)
  })

  it("keeps a fallback visible after many errors on the same terminal recover", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1)
    for (let index = 0; index < MAX_RUNTIME_INCIDENTS; index += 1) {
      state = apply(state, errorEvent({ errorMessage: `failure ${index}` }), 10 + index)
    }

    expect(state.incidents).toHaveLength(MAX_RUNTIME_INCIDENTS)
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")
    state = apply(state, runtimeEvent({ activity: "idle" }), 10_000)
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
    expect(
      state.incidents.find(
        (incident) => incident.kind === "fallback" && incident.status === "active",
      ),
    ).toBeDefined()
  })

  it.each(["default", "smol"])(
    "preserves the only %s fallback while another role fills the incident bound",
    (preservedRole) => {
      const busyRole = preservedRole === "default" ? "smol" : "default"
      let state = apply(
        createRuntimeIncidentState(0),
        fallbackEvent({ fallbackRole: preservedRole }),
        1,
      )
      for (let index = 0; index < MAX_RUNTIME_INCIDENTS; index += 1) {
        state = apply(
          state,
          fallbackEvent({
            fallbackRole: busyRole,
            model: `provider/fallback-${index}`,
            fallbackTo: `provider/fallback-${index}`,
          }),
          10 + index,
        )
      }

      expect(state.incidents).toHaveLength(MAX_RUNTIME_INCIDENTS)
      state = apply(
        state,
        runtimeEvent({
          kind: "modelChange",
          modelRole: busyRole,
          resolvedModelIsFallback: false,
        }),
        1_000,
      )
      state = clearResolvedRuntimeIncidents(state, 1_100)
      expect(state.incidents).toHaveLength(1)
      expect(state.incidents[0]).toMatchObject({ role: preservedRole, status: "active" })
      expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
    },
  )

  it("preserves an independent fallback role when a new error reaches the bound", () => {
    let state = apply(createRuntimeIncidentState(0), fallbackEvent(), 1)
    for (let index = 0; index < MAX_RUNTIME_INCIDENTS - 1; index += 1) {
      state = apply(
        state,
        fallbackEvent({
          fallbackRole: "smol",
          model: `provider/fallback-${index}`,
          fallbackTo: `provider/fallback-${index}`,
        }),
        10 + index,
      )
    }
    state = apply(state, errorEvent(), 1_000)

    expect(state.incidents).toHaveLength(MAX_RUNTIME_INCIDENTS)
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("error")
    state = apply(state, runtimeEvent({ activity: "idle" }), 1_100)
    state = apply(
      state,
      runtimeEvent({
        kind: "modelChange",
        modelRole: "smol",
        resolvedModelIsFallback: false,
      }),
      1_200,
    )
    expect(runtimeHealthStatus(state, "terminal-1")).toBe("fallback")
    expect(state.incidents.find((incident) => incident.role === "default")).toMatchObject({
      status: "active",
    })
  })

  it("keeps a long multiline reason exact without a second cache", () => {
    const reason = `Cloud API error (429):\n${"  quota detail ".repeat(120)}\nfinal line`
    const state = apply(createRuntimeIncidentState(0), errorEvent({ errorMessage: reason }), 1_000)

    expect(state.incidents[0].reason).toBe(reason)
    expect(state.incidents).toHaveLength(1)
  })

  it("ignores malformed and unknown runtime events without false incidents", () => {
    const state = createRuntimeIncidentState(0)
    const blankWithoutErrorActivity = apply(
      state,
      errorEvent({ activity: null, errorMessage: "  \n " }),
      1_000,
    )
    const unknown = apply(
      blankWithoutErrorActivity,
      { terminalId: "terminal-1", kind: "mystery", errorMessage: "boom" },
      1_100,
    )
    const missingTerminal = apply(unknown, { kind: "modelError", errorMessage: "boom" }, 1_200)

    expect(blankWithoutErrorActivity).toBe(state)
    expect(unknown).toBe(state)
    expect(missingTerminal).toBe(state)
    expect(state.incidents).toHaveLength(0)
  })
})
