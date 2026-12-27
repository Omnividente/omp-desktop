import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { afterEach, expect, test, vi } from 'vitest'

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
async function openChannel() {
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
    sessionManager, model: a, level: 'high', isStreaming: true, isAborting: false,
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
    pi: { VERSION: '19.8.14', AgentRegistry: { global: () => registry } },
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
  return { send, context, hooks, pi, session, child, registry }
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
  expect(effort.ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.setModelTemporary).toHaveBeenCalledTimes(drain ? 1 : 0)
  expect(state).toMatchObject({ canSet: false, canSetModel: false })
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
  expect(blocked).toMatchObject({ runtimeGeneration: before.runtimeGeneration, canSet: false, canSetModel: false })
  expect((await send('model', { ...change, runtimeGeneration: blocked.runtimeGeneration })).ok).toBe(false)
  expect((await send('set', { ...target, runtimeGeneration: blocked.runtimeGeneration, level: 'medium' })).ok).toBe(false)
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
  expect((await send()).state).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })
  hooks.get('session_clear')({}, context)
  expect((await send()).state).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
})

test('compaction after /clear admission and later input cannot admit a write before reset', async () => {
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
  expect(effort.ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(state).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })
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
    expect(state).toMatchObject({ clearPending: true, canSet: false, canSetModel: false })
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
