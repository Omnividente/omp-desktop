import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { afterEach, expect, test, vi } from 'vitest'

// Model the public agent-core namespace supplied by OMP's host resolver.
// A pause is process-wide even though an idle Agent reports isPaused=false.
const coreFixture = vi.hoisted(() => {
  class Agent { get isPaused() { return false } }
  class AgentPauseGate {
    #holds = 0
    get paused() { return this.#holds > 0 }
    hold() {
      ++this.#holds
      let held = true
      return () => { if (held) { held = false; --this.#holds } }
    }
  }
  return { Agent, AgentPauseGate, gate: new AgentPauseGate(), mode: 'verified' }
})
vi.mock('@oh-my-pi/pi-agent-core', () => ({
  Agent: coreFixture.Agent,
  AgentPauseGate: coreFixture.AgentPauseGate,
  get agentPauseGate() {
    if (coreFixture.mode === 'missing-export') return undefined
    if (coreFixture.mode === 'throwing-export') throw new Error('unavailable host export')
    if (coreFixture.mode === 'wrong-gate-class') return { paused: false }
    if (coreFixture.mode === 'non-boolean') {
      const bad = new coreFixture.AgentPauseGate()
      return Object.defineProperty(bad, 'paused', { value: 'false' })
    }
    return coreFixture.gate
  },
}))

const a = { provider: 'local', id: 'alpha', reasoning: true, thinking: { efforts: ['medium', 'high'] } }
const b = { ...a, id: 'beta' }
const basic = { provider: 'other', id: 'lite', reasoning: false }
const twin = { ...b, provider: 'other' }
const catalog = [a, b, basic, twin]
const target = { runtimeGeneration: 1, sessionId: 'root', sessionPath: null, provider: 'local', modelId: 'alpha' }
const change = { ...target, nextProvider: 'local', nextModelId: 'beta' }
let cleanup

afterEach(async () => {
  vi.unstubAllEnvs()
  await cleanup?.()
  cleanup = undefined
})

// Exercise the bundled file, including its framing, through a real local pipe.
// Only the host session is controlled so transitions can stop between events.
async function openChannel({ version = '19.8.14', coreMode = 'verified' } = {}) {
  coreFixture.gate = new coreFixture.AgentPauseGate()
  coreFixture.mode = coreMode
  const name = `effort-${randomUUID()}`
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name)
  const token = randomUUID().replaceAll('-', '')
  const server = createServer().listen(endpoint)
  let peer
  const hooks = new Map()
  const entries = [{ id: 'old', type: 'model_change', model: 'local/beta' }]
  let listener
  const sessionManager = {
    getSessionId: () => 'root', getSessionFile: () => undefined,
    getEntriesView: () => entries,
  }
  const session = {
    sessionManager, agent: coreMode === 'wrong-agent-class' ? { isPaused: false } : new coreFixture.Agent(),
    model: a, level: 'high', isStreaming: true, isAborting: false,
    isCompacting: false, isBackgroundCompacting: false, isRetrying: false, isSessionTransitioning: false,
    settings: { rawValue: ({ segments }) => segments.join('.') === 'models.offline' ? session.offline : undefined },
    modelRegistry: { refreshSelectedModelMetadata: vi.fn(async model => model) },
    queue: ['next user message'], approvals: [], review: undefined,
    retryFallbackPrimary: () => undefined,
    configuredThinkingLevel: () => session.level,
    subscribe(fn) { listener = fn; return () => { listener = undefined } },
    startSwap(model) { session.model = model; listener({ type: 'model_changed' }) },
    commitSwap(fallback = false) {
      entries.push({ type: 'model_change', model: `${session.model.provider}/${session.model.id}`, resolvedModelIsFallback: fallback })
    },
    setModelTemporary: vi.fn(async (model, level, options) => {
      if (!options?.metadataResolved) model = await session.modelRegistry.refreshSelectedModelMetadata(model)
      session.startSwap(model)
      session.commitSwap()
    }),
  }
  const context = {
    mode: 'tui', agent: { kind: 'main', id: 'Main' }, sessionManager,
    isIdle: () => !session.isStreaming, hasPendingMessages: () => session.queue.length > 0,
    getPendingToolApprovals: () => session.approvals, getPendingPlanReview: () => session.review,
    models: { current: () => session.model, list: () => catalog, resolve: s => catalog.find(m => `${m.provider}/${m.id}` === s) },
  }
  const child = { ...session, model: basic, sessionManager: { ...sessionManager, getSessionId: () => 'child' } }
  const registry = new Map([['Main', { session }], ['child', { session: child }]])
  const pi = {
    pi: { VERSION: version, AgentRegistry: { global: () => registry } },
    on: (event, handler) => hooks.set(event, handler),
    getThinkingLevel: () => session.level,
    setThinkingLevel: vi.fn(level => { session.level = level }),
  }
  cleanup = async () => {
    hooks.get('session_shutdown')?.({}, context)
    peer?.destroy()
    await new Promise(resolve => server.close(resolve))
  }
  await once(server, 'listening')
  vi.resetModules()
  vi.stubEnv('OMP_DESKTOP_EFFORT_ENDPOINT', endpoint)
  vi.stubEnv('OMP_DESKTOP_EFFORT_TOKEN', token)
  const { default: activate } = await import('../src-tauri/resources/session-effort.ts')
  activate(pi)
  // Deterministically settle the optional host namespace import before the
  // controlled session_start; unlike the actual host, this is a fixture.
  await import('@oh-my-pi/pi-agent-core')
  await Promise.resolve()
  const connected = once(server, 'connection')
  hooks.get('session_start')({}, context)
  ;[peer] = await connected
  const replies = createInterface({ input: peer })[Symbol.asyncIterator]()
  let id = 0
  async function send(op = 'get', target) {
    const request = { id: ++id, op, target, token, deadline: Date.now() + (op === 'model' ? 12000 : 1000) }
    peer.write(JSON.stringify(request) + '\n')
    const reply = JSON.parse((await replies.next()).value)
    expect(reply.id).toBe(request.id)
    return reply
  }
  return { send, context, hooks, pi, session, child, registry, pauseGate: coreFixture.gate }
}

test('switches the main session despite stale history, subagent focus and queued input', async () => {
  const { send, context, hooks, session, child } = await openChannel()
  hooks.get('session_start')({}, { ...context, agent: { kind: 'sub', id: 'child' }, sessionManager: child.sessionManager })
  expect((await send()).state).toMatchObject({ modelId: 'alpha', canSet: true, canSetModel: true })
  expect(await send('model', change)).toMatchObject({ ok: true, state: { modelId: 'beta' } })
  expect(session.setModelTemporary).toHaveBeenCalledTimes(1)
  expect(child.model).toBe(basic)
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(false)
  expect(await send('set', { ...target, modelId: 'beta', level: 'medium' })).toMatchObject({ ok: true, state: { configuredLevel: 'medium' } })
  expect(session.queue).toEqual(['next user message'])
})

test('approval and plan review reject both mutations even when the last poll allowed them', async () => {
  const { send, pi, session } = await openChannel()
  for (const [key, pending] of [['review', { id: 'plan' }], ['approvals', [{ id: 'tool' }]]]) {
    expect((await send()).state.canSetModel).toBe(true)
    const previous = session[key]
    session[key] = pending
    expect((await send('model', change)).ok).toBe(false)
    expect((await send('set', { ...target, level: 'medium' })).ok).toBe(false)
    expect(session[key]).toBe(pending)
    session[key] = previous
  }
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test.each(['isCompacting', 'isBackgroundCompacting', 'isRetrying', 'isAborting', 'isSessionTransitioning'])('%s blocks writes before any extension event and releases them afterwards', async key => {
  const { send, session } = await openChannel()
  session[key] = true
  expect((await send()).state).toMatchObject({ canSet: false, canSetModel: false })
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(false)
  expect((await send('model', change)).ok).toBe(false)
  session[key] = false
  expect((await send('model', change)).ok).toBe(true)
})

test('fallback pre-append, fallback with no chain, and restoration are distinct from an old matching entry', async () => {
  const { send, session } = await openChannel()
  session.startSwap(b)
  const incoming = { ...target, modelId: 'beta' }
  expect((await send()).state).toMatchObject({ modelId: 'beta', canSet: false, canSetModel: false })
  expect((await send('set', { ...incoming, level: 'medium' })).ok).toBe(false)
  expect((await send('model', { ...incoming, nextProvider: 'local', nextModelId: 'alpha' })).ok).toBe(false)
  session.commitSwap(true)
  expect((await send()).state.canSet).toBe(false)
  // Deliberately reselecting the same routed model appends a receipt without
  // emitting model_changed. Background tabs can miss hundreds of events.
  session.commitSwap()
  for (let i = 0; i < 256; i++) session.sessionManager.getEntriesView().push({ type: 'message' })
  expect((await send()).state.canSet).toBe(true)
  session.startSwap(a)
  expect((await send()).state.canSet).toBe(false)
  session.commitSwap()
  expect((await send()).state.canSet).toBe(true)
  session.retryFallbackPrimary = () => b
  expect((await send()).state).toMatchObject({ canSet: false, canSetModel: false })
})

test('models with no fixed depths can switch; unknown targets and replaced owners cannot write', async () => {
  const { send, session, registry, child } = await openChannel()
  expect((await send('model', { ...change, nextModelId: 'bet' })).ok).toBe(false)
  expect((await send('model', { ...change, nextProvider: 'other', nextModelId: 'lite' })).state).toMatchObject({ canSet: false, canSetModel: true })
  registry.set('Main', { session: child })
  expect((await send('model', { ...change, provider: 'other', modelId: 'lite' })).ok).toBe(false)
  expect(session.setModelTemporary).toHaveBeenCalledTimes(1)
})

test('a delayed pick cannot mutate /new even before the runtime generation changes', async () => {
  const { send, session } = await openChannel()
  const started = Promise.withResolvers()
  const metadata = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
    started.resolve()
    return metadata.promise
  })
  const response = send('model', change)
  await started.promise
  session.sessionManager.getSessionId = () => 'new'
  metadata.resolve(b)
  expect((await response).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
  expect((await send()).state).toMatchObject({ sessionId: 'new', runtimeGeneration: 1, canSetModel: true })
})

test.each(['session_before_switch', 'session_before_branch', 'session_before_tree'])(
  '%s keeps post-publication model and effort records in the outgoing history', async event => {
    const { send, session, hooks, context } = await openChannel()
    const published = Promise.withResolvers()
    const reconcile = Promise.withResolvers()
    const outgoing = session.sessionManager.getEntriesView()
    const incoming = []
    session.setModelTemporary.mockImplementationOnce(async model => {
      session.startSwap(model)
      published.resolve()
      await reconcile.promise
      session.sessionManager.getEntriesView().push(
        { type: 'model_change', model: 'local/beta' },
        { type: 'thinking_level_change', level: 'medium' },
      )
    })
    const response = send('model', change)
    await published.promise
    const transition = (async () => {
      const decision = await hooks.get(event)({ reason: 'new' }, context)
      if (decision?.cancel) return false
      session.sessionManager.getEntriesView = () => incoming
      session.sessionManager.getSessionId = () => 'new'
      session.model = a
      hooks.get('session_switch')({ reason: 'new' }, context)
      return true
    })()
    // Let an unguarded hook finish before the setter appends its two rows.
    await new Promise(resolve => setImmediate(resolve))
    reconcile.resolve()
    expect(await transition).toBe(true)
    expect((await response).ok).toBe(false)
    expect(outgoing.slice(-2)).toEqual([
      { type: 'model_change', model: 'local/beta' },
      { type: 'thinking_level_change', level: 'medium' },
    ])
    expect(incoming).toEqual([])
    expect((await send()).state).toMatchObject({ sessionId: 'new', modelId: 'alpha', canSet: true, canSetModel: true })
  },
)

async function pendingSelection(channel) {
  const { session, context, hooks, send } = channel
  const published = Promise.withResolvers()
  const reconcile = Promise.withResolvers()
  session.isStreaming = false
  session.setModelTemporary.mockImplementationOnce(async model => {
    session.startSwap(model)
    published.resolve()
    await reconcile.promise
    session.commitSwap()
    session.sessionManager.getEntriesView().push({ type: 'thinking_level_change', level: 'medium' })
  })
  const response = send('model', change)
  await published.promise
  const input = text => hooks.get('input')({ source: 'interactive', text }, context)
  return { response, reconcile, input }
}

test.each(['/clear', '/clear:'])('%s keeps delayed writes before the in-place reset', async text => {
  const channel = await openChannel()
  const { session, context, hooks, send } = channel
  session.settings.rawValue = setting => setting.segments.join('.') === 'input.bareSlashCommands'
  const entries = session.sessionManager.getEntriesView()
  const { response, reconcile, input } = await pendingSelection(channel)
  const reset = (async () => {
    if ((await input(text))?.handled) return false
    entries.push({ type: 'reset_boundary' })
    hooks.get('session_clear')({}, context)
    return true
  })()
  await new Promise(resolve => setImmediate(resolve))
  reconcile.resolve()
  expect(await reset).toBe(true)
  expect((await response).ok).toBe(false)
  expect(entries.slice(-3)).toEqual([
    { type: 'model_change', model: 'local/beta', resolvedModelIsFallback: false },
    { type: 'thinking_level_change', level: 'medium' },
    { type: 'reset_boundary' },
  ])
  expect((await send()).state).toMatchObject({ sessionId: 'root', modelId: 'beta', canSet: true, canSetModel: true })
})

test.each([false, true])('/clear bars fresh writes while the next input handler waits (drain: %s)', async drain => {
  const channel = await openChannel()
  const { hooks, context, session, send, pi } = channel
  session.isStreaming = false
  const first = drain ? await pendingSelection(channel) : null
  const nextHandler = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const entries = session.sessionManager.getEntriesView()
  const dispatch = (async () => {
    const result = await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)
    nextHandler.resolve(result)
    await proceed.promise
    entries.push({ type: 'reset_boundary' })
    hooks.get('session_clear')({}, context)
  })()
  if (first) {
    first.reconcile.resolve()
    expect((await first.response).ok).toBe(false)
  }
  expect(await nextHandler.promise).toBeUndefined()
  hooks.get('agent_start')({}, context)
  const { state } = await send()
  const current = { ...target, runtimeGeneration: state.runtimeGeneration, modelId: state.modelId }
  const requested = { ...current, nextProvider: 'local', nextModelId: drain ? 'alpha' : 'beta' }
  const setter = Promise.withResolvers()
  const started = Promise.withResolvers()
  session.setModelTemporary.mockImplementationOnce(async model => {
    session.startSwap(model)
    started.resolve()
    await setter.promise
    session.commitSwap()
    entries.push({ type: 'thinking_level_change', level: 'medium' })
  })
  const effort = await send('set', { ...current, level: 'medium' })
  const selection = send('model', requested)
  await Promise.race([started.promise, selection])
  proceed.resolve()
  await dispatch
  setter.resolve()
  expect((await selection).ok).toBe(false)
  expect(entries.at(-1)).toEqual({ type: 'reset_boundary' })
  expect(effort.ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
  expect(session.setModelTemporary).toHaveBeenCalledTimes(drain ? 1 : 0)
  expect(state).toMatchObject({ canSet: true, canSetModel: false })
  expect((await send()).state).toMatchObject({ modelId: current.modelId, canSet: true, canSetModel: true })
})

test.each(['isCompacting', 'isBackgroundCompacting'])('/clear during %s cannot queue a reset behind later input', async flag => {
  const { hooks, context, session, send } = await openChannel()
  context.ui = { notify: vi.fn() }
  session.isStreaming = false
  session[flag] = true
  const input = text => hooks.get('input')({ source: 'interactive', text }, context)
  const clear = await input('/clear')
  expect(clear).toEqual({ handled: true })
  expect(context.ui.notify).toHaveBeenCalledWith(expect.stringMatching(/compaction.*retrying \/clear/i), 'warning')
  expect(await input('keep this message')).toBeUndefined()
  session[flag] = false
  const { state } = await send()
  expect(state).toMatchObject({ canSet: true, canSetModel: true })
  expect((await send('model', { ...change, runtimeGeneration: state.runtimeGeneration })).ok).toBe(true)
  expect(session.model).toBe(b)
})

test('compaction starting during a model drain vetoes the waiting /clear', async () => {
  const channel = await openChannel()
  const { session, context, send } = channel
  context.ui = { notify: vi.fn() }
  const { response, reconcile, input } = await pendingSelection(channel)
  const clearing = input('/clear')
  session.isCompacting = true
  reconcile.resolve()
  expect(await clearing).toEqual({ handled: true })
  expect(context.ui.notify).toHaveBeenCalledWith(expect.stringMatching(/compaction/i), 'warning')
  expect((await response).ok).toBe(false)
  session.isCompacting = false
  expect((await send()).state).toMatchObject({ modelId: 'beta', canSetModel: true, canSet: true })
})

test('a second /clear cannot replace the first gate or run after its session_clear', async () => {
  const { hooks, context, session, send } = await openChannel()
  context.ui = { notify: vi.fn() }
  session.isStreaming = false
  const input = text => hooks.get('input')({ source: 'interactive', text }, context)
  expect(await input('/clear')).toBeUndefined()
  const before = (await send()).state
  expect(await input('/clear:')).toEqual({ handled: true })
  expect(context.ui.notify).toHaveBeenCalledWith(expect.stringMatching(/previous \/clear/i), 'warning')
  session.isSessionTransitioning = true
  expect(await input('keep this message')).toBeUndefined()
  expect(await input('/clear')).toEqual({ handled: true })
  session.isSessionTransitioning = false
  const blocked = (await send()).state
  expect(blocked).toMatchObject({ runtimeGeneration: before.runtimeGeneration, canSet: true, canSetModel: false })
  expect((await send('model', { ...change, runtimeGeneration: blocked.runtimeGeneration })).ok).toBe(false)
  expect((await send('set', { ...target, runtimeGeneration: blocked.runtimeGeneration, level: 'medium' })).ok).toBe(true)
  hooks.get('session_clear')({}, context)
  const current = (await send()).state
  expect((await send('set', { ...target, runtimeGeneration: current.runtimeGeneration, level: 'medium' })).ok).toBe(true)
  expect(session.level).toBe('medium')
})

test.each([
  [' clear', false], // message with a leading space
  ['clear', false], // before the first stream or transcript entry
  ['CLEAR', true],  // first stream, still no transcript entry
])('ambiguous %j is not sent or mistaken for a pending reset (streaming: %s)', async (raw, streaming) => {
  const { hooks, context, session, send } = await openChannel()
  context.ui = { notify: vi.fn() }
  session.isStreaming = streaming
  session.messages = []
  session.settings.rawValue = setting => setting.segments.join('.') === 'input.bareSlashCommands'
  const input = hooks.get('input')
  // Match the TUI contract: the original string is not exposed to extensions.
  const event = { source: 'interactive', text: raw.trim() }
  expect(await input(event, context)).toEqual({ handled: true })
  expect(await input(event, context)).toEqual({ handled: true })
  expect(context.ui.notify).toHaveBeenCalledWith(expect.stringMatching(/not sent.*\/clear/i), 'warning')
  expect((await send()).state).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
  expect((await send('model', change)).ok).toBe(true)
  expect(session.model).toBe(b)
})

test('bare command restriction preserves unambiguous messages and never releases an explicit reset', async () => {
  const { hooks, context, session, send } = await openChannel()
  context.ui = { notify: vi.fn() }
  const input = (text, images) => hooks.get('input')({ source: 'interactive', text, images }, context)
  expect(await input('clear')).toBeUndefined()
  session.settings.rawValue = setting => setting.segments.join('.') === 'input.bareSlashCommands'
  expect(await input('clear', [{ type: 'image' }])).toBeUndefined()
  expect(await input('clear the draft')).toBeUndefined()
  expect(await input('/clear')).toBeUndefined()
  expect(await input('clear')).toEqual({ handled: true })
  expect((await send()).state).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
  hooks.get('session_clear')({}, context)
  expect((await send()).state).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
})

test('after late compaction a fresh fixed effort can settle before reset; an async model write still cannot start', async () => {
  const { hooks, context, session, send, pi } = await openChannel()
  session.isStreaming = false
  const input = text => hooks.get('input')({ source: 'interactive', text }, context)
  const entries = session.sessionManager.getEntriesView()
  expect(await input('/clear')).toBeUndefined()
  session.isCompacting = true // a later input handler starts compaction
  await input('during compaction')
  session.isCompacting = false // OMP has not yet resumed the waiting reset
  await input('/effort')
  const { state } = await send()
  const binding = { ...target, runtimeGeneration: state.runtimeGeneration }
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  session.setModelTemporary.mockImplementationOnce(async model => {
    session.startSwap(model)
    started.resolve()
    await finish.promise
    session.commitSwap()
    entries.push({ type: 'thinking_level_change', level: 'medium' })
  })
  const effort = await send('set', { ...binding, level: 'medium' })
  const selection = send('model', { ...change, ...binding })
  await Promise.race([started.promise, selection])
  entries.push({ type: 'reset_boundary' })
  hooks.get('session_clear')({}, context)
  finish.resolve()
  expect((await selection).ok).toBe(false)
  expect(entries.at(-1)).toEqual({ type: 'reset_boundary' })
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(effort.ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
  expect(state).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
  const recovered = (await send()).state
  expect(recovered).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
  expect((await send('set', { ...binding, level: 'medium' })).ok).toBe(false)
  expect((await send('set', { ...binding, runtimeGeneration: recovered.runtimeGeneration, level: 'medium' })).ok).toBe(true)
})

test('a consumed /clear leaves the terminal usable but no later input proves cancellation', async () => {
  const { hooks, context, send, session, child } = await openChannel()
  const input = hooks.get('input')
  const event = { source: 'interactive', text: '/clear' }
  await input(event, context) // a later handler consumes it without session_clear
  await input({ source: 'extension', text: 'background' }, context)
  await input({ ...event, text: 'other' }, { ...context, sessionManager: child.sessionManager })
  hooks.get('session_clear')({}, { ...context, sessionManager: child.sessionManager })
  for (const text of ['/switch', '/effort', 'next message']) {
    expect(await input({ ...event, text }, context)).toBeUndefined()
    hooks.get('agent_start')({}, context)
    const { state } = await send()
    expect(state).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
    expect((await send('model', { ...change, runtimeGeneration: state.runtimeGeneration })).ok).toBe(false)
  }
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
})

test('ordinary input is not held or consumed by a pending model switch', async () => {
  const channel = await openChannel()
  const { response, reconcile, input } = await pendingSelection(channel)
  try {
    for (const text of ['clear', '/clear my draft', '/clearance', 'please /clear']) {
      expect(await input(text)).toBeUndefined()
    }
  } finally {
    reconcile.resolve()
  }
  expect((await response).ok).toBe(true)
})

test.each(['timeout', 'different session'])('/clear is not dispatched after %s', async reason => {
  const channel = await openChannel()
  const { context, session, send } = channel
  context.ui = { notify: vi.fn() }
  const { response, reconcile, input } = await pendingSelection(channel)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const decision = input('/clear')
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(29000)
    else {
      session.sessionManager.getSessionId = () => 'new'
      reconcile.resolve()
    }
    expect(await decision).toEqual({ handled: true })
    expect(context.ui.notify).toHaveBeenCalledWith(expect.stringContaining('/clear'), 'warning')
  } finally {
    vi.useRealTimers()
    reconcile.resolve()
  }
  expect((await response).ok).toBe(false)
  expect((await send()).state.canSetModel).toBe(true)
})

test('/clear invalidates a probe without waiting for metadata', async () => {
  const { hooks, context, session, send } = await openChannel()
  const started = Promise.withResolvers()
  const metadata = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
    started.resolve()
    return metadata.promise
  })
  const response = send('model', change)
  await started.promise
  expect(await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)).toBeUndefined()
  metadata.resolve(b)
  expect((await response).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
})

test.each(['north', 'west'])('B@north receipt requires the actual final route, not just B (%s)', async finalRoute => {
  const { session, context, send } = await openChannel()
  const routed = pin => ({ ...b, provider: 'openrouter', compat: { openRouterRouting: { only: [pin] } } })
  const north = routed('north')
  context.models.list = () => [a, north]
  const entries = session.sessionManager.getEntriesView()
  session.setModelTemporary.mockImplementationOnce(async model => {
    session.startSwap(model)
    entries.push({ type: 'model_change', model: 'openrouter/beta@north' })
    if (finalRoute !== 'north') {
      session.startSwap(routed(finalRoute))
      entries.push({ type: 'model_change', model: 'openrouter/beta@west' })
    }
  })
  const reply = await send('model', { ...change, nextProvider: 'openrouter' })
  expect(reply.ok).toBe(finalRoute === 'north')
  if (!reply.ok) expect(reply.state).toBeNull()
  expect(session.model.compat.openRouterRouting.only).toEqual([finalRoute])
  expect(session.setModelTemporary).toHaveBeenCalledTimes(1)
  expect((await send()).state).toMatchObject({ provider: 'openrouter', modelId: 'beta', canSetModel: true, canSet: true })
})

test('a stuck setter cancels /new before the host timeout; completion restores control', async () => {
  const { send, session, hooks, context } = await openChannel()
  const published = Promise.withResolvers()
  const reconcile = Promise.withResolvers()
  session.setModelTemporary.mockImplementationOnce(async model => {
    session.startSwap(model)
    published.resolve()
    await reconcile.promise
    session.commitSwap()
  })
  const response = send('model', change)
  await published.promise
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const transition = hooks.get('session_before_switch')({ reason: 'new' }, context)
    await vi.advanceTimersByTimeAsync(29000)
    expect(await transition).toEqual({ cancel: true })
  } finally {
    vi.useRealTimers()
    reconcile.resolve()
  }
  expect((await response).ok).toBe(false)
  expect((await send()).state).toMatchObject({ sessionId: 'root', modelId: 'beta', canSet: true, canSetModel: true })
})

test('a newer A → C → A selection supersedes a pending A → B metadata probe', async () => {
  const { send, session } = await openChannel()
  const started = Promise.withResolvers()
  const metadata = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
    started.resolve()
    return metadata.promise
  })
  const response = send('model', change)
  await started.promise
  session.startSwap(basic)
  session.commitSwap()
  session.startSwap(a)
  session.commitSwap()
  metadata.resolve(b)
  expect((await response).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
})

test('background A → B receipt followed by C → B rollback requires no intervening poll', async () => {
  const { session, send } = await openChannel()
  session.startSwap(b)
  session.commitSwap()
  session.startSwap(basic)
  session.startSwap(b)
  const current = { ...target, modelId: 'beta' }
  expect((await send()).state).toMatchObject({ modelId: 'beta', canSet: true, canSetModel: true })
  expect((await send('set', { ...current, level: 'medium' })).ok).toBe(true)
  expect((await send('model', { ...current, nextProvider: 'local', nextModelId: 'alpha' })).ok).toBe(true)
})

test.each([
  [{ ...b, provider: 'openrouter', compat: { openRouterRouting: { only: ['north'] } } }, 'openrouter/beta@north'],
  [{ ...b, provider: 'vercel-ai-gateway', compat: { vercelGatewayRouting: { only: ['west'] } } }, 'vercel-ai-gateway/beta@west'],
  [{ ...b, provider: 'alias', baseUrl: 'https://openrouter.ai/api', compat: { openRouterRouting: { only: ['east'] } } }, 'alias/beta@east'],
  [{ ...b, id: 'beta@literal' }, 'local/beta@literal'],
])('only an exact routed receipt unlocks both controls for %s', async (model, selector) => {
  const { session, send } = await openChannel()
  const entries = session.sessionManager.getEntriesView()
  session.startSwap(model)
  entries.push({ type: 'model_change', model: selector.split('@')[0] + '@wrong' })
  expect((await send()).state).toMatchObject({ canSet: false, canSetModel: false })
  entries.push({ type: 'model_change', model: selector })
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
  expect((await send('set', { ...target, provider: model.provider, modelId: model.id, level: 'medium' })).ok).toBe(true)
  session.startSwap(basic)
  session.startSwap(model)
  expect((await send()).state.canSetModel).toBe(true)
})

test('offline never substitutes a matching local id for another provider, even after discovery', async () => {
  const { send, session } = await openChannel()
  const other = { ...change, nextProvider: 'other' }
  session.offline = true
  expect((await send('model', other)).ok).toBe(false)
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
  session.offline = false
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(async model => {
    session.offline = true
    return model
  })
  expect((await send('model', other)).ok).toBe(false)
  session.offline = false
  session.modelRegistry.refreshSelectedModelMetadata.mockResolvedValueOnce(b)
  expect((await send('model', other)).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
  expect((await send('model', other)).state).toMatchObject({ provider: 'other', modelId: 'beta' })
  expect(session.model).toBe(twin)
})

test('unsupported commit semantics disable only the model picker', async () => {
  const { send, pi, session } = await openChannel()
  pi.pi.VERSION = '19.9.0'
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: false })
  expect((await send('model', change)).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(true)
})

test.each([true, false])('cancelled fallback restores both controls without a receipt (polled: %s)', async polled => {
  const { send, session } = await openChannel()
  session.startSwap(b)
  if (polled) expect((await send()).state.canSetModel).toBe(false)
  session.startSwap(a)
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(true)
  expect((await send('model', change)).ok).toBe(true)
})

test('a committed intermediate swap or a lookalike model is not a rollback', async () => {
  const { send, session } = await openChannel()
  session.startSwap(b)
  session.startSwap({ ...a })
  expect((await send()).state.canSetModel).toBe(false)
  session.startSwap(b)
  session.commitSwap(true)
  session.startSwap(a)
  expect((await send()).state.canSetModel).toBe(false)
  session.commitSwap()
  expect((await send()).state.canSetModel).toBe(true)
})

test('compaction after publication does not turn a confirmed model change into an error', async () => {
  const { send, session } = await openChannel()
  session.setModelTemporary.mockImplementationOnce(async model => {
    session.startSwap(model)
    session.commitSwap()
    session.isCompacting = true
  })
  expect(await send('model', change)).toMatchObject({ ok: true, state: { modelId: 'beta', canSet: false, canSetModel: false } })
  expect((await send('model', { ...change, modelId: 'beta', nextModelId: 'alpha' })).ok).toBe(false)
  session.isCompacting = false
  expect((await send()).state.canSetModel).toBe(true)
})

test('rejects a lying result and a late change from a previous generation, without replay', async () => {
  const { send, session, hooks, context } = await openChannel()
  session.setModelTemporary.mockResolvedValueOnce({ model: 'local/beta' })
  expect((await send('model', change)).ok).toBe(false)
  session.setModelTemporary.mockImplementationOnce(async () => {
    session.model = b
    hooks.get('session_clear')({}, context)
    return { model: 'local/beta' }
  })
  expect((await send('model', change)).ok).toBe(false)
  expect((await send('model', { ...change, modelId: 'beta', nextModelId: 'alpha' })).ok).toBe(false)
  expect(session.setModelTemporary).toHaveBeenCalledTimes(2)
})

test('fresh effort survives ambiguous clear; no late record for old generation or replaced owner', async () => {
  const { hooks, context, session, send, pi, child, registry } = await openChannel()
  const input = s => hooks.get('input')({ source: 'interactive', text: s }, context)
  const rows = session.sessionManager.getEntriesView()
  const queue = [...session.queue]
  context.ui = { notify: vi.fn() }
  pi.setThinkingLevel.mockImplementation(level => {
    session.level = level
    rows.push({ type: 'thinking_level_change', level })
  })
  const before = (await send()).state
  expect(await input('/clear')).toBeUndefined()
  // Native /clear has not called resetSessionContext yet. Compaction may end
  // before the waiting command resumes, or a later extension may consume it.
  session.isCompacting = true
  const p = (await send()).state
  expect(p.canSet).toBe(false)
  expect((await send('set', { ...p, level: 'medium' })).ok).toBe(false)
  session.isCompacting = false
  expect(await input('user text unaffected')).toBeUndefined()
  const fresh = (await send()).state
  expect(fresh).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
  expect((await send('set', { ...before, level: 'medium' })).ok).toBe(false)
  expect((await send('set', { ...fresh, level: 'medium' })).state).toMatchObject({ configuredLevel: 'medium', effectiveLevel: 'medium' })
  // Stock sets isSessionTransitioning immediately on requesting the native
  // operation, even BEFORE its body is scheduled, and through post-clear hooks.
  session.isSessionTransitioning = true
  expect((await send('set', { ...fresh, level: 'high' })).ok).toBe(false)
  rows.push({ type: 'reset_boundary' })
  hooks.get('session_clear')({}, context)
  expect((await send('set', { ...fresh, level: 'high' })).ok).toBe(false)
  session.isSessionTransitioning = false
  expect((await send('set', { ...fresh, level: 'high' })).ok).toBe(false)
  const freshAfter = (await send()).state
  expect(freshAfter.runtimeGeneration).toBeGreaterThan(fresh.runtimeGeneration)
  expect(rows.slice(-2)).toEqual([{type:'thinking_level_change', level:'medium'}, {type:'reset_boundary'}])
  expect(pi.setThinkingLevel).toHaveBeenCalledTimes(1)
  expect(session.queue).toEqual(queue)
  registry.set('Main', { session: child })
  expect((await send('set', { ...freshAfter, level: 'high' })).ok).toBe(false)
  expect(pi.setThinkingLevel).toHaveBeenCalledTimes(1)
})

test('an unfinished model commit excludes an effort write, even on the post-admission binding', async () => {
  const channel = await openChannel()
  const { session, context, send, pi } = channel
  context.ui = { notify: vi.fn() }
  // Inspect concurrent GET/SET with the direct runtime harness. Actual Rust
  // serializes requests, but capability checks must also guard a late callback.
  session.startSwap(b)
  const unsettled = (await send()).state
  expect(unsettled).toMatchObject({ canSet: false, canSetModel: false })
  expect((await send('set', { ...unsettled, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  session.commitSwap()
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
})

test.each(['veto-switch', 'veto-branch', 'veto-tree', 'same-file', 'rollback'])(
  'native handoff %s returns controls without submitting a prompt or replaying a write', async kind => {
    const { send, context, hooks, pi, session } = await openChannel()
    const manager = session.sessionManager
    let path = '/fixture/root.jsonl', id = 'root'
    manager.getSessionId = () => id
    manager.getSessionFile = () => path
    manager.getLeafId = () => null
    manager.getLeafEntry = () => undefined
    const landed = Promise.withResolvers()
    session.waitForSessionTransition = () => landed.promise
    const original = (await send()).state
    session.isSessionTransitioning = true
    const prefix = kind.startsWith('veto-') ? kind.slice(5) : 'switch'
    await hooks.get('session_before_' + prefix)({ reason: 'resume' }, context)
    if (!kind.startsWith('veto-')) {
      if (kind === 'rollback') { id = 'other'; path = '/fixture/other.jsonl' }
      hooks.get('session_switch')({ reason: 'resume' }, context)
      if (kind === 'rollback') session.startSwap(b)
    }
    expect((await send()).state?.canSet).not.toBe(true)
    if (kind === 'rollback') { session.startSwap(a); id = 'root'; path = '/fixture/root.jsonl' }
    session.level = 'medium'
    session.isSessionTransitioning = false
    landed.resolve()
    await landed.promise
    const after = (await send()).state
    expect(after).toMatchObject({ canSet: true, canSetModel: true, sessionId: 'root', sessionPath: '/fixture/root.jsonl', configuredLevel: 'medium' })
    expect(after.runtimeGeneration).toBeGreaterThan(original.runtimeGeneration)
    expect(await send('set', { ...target, sessionPath: original.sessionPath, level: 'medium' })).toMatchObject({ ok: false })
    expect(pi.setThinkingLevel).not.toHaveBeenCalled()
    expect(session.setModelTemporary).not.toHaveBeenCalled()
    expect(session.queue).toEqual(['next user message'])
    const pick = { ...original, runtimeGeneration: after.runtimeGeneration, level: 'high' }
    expect(await send('set', pick)).toMatchObject({ ok: true, state: { configuredLevel: 'high' } })
    expect(pi.setThinkingLevel).toHaveBeenCalledTimes(1)
  },
)

test.each(['replacement', 'unknown-runtime', 'unobserved', 'stale-wait', 'unresolved-model', 'lookalike', 'wrong-file', 'rejected-wait', 'clear-pending'])(
  'native handoff recovery cannot grant an unverified capability: %s', async fault => {
    const { send, context, hooks, session, registry, pi } = await openChannel()
    const first = Promise.withResolvers(), second = Promise.withResolvers()
    let wait = first
    session.waitForSessionTransition = () => wait.promise
    if (fault === 'unknown-runtime') pi.pi.VERSION = '19.8.15'
    if (fault === 'clear-pending') await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)
    const clearCapabilities = fault === 'clear-pending' ? (await send()).state : null
    if (fault === 'unresolved-model') session.startSwap(b)
    session.isSessionTransitioning = fault !== 'unobserved'
    await hooks.get('session_before_switch')({ reason: 'resume' }, context)
    if (fault === 'replacement') registry.set('Main', { session: { ...session } })
    if (fault === 'lookalike') session.startSwap({ ...a })
    if (fault === 'wrong-file') session.sessionManager.getSessionFile = () => '/fixture/other.jsonl'
    if (fault === 'stale-wait') {
      wait = second
      await hooks.get('session_before_tree')({}, context)
    }
    session.isSessionTransitioning = false
    if (fault === 'rejected-wait') {
      first.promise.catch(() => {})
      first.reject(new Error('synthetic wait failed'))
    } else first.resolve()
    await first.promise.catch(() => {})
    const state = (await send()).state
    if (clearCapabilities) {
      expect(state).toMatchObject({ clearPending: true, canSet: clearCapabilities.canSet, canSetModel: clearCapabilities.canSetModel })
    } else {
      expect(state?.canSet).not.toBe(true)
      expect(state?.canSetModel).not.toBe(true)
    }
    second.resolve()
    expect(pi.setThinkingLevel).not.toHaveBeenCalled()
    expect(session.setModelTemporary).not.toHaveBeenCalled()
  },
)

test('a different-file resume still needs its activation proof after the native queue settles', async () => {
  const { send, context, hooks, session } = await openChannel()
  const manager = session.sessionManager
  let id = 'root', leaf
  manager.getSessionId = () => id
  manager.getSessionFile = () => '/fixture/' + id + '.jsonl'
  manager.getLeafId = () => leaf?.id ?? null
  manager.getLeafEntry = () => leaf
  const landed = Promise.withResolvers()
  session.waitForSessionTransition = () => landed.promise
  session.isSessionTransitioning = true
  await hooks.get('session_before_switch')({ reason: 'resume' }, context)
  id = 'incoming'
  hooks.get('session_switch')({ reason: 'resume' }, context)
  hooks.get('agent_start')({}, context)
  expect((await send()).state).toBeNull()
  session.isSessionTransitioning = false
  landed.resolve()
  await landed.promise
  expect((await send()).state).toBeNull()
  leaf = { id: 'landed', type: 'custom', customType: 'session_activation', parentId: null }
  expect((await send()).state).toMatchObject({ sessionId: 'incoming', canSet: true, canSetModel: true })
})

test.each(['veto-switch', 'veto-branch', 'veto-tree', 'same-file', 'rollback'])(
  'unconfirmed /clear survives native handoff %s, restoring only a fresh fixed-effort binding', async kind => {
    const { send, context, hooks, pi, session } = await openChannel()
    const manager = session.sessionManager
    let path = '/fixture/root.jsonl', id = 'root'
    manager.getSessionId = () => id
    manager.getSessionFile = () => path
    manager.getLeafId = () => null
    manager.getLeafEntry = () => undefined
    context.ui = { notify: vi.fn() }
    const input = text => hooks.get('input')({ source: 'interactive', text }, context)
    const rows = manager.getEntriesView()
    const queue = [...session.queue]
    pi.setThinkingLevel.mockImplementation(level => {
      session.level = level
      rows.push({ type: 'thinking_level_change', level })
    })
    const start = (await send()).state
    expect(await input('/clear')).toBeUndefined()
    const admitted = (await send()).state
    expect(admitted).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
    expect(admitted.runtimeGeneration).toBeGreaterThan(start.runtimeGeneration)

    const drain = Promise.withResolvers()
    session.waitForSessionTransition = vi.fn(() => drain.promise)
    session.isSessionTransitioning = true
    const prefix = kind.startsWith('veto-') ? kind.slice(5) : 'switch'
    await hooks.get('session_before_' + prefix)({ reason: 'resume' }, context)
    if (!kind.startsWith('veto-')) {
      if (kind === 'rollback') { id = 'other'; path = '/fixture/other.jsonl' }
      hooks.get('session_switch')({ reason: 'resume' }, context)
      if (kind === 'rollback') session.startSwap(b)
    }
    const inHandoff = (await send()).state
    expect(inHandoff?.canSet).not.toBe(true)
    expect(inHandoff?.canSetModel).not.toBe(true)
    expect((await send('set', { ...admitted, level: 'medium' })).ok).toBe(false)
    expect((await send('model', { ...admitted, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(false)
    if (kind === 'rollback') { session.startSwap(a); id = 'root'; path = '/fixture/root.jsonl' }
    session.level = 'medium'
    session.isSessionTransitioning = false
    drain.resolve()
    await drain.promise
    const fresh = (await send()).state
    expect(fresh).toMatchObject({
      sessionId: 'root', sessionPath: '/fixture/root.jsonl', configuredLevel: 'medium',
      clearPending: true, canSet: true, canSetModel: false,
    })
    expect(fresh.runtimeGeneration).toBeGreaterThan(admitted.runtimeGeneration)
    if (inHandoff) expect(fresh.runtimeGeneration).toBeGreaterThan(inHandoff.runtimeGeneration)
    expect(session.waitForSessionTransition).toHaveBeenCalledOnce()
    expect(pi.setThinkingLevel).not.toHaveBeenCalled()
    expect(session.setModelTemporary).not.toHaveBeenCalled()
    expect(session.queue).toEqual(queue)
    for (const old of [start, admitted, ...(inHandoff ? [inHandoff] : [])]) {
      expect((await send('set', { ...old, level: 'high' })).ok).toBe(false)
      expect((await send('model', { ...old, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(false)
    }
    expect((await send('model', { ...fresh, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(false)
    expect((await send('set', { ...fresh, level: 'high' })).state).toMatchObject({ configuredLevel: 'high', clearPending: true, canSet: true, canSetModel: false })
    expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
    expect(session.setModelTemporary).not.toHaveBeenCalled()
    // Ordinary input still uses its native path. It neither needs to be sent
    // to restore controls nor proves that the original /clear is canceled.
    expect(await input('user text unaffected')).toBeUndefined()
    expect(session.queue).toEqual(queue)

    // If the original asynchronous /clear finally reaches its real reset,
    // a newly captured generation cannot authorize a late model/effort write
    // while the native transition is active. Only subsequent fresh proof works.
    session.isStreaming = false
    session.isSessionTransitioning = true
    expect((await send('set', { ...fresh, level: 'medium' })).ok).toBe(false)
    rows.push({ type: 'reset_boundary' })
    hooks.get('session_clear')({}, context)
    expect((await send()).state).toMatchObject({ clearPending: false, canSet: false, canSetModel: false })
    expect((await send('set', { ...fresh, level: 'medium' })).ok).toBe(false)
    session.isSessionTransitioning = false
    const reset = (await send()).state
    expect(reset).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
    expect(reset.runtimeGeneration).toBeGreaterThan(fresh.runtimeGeneration)
    expect((await send('set', { ...fresh, level: 'medium' })).ok).toBe(false)
    expect((await send('model', { ...fresh, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(false)
    expect(rows.slice(-2)).toEqual([
      { type: 'thinking_level_change', level: 'high' }, { type: 'reset_boundary' },
    ])
    expect((await send('set', { ...reset, level: 'medium' })).ok).toBe(true)
    expect((await send('model', { ...reset, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(true)
    expect(pi.setThinkingLevel).toHaveBeenCalledTimes(2)
    expect(session.setModelTemporary).toHaveBeenCalledOnce()
  },
)

test('native readback does not forgive a pending clear on an unknown OMP version', async () => {
  const { send, context, hooks, pi, session } = await openChannel({ version: '19.8.15' })
  expect(await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)).toBeUndefined()
  const pending = (await send()).state
  expect(pending).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })
  session.waitForSessionTransition = vi.fn(async () => {})
  session.isSessionTransitioning = true
  await hooks.get('session_before_switch')({ reason: 'resume' }, context)
  session.isSessionTransitioning = false
  expect(session.waitForSessionTransition).not.toHaveBeenCalled()
  const after = (await send()).state
  expect(after).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })
  expect((await send('set', { ...after, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
})


test('a process-wide project move freeze cannot partly mutate fixed effort after a pending clear', async () => {
  const { hooks, context, send, session, pi, pauseGate } = await openChannel()
  const rows = session.sessionManager.getEntriesView()
  session.isStreaming = false
  let frozen = false
  // Like ModelControls.setThinkingLevel -> #recordEntry: live state changes
  // first and a frozen session journal refuses the subsequent append.
  pi.setThinkingLevel.mockImplementation(level => {
    session.level = level
    if (frozen) throw new Error('Writer is frozen for a project move')
    rows.push({ type: 'thinking_level_change', level })
  })
  expect(await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)).toBeUndefined()
  const admitted = (await send()).state
  expect(admitted).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })

  // Stock live-project-move holds agentPauseGate before freezing or accepting
  // new input, and keeps it held until writers thaw. A reset requested during
  // this move waits outside #beginSessionTransition.
  const release = pauseGate.hold()
  frozen = true
  expect(session.agent.isPaused).toBe(false)
  expect(session.isSessionTransitioning).toBe(false)
  const frozenState = (await send()).state
  const refused = await send('set', { ...admitted, level: 'medium' })
  expect(refused.ok).toBe(false)
  expect(session.level).toBe('high')
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(rows).toEqual([{ id: 'old', type: 'model_change', model: 'local/beta' }])
  expect(frozenState).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })

  frozen = false
  release()
  const thawed = (await send()).state
  expect(thawed).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
  expect((await send('set', { ...thawed, level: 'medium' })).state).toMatchObject({
    effectiveLevel: 'medium', configuredLevel: 'medium',
  })
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
  expect(rows.at(-1)).toEqual({ type: 'thinking_level_change', level: 'medium' })
  expect((await send('model', { ...thawed, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
})

test.each(['missing-export', 'throwing-export', 'wrong-agent-class', 'wrong-gate-class', 'non-boolean'])(
  'unverified agent-core namespace %s retains the pending-clear fence', async coreMode => {
    const { hooks, context, session, send, pi } = await openChannel({ coreMode })
    expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
    await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)
    const held = (await send()).state
    expect((await send('set', { ...held, level: 'medium' })).ok).toBe(false)
    expect(held).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })
    expect(session.level).toBe('high')
    expect(pi.setThinkingLevel).not.toHaveBeenCalled()
    expect(session.setModelTemporary).not.toHaveBeenCalled()
    hooks.get('session_clear')({}, context)
    expect((await send()).state).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
  },
)

test('a known process-wide pause refuses both setters without a pending clear and rechecks after metadata', async () => {
  const { send, pi, session, pauseGate } = await openChannel()
  const original = (await send()).state
  const started = Promise.withResolvers()
  const metadata = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
    started.resolve()
    return metadata.promise
  })
  const response = send('model', change)
  await started.promise
  const release = pauseGate.hold()
  metadata.resolve(b)
  expect((await response).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send()).state).toMatchObject({ canSet: false, canSetModel: false })
  expect((await send('set', { ...original, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  release()
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
  expect((await send('model', change)).ok).toBe(true)
})


test('fixed effort rechecks a verified pause immediately before the synchronous setter', async () => {
  const { send, session, pi, pauseGate } = await openChannel()
  const original = (await send()).state
  const getPaused = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(pauseGate), 'paused').get
  let release
  // Force a synchronous re-entrant hold after the fresh snapshot reads the
  // old value. An additional live admission check must reject the setter.
  Object.defineProperty(pauseGate, 'paused', {
    configurable: true,
    get() {
      const wasPaused = getPaused.call(pauseGate)
      release ??= pauseGate.hold()
      return wasPaused
    },
  })
  expect((await send('set', { ...original, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.level).toBe('high')
  expect(pauseGate.paused).toBe(true)
  delete pauseGate.paused
  release()
  const fresh = (await send()).state
  expect((await send('set', { ...fresh, level: 'medium' })).ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
})
