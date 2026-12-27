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
