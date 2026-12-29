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
  class Agent { state = { isStreaming: true }; get isPaused() { return false } }
  class Settings {
    revision = 0
    observers = new Set()
    onLayersChange(fn) { this.observers.add(fn); return () => this.observers.delete(fn) }
    rebuild(values = {}) {
      Object.assign(this, values)
      ++this.revision
      for (const fn of this.observers) fn()
    }
    chains = {}
    roles = {}
    getModelRole(role) { return this.roles[role] }
    modelFallback = true
    usageAware = false
    rawValue({ segments }) { return segments.join('.') === 'models.offline' ? this.session.offline : undefined }
  }
  class AgentPauseGate {
    #holds = 0
    get paused() { return this.#holds > 0 }
    hold() {
      ++this.#holds
      let held = true
      return () => { if (held) { held = false; --this.#holds } }
    }
  }
  return { Agent, Settings, AgentPauseGate, gate: new AgentPauseGate(), mode: 'verified', policyMode: 'verified' }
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

vi.mock('@oh-my-pi/pi-coding-agent/session/retry-fallback-chains', () => ({
  formatRetryFallbackSelector: (model, level) => `${model.provider}/${model.id}${model.pin ?? ''}:${level}`,
  resolveRetryFallbackChainKey: ({ chains, getModelRole }, selector, model, hint) => {
    const base = selector.slice(0, selector.lastIndexOf(':'))
    if (chains[selector]) return selector
    if (chains[base]) return base
    if (chains[`${model.provider}/*`]) return `${model.provider}/*`
    if (hint && chains[hint]) return hint
    return Object.keys(chains).find(key => getModelRole(key) === base) ?? (chains.default && 'default')
  },
  findRetryFallbackCandidates: ({ chains }, key, selector) => chains[key].filter(s => s !== selector).map(raw => ({ raw, provider: raw.split('/')[0] })),
  get getRetryFallbackChains() {
    if (coreFixture.policyMode === 'unavailable') return undefined
    return settings => coreFixture.policyMode === 'malformed' ? { default: 'bad' } : settings.chains
  },
}))
vi.mock('@oh-my-pi/pi-coding-agent/config/model-resolver', () => ({
  resolveModelOverride: ([selector], registry) => ({ model: registry.getAvailable().find(m => `${m.provider}/${m.id}` === selector) }),
}))
vi.mock('@oh-my-pi/pi-coding-agent/session/settings', () => ({
  cfgRetryModelFallback: {get: settings => settings.modelFallback},
  cfgRetryUsageAwareFallback: {get: settings => settings.usageAware},
}))

const a = { provider: 'local', id: 'alpha', reasoning: true, thinking: { efforts: ['medium', 'high'] } }
const b = { ...a, id: 'beta' }
const basic = { provider: 'other', id: 'lite', reasoning: false }
const twin = { ...b, provider: 'other' }
const catalog = [a, b, basic, twin]
const target = { runtimeGeneration: 1, selectionRevision: 0, sessionId: 'root', sessionPath: null, provider: 'local', modelId: 'alpha' }
const change = { ...target, nextProvider: 'local', nextModelId: 'beta' }
let cleanup

afterEach(async () => {
  vi.unstubAllEnvs()
  await cleanup?.()
  cleanup = undefined
})

// Exercise the bundled file, including its framing, through a real local pipe.
// Only the host session is controlled so transitions can stop between events.
async function openChannel({ version = '19.8.14', coreMode = 'verified', policyMode = 'verified', policyGate } = {}) {
  coreFixture.gate = new coreFixture.AgentPauseGate()
  coreFixture.mode = coreMode
  coreFixture.policyMode = policyMode
  const name = `effort-${randomUUID()}`
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name)
  const token = randomUUID().replaceAll('-', '')
  const server = createServer().listen(endpoint)
  let peer, connectionCount = 0, peerClosed = false
  server.on('connection', () => ++connectionCount)
  const hooks = new Map()
  let latestHooks = hooks
  const entries = [{ id: 'old', type: 'model_change', model: 'local/beta' }]
  let listener, subscriptions = 0
  const sessionManager = {
    getSessionId: () => 'root', getSessionFile: () => undefined,
    getEntriesView: () => entries, getBranchView: () => entries,
    getLastModelChangeRole: () => undefined,
  }
  const session = {
    sessionManager, agent: coreMode === 'wrong-agent-class' ? { isPaused: false } : new coreFixture.Agent(),
    model: a, level: 'high', isStreaming: true, isAborting: false, reloadWouldWait: false, isRunActive: false,
    isCompacting: false, isBackgroundCompacting: false, isRetrying: false, isSessionTransitioning: false,
    settings: new coreFixture.Settings(),
    modelRegistry: { getAvailable: () => catalog, refreshSelectedModelMetadata: vi.fn(async model => model) },
    queue: ['next user message'], approvals: [], review: undefined,
    retryFallbackPrimary: () => undefined,
    configuredThinkingLevel: () => session.level,
    get thinkingLevel() { return this.level },
    getAvailableEffortSelectors: () => session.model.reasoning ? ['off', 'auto', ...session.model.thinking.efforts] : [],
    subscribe(fn) { ++subscriptions; listener = fn; return () => { listener = undefined } },
    emit(event) { listener(event) },
    startSwap(model) { session.model = model; listener({ type: 'model_changed' }) },
    effort(level, configured = level) {
      session.level = level
      session.configuredThinkingLevel = () => configured
      listener({ type: 'thinking_level_changed', thinkingLevel: level, configured })
    },
    commitSwap(fallback = false, role) {
      entries.push({ type: 'model_change', model: `${session.model.provider}/${session.model.id}`, resolvedModelIsFallback: fallback, ...(role ? { role } : {}) })
    },
    setModelTemporary: vi.fn(async (model, level, options) => {
      if (!options?.metadataResolved) model = await session.modelRegistry.refreshSelectedModelMetadata(model)
      session.startSwap(model)
      session.commitSwap(false, 'temporary')
    }),
  }
  session.settings.session = session
  // Stock 19.9.0 adds the pending yield-to-ask getter; older/unknown mocks retain absence.
  if (version === '19.9.0') session.hasPendingYieldAsk = false
  if (session.agent.state) Object.defineProperty(session.agent.state, 'thinkingLevel', {
    get: () => session.level === 'off' ? undefined : session.level,
  })
  const context = {
    mode: 'tui', agent: { kind: 'main', id: 'Main' }, sessionManager,
    isIdle: () => !session.isStreaming, hasPendingMessages: () => session.queue.length > 0,
    getPendingToolApprovals: () => session.approvals, getPendingPlanReview: () => session.review,
    models: { current: () => session.model, list: () => catalog, resolve: s => catalog.find(m => `${m.provider}/${m.id}` === s) },
  }
  const child = { ...session, model: basic, sessionManager: { ...sessionManager, getSessionId: () => 'child' } }
  const registry = new Map([['Main', { session }], ['child', { session: child }]])
  const pi = {
    pi: { VERSION: version, Settings: policyMode === 'wrong-settings-class' ? class Other {} : coreFixture.Settings, AgentRegistry: { global: () => registry } },
    on: (event, handler) => hooks.set(event, handler),
    getThinkingLevel: () => session.level,
    setThinkingLevel: vi.fn(level => { session.level = level }),
  }
  cleanup = async () => {
    latestHooks.get('session_shutdown')?.({ reason: 'shutdown' }, context)
    peer?.destroy()
    await new Promise(resolve => server.close(resolve))
  }
  await once(server, 'listening')
  vi.resetModules()
  if (policyGate) {
    const { register } = await import('../src-tauri/resources/session-effort-core.mjs')
    const core = await import('@oh-my-pi/pi-agent-core')
    const policy = await Promise.all([
      import('@oh-my-pi/pi-coding-agent/session/retry-fallback-chains'),
      import('@oh-my-pi/pi-coding-agent/session/settings'),
      import('@oh-my-pi/pi-coding-agent/config/model-resolver'),
    ])
    register(pi, { endpoint, token }, async () => core, () => policyGate.then(() => policy))
  } else {
    vi.stubEnv('OMP_DESKTOP_EFFORT_ENDPOINT', endpoint)
    vi.stubEnv('OMP_DESKTOP_EFFORT_TOKEN', token)
    const { default: activate } = await import('../src-tauri/resources/session-effort.ts')
    await activate(pi)
    await import('@oh-my-pi/pi-agent-core')
    await import('@oh-my-pi/pi-coding-agent/session/retry-fallback-chains')
    await import('@oh-my-pi/pi-coding-agent/session/settings')
    await import('@oh-my-pi/pi-coding-agent/config/model-resolver')
  }
  await Promise.resolve()
  await Promise.resolve()
  const connected = once(server, 'connection')
  hooks.get('session_start')({}, context)
  ;[peer] = await connected
  peer.once('close', () => { peerClosed = true })
  let replies = createInterface({ input: peer })[Symbol.asyncIterator]()
  let id = 0
  async function disconnect() {
    const next = once(server, 'connection')
    peer.destroy()
    ;[peer] = await next
    peerClosed = false
    peer.once('close', () => { peerClosed = true })
    replies = createInterface({ input: peer })[Symbol.asyncIterator]()
  }
  function replay() {
    peer.write(JSON.stringify({ id, op: 'get', token, deadline: Date.now() + 1000 }) + '\n')
  }
  function dispatch(op, target) {
    const request = { id: ++id, op, target, token, deadline: Date.now() + (op === 'model' ? 12000 : 1000) }
    peer.write(JSON.stringify(request) + '\n')
    return request.id
  }
  async function send(op = 'get', target) {
    const requestId = dispatch(op, target)
    const reply = JSON.parse((await replies.next()).value)
    expect(reply.id).toBe(requestId)
    return reply
  }
  async function reload(i) {
    const module = i === 0
      ? await import('../src-tauri/resources/session-effort.ts?reload-fixture-1')
      : await import('../src-tauri/resources/session-effort.ts?reload-fixture-2')
    const next = new Map()
    await module.default({ ...pi, on: (event, handler) => next.set(event, handler) })
    latestHooks = next
    return next
  }
  const closed = wait => wait && !peerClosed ? once(peer, 'close') : peerClosed
  return { send, context, hooks, pi, session, child, registry, pauseGate: coreFixture.gate,
    reload, closed, disconnect, replay, dispatch, connections: () => connectionCount, subscriptions: () => subscriptions }
}

test.each(['19.8.14', '19.8.15', '19.8.16', '19.9.0'])('%s live selector list excludes unsupported levels before SET can clamp them', async version => {
  const { send, session, pi } = await openChannel({ version })
  const full = (await send()).state
  session.getAvailableEffortSelectors = () => ['off', 'auto', 'medium']
  pi.setThinkingLevel.mockImplementation(() => { session.level = 'medium' })
  expect((await send('set', { ...full, level: 'high' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  const restricted = (await send()).state
  expect(restricted.supportedLevels).toEqual(['off', 'medium'])
  expect((await send('set', { ...restricted, level: 'medium' })).ok).toBe(true)
  expect(restricted.canSetModel).toBe(version !== '19.9.0')
})

test.each(['19.8.14', '19.8.15', '19.8.16', '19.8.17', '19.9.0'])('%s pending yield-to-ask blocks both setters and invalidates observed stale picks', async version => {
  const { send, session, pi } = await openChannel({ version })
  const audited = ['19.8.14', '19.8.15', '19.8.16'].includes(version)
  const before = (await send()).state
  expect(before).toMatchObject({ canSet: true, canSetModel: audited })
  session.reloadWouldWait = session.isRunActive = true
  session.hasPendingYieldAsk = true
  const blocked = (await send()).state
  expect(blocked).toMatchObject({ effortBlock: 'approval', modelBlock: 'approval', canSet: false, canSetModel: false })
  expect(blocked.selectionRevision).toBeGreaterThan(before.selectionRevision)
  expect((await send('set', { ...blocked, level: 'medium' })).ok).toBe(false)
  expect((await send('model', { ...change, ...blocked })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()

  // Completion of the dialog, not the end of the run, unblocks an explicit fresh choice.
  session.hasPendingYieldAsk = false
  const continuing = (await send()).state
  expect(continuing).toMatchObject({ canSet: true, canSetModel: audited })
  expect(continuing.selectionRevision).toBeGreaterThan(blocked.selectionRevision)
  for (const stale of [before, blocked]) {
    expect((await send('set', { ...stale, level: 'medium' })).ok).toBe(false)
    expect((await send('model', { ...change, ...stale })).ok).toBe(false)
  }
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
  const receipt = await send('set', { ...continuing, level: 'medium' })
  expect(receipt.ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledExactlyOnceWith('medium')
  const modelReceipt = await send('model', { ...change, ...receipt.state })
  expect(modelReceipt.ok).toBe(audited)
  expect(session.setModelTemporary).toHaveBeenCalledTimes(audited ? 1 : 0)
  session.reloadWouldWait = session.isRunActive = false
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: audited })
})

test.each(['missing', 'undefined', 'null', 'string', 'object', 'throwing'])('19.9.0 requires the reported yield-to-ask state to be boolean: %s', async fault => {
  const { send, session, pi } = await openChannel({ version: '19.9.0' })
  const before = (await send()).state
  expect(before).toMatchObject({ canSet: true, canSetModel: false })
  if (fault === 'missing') delete session.hasPendingYieldAsk
  else if (fault === 'throwing') Object.defineProperty(session, 'hasPendingYieldAsk', {
    configurable: true, get() { throw new Error('unavailable pending yield state') },
  })
  else session.hasPendingYieldAsk = { undefined: undefined, null: null, string: 'false', object: {} }[fault]
  const blocked = (await send()).state
  expect(blocked).toMatchObject({ effortBlock: 'approval', modelBlock: 'approval', canSet: false, canSetModel: false })
  expect((await send('set', { ...blocked, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  Object.defineProperty(session, 'hasPendingYieldAsk', { configurable: true, writable: true, value: false })
  const restored = (await send()).state
  expect(restored).toMatchObject({ canSet: true, canSetModel: false })
  expect((await send('set', { ...before, level: 'medium' })).ok).toBe(false)
  expect((await send('set', { ...restored, level: 'medium' })).ok).toBe(true)
})

test.each(['19.8.14', '19.8.15', '19.8.16', '19.8.17'])('%s a present malformed yield-to-ask state fails closed without requiring a new getter', async version => {
  const { send, session } = await openChannel({ version })
  expect((await send()).state.canSet).toBe(true)
  session.hasPendingYieldAsk = 'false'
  const blocked = (await send()).state
  expect(blocked).toMatchObject({ effortBlock: 'approval', modelBlock: 'approval', canSet: false, canSetModel: false })
  delete session.hasPendingYieldAsk
  expect((await send()).state.canSet).toBe(true)
})

test.each(['set', 'model'])('yield-to-ask becoming pending at final %s admission prevents mutation or metadata', async op => {
  const { send, session, pi } = await openChannel({ version: '19.8.16' })
  const before = (await send()).state
  let reads = 0
  Object.defineProperty(session, 'hasPendingYieldAsk', {
    configurable: true, get() { return ++reads > 1 },
  })
  expect((await send(op, { ...change, ...before, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  Object.defineProperty(session, 'hasPendingYieldAsk', { configurable: true, writable: true, value: false })
  const restored = (await send()).state
  expect(restored).toMatchObject({ canSet: true, canSetModel: true })
  expect((await send(op, { ...change, ...before, level: 'medium' })).ok).toBe(false)
  expect((await send(op, { ...change, ...restored, level: 'medium' })).ok).toBe(true)
})

test('yield-to-ask starting during asynchronous metadata revokes publication and old model intent', async () => {
  const { send, session, pi } = await openChannel({ version: '19.8.16' })
  const before = (await send()).state
  const started = Promise.withResolvers(), metadata = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
    started.resolve()
    return metadata.promise
  })
  const attempt = send('model', { ...change, ...before })
  await started.promise
  session.hasPendingYieldAsk = true
  metadata.resolve(b)
  expect((await attempt).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect((await send()).state).toMatchObject({ effortBlock: 'approval', modelBlock: 'approval' })
  session.hasPendingYieldAsk = false
  const restored = (await send()).state
  expect((await send('model', { ...change, ...before })).ok).toBe(false)
  expect(session.modelRegistry.refreshSelectedModelMetadata).toHaveBeenCalledOnce()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send('model', { ...change, ...restored })).ok).toBe(true)
})

test('yield-to-ask at final model publication is fenced even after a fresh metadata snapshot', async () => {
  const { send, session } = await openChannel({ version: '19.8.16' })
  const before = (await send()).state
  let reads = 0
  Object.defineProperty(session, 'hasPendingYieldAsk', {
    configurable: true, get() { return ++reads > 3 },
  })
  expect((await send('model', { ...change, ...before })).ok).toBe(false)
  expect(session.modelRegistry.refreshSelectedModelMetadata).toHaveBeenCalledOnce()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send()).state).toMatchObject({ effortBlock: 'approval', modelBlock: 'approval' })
})

test('no current model is unavailable, not a transient reload', async () => {
  const { send, session, pi } = await openChannel()
  session.model = undefined
  expect(await send()).toMatchObject({ ok: false, state: null, busy: false })
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s vetoed resume without a model stops reporting busy when the transition drains', async version => {
  const { send, session, hooks, context, pi } = await openChannel({ version })
  session.model = undefined
  session.waitForSessionTransition = vi.fn(async () => {})
  session.isSessionTransitioning = true
  await hooks.get('session_before_switch')({ reason: 'resume' }, context)
  expect(await send()).toMatchObject({ ok: false, state: null, busy: true })
  // Another extension vetoes the resume. No session_switch follows.
  session.isSessionTransitioning = false
  expect(await send()).toMatchObject({ ok: false, state: null, busy: false })
  session.model = a
  const blocked = (await send()).state
  expect(blocked).toMatchObject({ effortBlock: 'transition', modelBlock: 'transition' })
  expect((await send('set', { ...blocked, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test.each(['missing', 'throws', 'auto-only', 'malformed'])('unproven effort selectors (%s) do not disable model changes', async fault => {
  const { send, pi, session } = await openChannel({ version: '19.8.15' })
  session.getAvailableEffortSelectors = fault === 'missing' ? undefined : () => {
    if (fault === 'throws') throw new Error('no sample')
    return fault === 'auto-only' ? ['auto'] : ['medium', null]
  }
  expect((await send()).state).toMatchObject({ supportedLevels: [], effortBlock: 'unsupported', canSetModel: true })
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test.each(['19.8.14', '19.8.15', '19.8.16', '19.8.17'])('%s model admission and actual receipt do not depend on the fixed-effort selector method', async version => {
  const { send, pi, session } = await openChannel({ version })
  const selectors = session.getAvailableEffortSelectors
  session.getAvailableEffortSelectors = undefined
  const audited = version !== '19.8.17'
  const state = (await send()).state
  expect(state).toMatchObject({
    supportedLevels: [], effortBlock: 'unsupported', canSet: false,
    modelBlock: audited ? null : 'unsupported', canSetModel: audited,
  })
  expect((await send('set', { ...state, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()

  session.approvals = [{ id: 'tool' }]
  expect((await send('model', { ...state, nextProvider: 'local', nextModelId: 'beta' })).ok).toBe(false)
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
  session.approvals = []
  const current = (await send()).state
  const receipt = await send('model', { ...current, nextProvider: 'local', nextModelId: 'beta' })
  if (audited) {
    expect(receipt).toMatchObject({ ok: true, state: {
      modelId: 'beta', supportedLevels: [], effortBlock: 'unsupported', canSet: false, canSetModel: true,
    } })
    expect(session.setModelTemporary).toHaveBeenCalledExactlyOnceWith(b, undefined, { metadataResolved: true })
    expect(session.model).toBe(b)
    expect((await send('set', { ...receipt.state, level: 'medium' })).ok).toBe(false)
  } else {
    expect(receipt).toMatchObject({ ok: false, state: null })
    expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
    expect(session.setModelTemporary).not.toHaveBeenCalled()
    expect(session.model).toBe(a)
  }
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()

  session.getAvailableEffortSelectors = selectors
  const restored = (await send()).state
  expect(restored).toMatchObject({ canSet: true, canSetModel: audited })
  expect((await send('set', { ...restored, level: 'medium' })).ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledExactlyOnceWith('medium')
})

test('19.8.16 model revalidation survives only the loss of the independent selector method during metadata refresh', async () => {
  const { send, pi, session } = await openChannel({ version: '19.8.16' })
  const before = (await send()).state
  expect(before).toMatchObject({ canSet: true, canSetModel: true })
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(async model => {
    session.getAvailableEffortSelectors = undefined
    return model
  })
  const receipt = await send('model', { ...before, nextProvider: 'local', nextModelId: 'beta' })
  expect(receipt).toMatchObject({ ok: true, state: {
    modelId: 'beta', supportedLevels: [], effortBlock: 'unsupported', canSet: false, canSetModel: true,
  } })
  expect(session.setModelTemporary).toHaveBeenCalledExactlyOnceWith(b, undefined, { metadataResolved: true })
  expect((await send('set', { ...receipt.state, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s confirms a completed effort even if its own fallback policy blocks the next SET', async version => {
  const { send, session, pi } = await openChannel({ version })
  session.settings.rebuild({ usageAware: true, chains: { 'local/alpha:medium': ['local/beta'] } })
  const initial = (await send()).state
  session.reloadWouldWait = true
  const receipt = await send('set', { ...initial, level: 'medium' })
  expect(receipt).toMatchObject({ ok: true, state: { configuredLevel: 'medium', canSet: false, effortBlock: 'policy' } })
  expect((await send('set', { ...receipt.state, level: 'high' })).ok).toBe(false)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s offline fallback requires a candidate from the active provider', async version => {
  const { send, session } = await openChannel({ version })
  session.offline = true
  session.settings.rebuild({ usageAware: true, chains: { 'local/alpha': ['other/beta'] } })
  await send()
  session.reloadWouldWait = true
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
  session.reloadWouldWait = false
  session.settings.rebuild({ chains: { 'local/alpha': ['other/beta', 'local/beta'] } })
  await send()
  session.reloadWouldWait = true
  expect((await send()).state.effortBlock).toBe('policy')
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s delayed agent_start cannot replace the original high with a live low', async version => {
  const { send, session, pi, hooks, context } = await openChannel({ version })
  session.startSwap({ ...a, thinking: { efforts: ['low', 'high'] } })
  session.commitSwap()
  const initial = (await send()).state
  await hooks.get('input')({ source: 'interactive', text: 'continue' }, context)
  session.reloadWouldWait = true
  const low = await send('set', { ...initial, level: 'low' })
  expect(low.ok).toBe(true)
  session.isRunActive = true
  hooks.get('agent_start')({}, context)
  session.modelRegistry.refreshSelectedModelMetadata.mockResolvedValueOnce({ ...b, thinking: { efforts: ['low'] } })
  const switched = await send('model', { ...change, ...low.state })
  expect(switched.ok).toBe(true)
  const narrow = (await send()).state
  expect(narrow.supportedLevels).toEqual(['low'])
  expect((await send('set', { ...narrow, level: 'off' })).ok).toBe(false)
  expect(pi.setThinkingLevel).toHaveBeenCalledExactlyOnceWith('low')
  session.isRunActive = false
  session.reloadWouldWait = false
  const idle = (await send()).state
  expect((await send('set', { ...idle, level: 'off' })).ok).toBe(true)
})

test('synchronous auto resolution before the first busy GET stays in the Off guard until idle', async () => {
  const { session, send } = await openChannel({ version: '19.8.15' })
  session.effort('medium', 'auto')
  session.reloadWouldWait = true
  session.effort('high', 'auto')
  session.effort('medium')
  session.startSwap({ ...b, thinking: { efforts: ['medium'] } })
  session.commitSwap()
  const busy = (await send()).state
  expect(busy.supportedLevels).toEqual(['medium'])
  session.reloadWouldWait = false
  expect((await send()).state.supportedLevels).toContain('off')
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s delayed policy import cannot bless preflight for an earlier selector', async version => {
  const gate = Promise.withResolvers()
  const { session, hooks, context, send, pi } = await openChannel({ version, policyGate: gate.promise })
  session.settings.usageAware = true
  session.settings.chains = { 'local/alpha:high': ['local/beta'] }
  expect(await hooks.get('input')({ source: 'interactive', text: 'continue' }, context)).toBeUndefined()
  session.reloadWouldWait = true
  session.agent.state.isStreaming = false
  session.effort('medium')
  gate.resolve()
  const busy = (await send()).state
  expect(busy).toMatchObject({ effectiveLevel: 'medium', effortBlock: 'policy', modelBlock: 'policy' })
  expect((await send('set', { ...busy, level: 'high' })).ok).toBe(false)
  expect((await send('model', { ...change, ...busy })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  session.reloadWouldWait = false
  const idle = (await send()).state
  expect(idle).toMatchObject({ canSet: true, canSetModel: true })
  session.reloadWouldWait = true
  expect((await send('set', { ...idle, level: 'medium' })).ok).toBe(true)
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s off cannot revive the loop effort on a model that rejects it', async version => {
  const { send, session, pi, context, hooks } = await openChannel({ version })
  hooks.get('agent_start')({}, context)
  session.isRunActive = true
  const narrower = { ...b, thinking: { efforts: ['medium'] } }
  session.startSwap(narrower)
  session.commitSwap()
  session.level = 'medium'
  const during = (await send()).state
  expect(during.supportedLevels).toEqual(['medium'])
  expect((await send('set', { ...during, level: 'off' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  session.isRunActive = false
  const after = (await send()).state
  expect((await send('set', { ...after, level: 'off' })).ok).toBe(true)
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s late pause of loop A cannot clear the inherited effort of loop B', async version => {
  const { send, session, pi, context, hooks } = await openChannel({ version })
  session.level = 'medium'
  await send()
  session.isRunActive = true
  hooks.get('agent_start')({}, context)
  session.level = 'high'
  session.emit({ type: 'thinking_level_changed', thinkingLevel: 'high' })
  hooks.get('agent_start')({}, context)
  session.emit({ type: 'agent_end', willContinue: true })
  session.startSwap({ ...b, thinking: { efforts: ['medium'] } })
  session.commitSwap()
  session.level = 'medium'
  const during = (await send()).state
  expect(during.supportedLevels).toEqual(['medium'])
  expect((await send('set', { ...during, level: 'off' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  session.isRunActive = false
  const after = (await send()).state
  expect(after.supportedLevels).toContain('off')
  expect((await send('set', { ...after, level: 'off' })).ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s only a confirmed clear ends a paused loop without another agent_end', async version => {
  const { send, session, context, hooks } = await openChannel({ version })
  session.isRunActive = true
  hooks.get('agent_start')({}, context)
  session.startSwap({ ...b, thinking: { efforts: ['medium'] } })
  session.commitSwap()
  session.level = 'medium'
  session.emit({ type: 'agent_end', willContinue: true })
  await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)
  expect((await send()).state.supportedLevels).not.toContain('off')
  session.isRunActive = false
  hooks.get('session_clear')({}, context)
  const after = (await send()).state
  expect(after.supportedLevels).toContain('off')
  expect((await send('set', { ...after, level: 'off' })).ok).toBe(true)
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s changing to off first cannot break the next model request', async version => {
  const { send, session, context, hooks } = await openChannel({ version })
  hooks.get('agent_start')({}, context)
  session.isRunActive = true
  const off = (await send('set', { ...target, level: 'off' })).state
  session.modelRegistry.refreshSelectedModelMetadata.mockResolvedValueOnce({ ...b, thinking: { efforts: ['medium'] } })
  expect((await send('model', { ...change, selectionRevision: off.selectionRevision })).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send('model', { ...change, selectionRevision: off.selectionRevision })).ok).toBe(true)
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s routed fallback only fences the active role, route and effort', async version => {
  const { send, session, context } = await openChannel({ version })
  const routed = { ...a, provider: 'openrouter', pin: '@north', compat: { openRouterRouting: { only: ['north'] } } }
  session.startSwap(routed)
  session.sessionManager.getEntriesView().push({ type: 'model_change', model: 'openrouter/alpha@north' })
  session.settings.rebuild({ usageAware: true, chains: {
    'openrouter/alpha@west:high': ['local/beta'], 'openrouter/alpha@north:medium': ['local/beta'], fast: ['local/beta'],
  }, roles: { fast: 'local/beta' } })
  const idle = (await send()).state
  session.reloadWouldWait = true
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
  session.effort('medium')
  expect((await send()).state).toMatchObject({ effortBlock: 'policy', modelBlock: 'policy' })
  session.effort('high')
  expect((await send()).state.canSet).toBe(false)
  session.reloadWouldWait = false
  session.startSwap(a)
  session.commitSwap()
  session.settings.rebuild({ roles: { fast: 'local/alpha', default: 'local/alpha' }, chains: { default: ['local/beta'], fast: [] } })
  context.sessionManager.getLastModelChangeRole = ({ skipEphemeral }) => skipEphemeral && 'fast'
  await send()
  session.reloadWouldWait = true
  expect((await send()).state.canSet).toBe(true)
  session.reloadWouldWait = false
  session.settings.rebuild({ chains: { 'local/*': ['local/beta'], fast: [] } })
  await send()
  session.reloadWouldWait = true
  expect((await send()).state.canSet).toBe(false)
  expect((await send('set', { ...idle, level: 'off' })).ok).toBe(false)
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s stock fallback role marks both outbound and primary return, only the flag distinguishes them', async version => {
  const { send, session, pi } = await openChannel({ version })
  session.isRetrying = true
  const deferred = (await send()).state
  session.isRetrying = false
  session.reloadWouldWait = true
  session.startSwap(b)
  session.commitSwap(true, 'fallback')
  session.emit({ type: 'retry_fallback_applied' })
  session.startSwap(a)
  session.commitSwap(false, 'fallback')
  expect((await send()).state.effortBlock).toBe('fallback')
  session.reloadWouldWait = false
  const restored = (await send()).state
  expect(restored).toMatchObject({ modelId: 'alpha', canSet: true, canSetModel: true })
  expect((await send('set', { ...deferred, level: 'medium' })).ok).toBe(false)
  expect((await send('set', { ...restored, level: 'medium' })).ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s same-binding fallback and reset revoke a deferred SET without an intervening GET', async version => {
  const { send, session, hooks, context, pi } = await openChannel({ version })
  session.isRetrying = true
  const deferred = (await send()).state
  session.emit({ type: 'retry_fallback_applied' })
  session.isRetrying = false
  expect((await send('set', { ...deferred, level: 'medium' })).ok).toBe(false)
  session.commitSwap(false, 'fallback')
  const restored = (await send()).state
  expect(restored.canSet).toBe(true)
  hooks.get('session_clear')({}, context)
  expect((await send('set', { ...restored, level: 'medium' })).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

for (const version of ['19.8.14', '19.8.15', '19.8.16']) {
  test.each(['pending-tail', 'journal-tail', 'replace-array', 'truncate'])('%s rewrite during publication cannot acknowledge the old setter on ' + version, async kind => {
    const { send, session } = await openChannel({ version })
    const manager = session.sessionManager
    const entries = manager.getEntriesView()
    session.setModelTemporary.mockImplementationOnce(async model => {
      entries.push({ type: 'message' }) // pendingModel and journal do not share a cursor
      session.startSwap(model)
      if (kind === 'pending-tail') entries[1] = { type: 'message' }
      if (kind === 'journal-tail') entries[0] = { ...entries[0] }
      const rewritten = kind === 'replace-array' ? [...entries] : entries
      if (kind === 'truncate') rewritten.length = 0
      rewritten.push({ type: 'model_change', role: 'temporary', model: 'local/beta', resolvedModelIsFallback: false })
      manager.getEntriesView = manager.getBranchView = () => rewritten
    })
    expect(await send('model', change)).toMatchObject({ ok: false, state: null })
    const readback = (await send()).state
    expect(readback).toMatchObject({ modelId: 'beta', canSet: true, canSetModel: true })
    expect(session.setModelTemporary).toHaveBeenCalledOnce()
  })
}

test('switches the main session despite stale history, subagent focus and queued input', async () => {
  const { send, context, hooks, session, child } = await openChannel()
  hooks.get('session_start')({}, { ...context, agent: { kind: 'sub', id: 'child' }, sessionManager: child.sessionManager })
  expect((await send()).state).toMatchObject({ modelId: 'alpha', canSet: true, canSetModel: true })
  const changed = await send('model', change)
  expect(changed).toMatchObject({ ok: true, state: { modelId: 'beta' } })
  expect(session.setModelTemporary).toHaveBeenCalledTimes(1)
  expect(child.model).toBe(basic)
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(false)
  expect(await send('set', { ...changed.state, level: 'medium' })).toMatchObject({ ok: true, state: { configuredLevel: 'medium' } })
  expect(session.queue).toEqual(['next user message'])
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s approval and plan review reject both mutations even when the last poll allowed them', async version => {
  const { send, pi, session } = await openChannel({ version })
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
  const { send, session, hooks, context } = await openChannel()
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
  expect((await send()).state).toMatchObject({ sessionId: 'new', runtimeGeneration: 1, canSetModel: false })
  hooks.get('session_switch')({ reason: 'new' }, context)
  expect((await send()).state).toMatchObject({ sessionId: 'new', runtimeGeneration: 2, canSetModel: true })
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
    session.commitSwap(false, 'temporary')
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
    { type: 'model_change', model: 'local/beta', role: 'temporary', resolvedModelIsFallback: false },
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
  const current = state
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
  const selection = send('model', { ...effort.state, nextProvider: 'local', nextModelId: drain ? 'alpha' : 'beta' })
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
  expect((await send('set', { ...current, level: 'medium' })).ok).toBe(true)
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
  const selection = send('model', { ...change, ...effort.state })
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
  expect((await send('set', { ...recovered, level: 'medium' })).ok).toBe(true)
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
  if (reason === 'different session') {
    expect((await send()).state.canSetModel).toBe(false)
    channel.hooks.get('session_switch')({ reason: 'new' }, context)
  }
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
    entries.push({ type: 'model_change', model: 'openrouter/beta@north', role: 'temporary', resolvedModelIsFallback: false })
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
  const current = (await send()).state
  expect(current).toMatchObject({ modelId: 'beta', canSet: true, canSetModel: true })
  const effort = await send('set', { ...current, level: 'medium' })
  expect(effort.ok).toBe(true)
  expect((await send('model', { ...effort.state, nextProvider: 'local', nextModelId: 'alpha' })).ok).toBe(true)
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
  expect((await send('set', { ...(await send()).state, level: 'medium' })).ok).toBe(true)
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
  session.hasPendingYieldAsk = false
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: false })
  expect((await send('model', change)).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send('set', { ...target, level: 'medium' })).ok).toBe(true)
})

test('19.8.16 requires live setter capabilities in addition to the audited host version', async () => {
  const { send, session, pi } = await openChannel({ version: '19.8.16' })
  session.isRunActive = undefined
  const blocked = (await send()).state
  expect(blocked).toMatchObject({ canSet: true, modelBlock: 'unsupported', canSetModel: false })
  expect((await send('model', { ...change, ...blocked })).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect((await send('set', { ...blocked, level: 'medium' })).ok).toBe(true)
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
  session.isRunActive = false
  const ready = (await send()).state
  expect(ready.canSetModel).toBe(true)
  expect((await send('model', { ...change, ...ready })).ok).toBe(true)
})

test('unaudited host does not inherit reload authority from the audited shapes', async () => {
  const { send, session, hooks, context, closed, reload, connections } = await openChannel({ version: '19.9.0' })
  const before = (await send()).state
  expect(before).toMatchObject({ canSet: true, modelBlock: 'unsupported' })
  expect((await send('model', { ...change, ...before })).ok).toBe(false)
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  await closed(true)
  const next = await reload(0)
  next.get('session_start')({}, context)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(connections()).toBe(1)
})

test.each([true, false])('cancelled fallback restores both controls without a receipt (polled: %s)', async polled => {
  const { send, session } = await openChannel()
  session.startSwap(b)
  if (polled) expect((await send()).state.canSetModel).toBe(false)
  session.startSwap(a)
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
  const effort = await send('set', { ...(await send()).state, level: 'medium' })
  expect(effort.ok).toBe(true)
  expect((await send('model', { ...change, ...effort.state })).ok).toBe(true)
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
    session.commitSwap(false, 'temporary')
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
    const pick = { ...after, level: 'high' }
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
    if (fault === 'unknown-runtime') pi.pi.VERSION = '19.8.17'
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
    const effort = await send('set', { ...reset, level: 'medium' })
    expect(effort.ok).toBe(true)
    expect((await send('model', { ...effort.state, nextProvider: b.provider, nextModelId: b.id })).ok).toBe(true)
    expect(pi.setThinkingLevel).toHaveBeenCalledTimes(2)
    expect(session.setModelTemporary).toHaveBeenCalledOnce()
  },
)

test('native readback does not forgive a pending clear on an unknown OMP version', async () => {
  const { send, context, hooks, pi, session } = await openChannel({ version: '19.8.17' })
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

test.each(['19.8.15', '19.8.16'])('%s reload and reload keep retain one socket, a fresh epoch and sticky clear', async version => {
  const { send, context, hooks, pi, session, pauseGate, reload, connections, subscriptions, closed } = await openChannel({ version })
  const before = (await send()).state
  expect(before).toMatchObject({ canSet: true, canSetModel: true, clearPending: false })
  expect(await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)).toBeUndefined()
  const clear = (await send()).state
  expect(clear).toMatchObject({ clearPending: true, canSet: true, canSetModel: false })
  expect(await send('set', { ...clear, level: 'medium' })).toMatchObject({ ok: true, state: { configuredLevel: 'medium' } })
  let outgoing = hooks
  let previous = clear
  for (const [i, reason] of [[0, '/reload'], [1, '/reload keep']]) {
    expect(await outgoing.get('input')({ source: 'interactive', text: reason }, context)).toBeUndefined()
    outgoing.get('session_shutdown')({ reason: 'reload' }, context)
    expect(await send()).toMatchObject({ ok: false, state: null, busy: true })
    expect(await send('set', { ...previous, level: 'high' })).toMatchObject({ ok: false, state: null })
    expect(connections()).toBe(1)
    expect(subscriptions()).toBe(1)
    expect(closed()).toBe(false)
    // An actual replacement is imported afresh without the launch environment.
    session.reloadWouldWait = true
    const next = await reload(i)
    next.get('session_start')({}, context)
    expect(await send()).toMatchObject({ ok: false, state: null, busy: true })
    expect(process.env.OMP_DESKTOP_EFFORT_ENDPOINT).toBeUndefined()
    expect(process.env.OMP_DESKTOP_EFFORT_TOKEN).toBeUndefined()
    // Detached observers cannot clear the pending gate, start a new binding,
    // close the transport, register another subscription or act on input.
    outgoing.get('session_clear')({}, context)
    outgoing.get('session_start')({}, context)
    outgoing.get('session_shutdown')({ reason: 'shutdown' }, context)
    await outgoing.get('input')({ source: 'interactive', text: '/clear' }, context)
    session.reloadWouldWait = false
    const fresh = (await send()).state
    expect(fresh).toMatchObject({ clearPending: true, canSet: true, canSetModel: false, configuredLevel: 'medium' })
    expect(fresh.runtimeGeneration).toBeGreaterThan(previous.runtimeGeneration)
    expect(await send('set', { ...previous, level: 'high' })).toMatchObject({ ok: false, state: null })
    expect(await send('model', { ...fresh, nextProvider: 'local', nextModelId: 'beta' })).toMatchObject({ ok: false, state: null })
    const release = pauseGate.hold()
    expect(await send('set', { ...fresh, level: 'high' })).toMatchObject({ ok: false, state: null })
    release()
    expect((await send()).state.canSet).toBe(true)
    outgoing = next
    previous = fresh
  }
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(pi.setThinkingLevel).toHaveBeenCalledTimes(1)
  expect(connections()).toBe(1)
  expect(subscriptions()).toBe(1)
  outgoing.get('session_clear')({}, context)
  expect((await send()).state).toMatchObject({ clearPending: false, canSet: true, canSetModel: true })
  outgoing.get('session_shutdown')({ reason: 'shutdown' }, context)
  await closed(true)
  expect(connections()).toBe(1)
})

test.each(['19.8.15', '19.8.16'])('%s preserves the live model publication receipt through reload, including fallback return', async version => {
  const { send, context, hooks, session, reload } = await openChannel({ version })
  const original = (await send()).state
  session.startSwap(b)
  session.retryFallbackPrimary = () => a
  session.commitSwap(true)
  expect((await send()).state.canSet).toBe(false)
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  // Preferred-model recovery clears the chain BEFORE publication and makes
  // its non-fallback journal entry only after asynchronous reconciliation.
  session.retryFallbackPrimary = () => undefined
  session.startSwap(a)
  session.reloadWouldWait = true
  const next = await reload(0)
  next.get('session_start')({}, context)
  session.reloadWouldWait = false
  expect((await send()).state).toMatchObject({ modelId: 'alpha', canSet: false, canSetModel: false })
  session.commitSwap()
  const current = (await send()).state
  expect(current).toMatchObject({ modelId: 'alpha', canSet: true, canSetModel: true })
  expect(current.runtimeGeneration).toBeGreaterThan(original.runtimeGeneration)
  expect(await send('set', { ...original, level: 'medium' })).toMatchObject({ ok: false, state: null })
  expect(await send('set', { ...current, level: 'medium' })).toMatchObject({ ok: true, state: { configuredLevel: 'medium' } })
})

test.each(['path', 'id', 'owner', 'manager', 'settings', 'wrong-version'].flatMap(fault => ['19.8.15', '19.8.16'].map(version => [version, fault])))('%s refuses ambiguous reload binding: %s', async (version, fault) => {
  const { send, context, hooks, pi, session, registry, reload, closed, connections } = await openChannel({ version })
  expect((await send()).state.canSet).toBe(true)
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  let c = context
  if (fault === 'path') session.sessionManager.getSessionFile = () => '/different'
  if (fault === 'id') session.sessionManager.getSessionId = () => 'different'
  if (fault === 'owner') registry.set('Main', { session: { ...session } })
  if (fault === 'manager') c = { ...context, sessionManager: { ...context.sessionManager } }
  if (fault === 'settings') session.settings = new coreFixture.Settings()
  if (fault === 'wrong-version') pi.pi.VERSION = version === '19.8.15' ? '19.8.16' : '19.8.15'
  const next = await reload(0)
  next.get('session_start')({}, c)
  await closed(true)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(connections()).toBe(1)
})

test.each(['19.8.15', '19.8.16'])('%s retains the pause fence and safe outgoing native veto recovery', async version => {
  const { send, hooks, context, session, pauseGate } = await openChannel({ version })
  const before = (await send()).state
  await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)
  const clear = (await send()).state
  const drain = Promise.withResolvers()
  session.waitForSessionTransition = () => drain.promise
  session.isSessionTransitioning = true
  await hooks.get('session_before_switch')({}, context)
  expect((await send()).state.canSet).toBe(false)
  session.isSessionTransitioning = false
  drain.resolve()
  const fresh = (await send()).state
  expect(fresh).toMatchObject({ canSet: true, canSetModel: false, clearPending: true })
  expect(fresh.runtimeGeneration).toBeGreaterThan(clear.runtimeGeneration)
  expect(await send('set', { ...before, level: 'medium' })).toMatchObject({ ok: false, state: null })
  const release = pauseGate.hold()
  expect(await send('set', { ...fresh, level: 'medium' })).toMatchObject({ ok: false, state: null })
  release()
  expect(await send('set', { ...fresh, level: 'medium' })).toMatchObject({ ok: true, state: { configuredLevel: 'medium' } })
})

test.each(['missing-export', 'wrong-agent-class', 'wrong-gate-class', 'non-boolean'])(
  '19.8.15 cannot assume the host is unpaused without a verified singleton: %s', async coreMode => {
    const { send, pi } = await openChannel({ version: '19.8.15', coreMode })
    const snap = (await send()).state
    expect(snap).toMatchObject({ canSet: false, canSetModel: false })
    expect(await send('set', { ...snap, level: 'medium' })).toMatchObject({ ok: false, state: null })
    expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  }
)

test('19.8.14 keeps native async model control and does not reopen a shutdown channel', async () => {
  const { send, context, hooks, session, reload, closed, connections } = await openChannel()
  const original = (await send()).state
  expect(original).toMatchObject({ canSet: true, canSetModel: true })
  expect(await send('model', change)).toMatchObject({ ok: true, state: { modelId: 'beta' } })
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  await closed(true)
  const next = await reload(0)
  next.get('session_start')({}, context)
  expect(session.setModelTemporary).toHaveBeenCalledTimes(1)
  expect(connections()).toBe(1)
})

test.each(['19.8.15', '19.8.16'])('%s has no authority for a registrar created before the reload shutdown', async version => {
  const { send, context, hooks, reload, subscriptions, connections } = await openChannel({ version })
  const stray = await reload(0)
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  stray.get('session_start')({}, context)
  expect(await send()).toMatchObject({ ok: false, state: null })
  const next = await reload(1)
  next.get('session_start')({}, context)
  expect((await send()).state.canSet).toBe(true)
  expect(subscriptions()).toBe(1)
  expect(connections()).toBe(1)
})

test.each(['19.8.15', '19.8.16'])('%s true shutdown during replacement closes without any new authenticated peer', async version => {
  const { send, context, hooks, reload, closed, connections } = await openChannel({ version })
  expect((await send()).state.canSet).toBe(true)
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  expect(await send()).toMatchObject({ ok: false, state: null })
  hooks.get('session_shutdown')({ reason: 'shutdown' }, context)
  await closed(true)
  const next = await reload(0)
  next.get('session_start')({}, context)
  expect(connections()).toBe(1)
})

test.each(['19.8.15', '19.8.16'])('%s fails closed if reload removes an unobserved model receipt', async version => {
  const { send, context, hooks, session, reload, closed, connections } = await openChannel({ version })
  expect((await send()).state.canSet).toBe(true)
  hooks.get('session_shutdown')({ reason: 'reload' }, context)
  // Not an observed model_changed event nor the exact old model object.
  session.model = { ...a }
  const next = await reload(0)
  next.get('session_start')({}, context)
  await expect(send()).rejects.toThrow()
  await closed(true)
  expect(connections()).toBe(1)
})

test('19.8.14 shutdown invalidates an in-flight metadata probe, never retries or reconnects', async () => {
  const { send, context, hooks, session, reload, closed, connections } = await openChannel()
  const pending = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementation(() => pending.promise)
  const attempted = send('model', change).catch(e => e)
  await vi.waitFor(() => expect(session.modelRegistry.refreshSelectedModelMetadata).toHaveBeenCalledTimes(1))
  hooks.get('session_shutdown')({ reason: 'shutdown' }, context)
  await closed(true)
  pending.resolve(b)
  expect(await attempted).toBeInstanceOf(Error)
  await pending.promise
  // A second factory cannot recreate a transport with the consumed grant.
  const next = await reload(0)
  next.get('session_start')({}, context)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(connections()).toBe(1)
})


test('19.8.15 ordinary streaming permits a fresh model and effort with proven empty effective chains', async () => {
  const {send, session, pi} = await openChannel({version:'19.8.15'})
  const initial=(await send()).state
  expect(initial).toMatchObject({canSet:true,canSetModel:true})
  session.reloadWouldWait=true
  const effort = await send('set', { ...initial, level: 'medium' })
  expect(effort.ok).toBe(true)
  expect((await send('model', { ...change, ...effort.state })).state).toMatchObject({ modelId: 'beta' })
  expect(pi.setThinkingLevel).toHaveBeenCalledOnce()
  expect(session.setModelTemporary).toHaveBeenCalledOnce()
})

test.each(['unavailable','malformed','wrong-settings-class'])('19.8.15 unknown effective fallback policy %s grants neither write', async policyMode => {
  const {send,session,pi}=await openChannel({version:'19.8.15',policyMode})
  const snap=(await send()).state
  expect(snap).toMatchObject({canSet:false,canSetModel:false})
  expect((await send('set',{...snap,level:'medium'})).ok).toBe(false)
  expect((await send('model',{...snap,nextProvider:'local',nextModelId:'beta'})).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
})

test('19.8.15 no intermediate poll: fallback-tagged same-route return stays fenced through unrelated receipt', async () => {
  const {send,session,pi}=await openChannel({version:'19.8.15'})
  const start=(await send()).state
  const rows=session.sessionManager.getEntriesView()
  // The host applied alpha:medium fallback without a model_changed callback.
  rows.push({type:'model_change',model:'local/alpha',role:'fallback',resolvedModelIsFallback:true})
  session.level='medium'
  // Before the first poll, the host began primary return and cleared active chain.
  session.reloadWouldWait=true
  const during=(await send()).state
  expect(during).toMatchObject({canSet:false,canSetModel:false})
  expect((await send('set',{...during,level:'high'})).ok).toBe(false)
  expect((await send('model',{...during,nextProvider:'local',nextModelId:'beta'})).ok).toBe(false)
  rows.push({type:'model_change',model:'local/alpha',role:'temporary',resolvedModelIsFallback:false})
  expect((await send()).state).toMatchObject({canSet:false,canSetModel:false})
  rows.push({type:'model_change',model:'local/alpha',role:'fallback',resolvedModelIsFallback:false})
  session.level='high'
  expect((await send()).state).toMatchObject({canSet:false,canSetModel:false})
  session.reloadWouldWait=false
  const fresh=(await send()).state
  expect(fresh).toMatchObject({canSet:true,canSetModel:true})
  expect((await send('model',{...fresh,nextProvider:'local',nextModelId:'beta'})).ok).toBe(true)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.setModelTemporary).toHaveBeenCalledOnce()
})

test('19.8.15 late contradictory journal receipt never grants a write despite a settled model', async () => {
  const {send,session,pi}=await openChannel({version:'19.8.15'})
  const initial=(await send()).state
  const chosen=(await send('model',{...initial,nextProvider:'local',nextModelId:'beta'})).state
  expect(chosen.modelId).toBe('beta')
  session.sessionManager.getEntriesView().push({type:'model_change',model:'local/alpha',role:'ephemeral'})
  const contradictory=(await send()).state
  expect(contradictory).toMatchObject({modelId:'beta',canSet:false,canSetModel:false})
  expect((await send('set',{...contradictory,level:'medium'})).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test('19.8.15 configured same-route fallback preflight, before any journal or callback, is fenced', async () => {
  const {send,session,pi}=await openChannel({version:'19.8.15'})
  session.settings.chains={default:['local/alpha:medium']}
  session.settings.usageAware=true
  ++session.settings.revision
  const idle=(await send()).state
  expect(idle).toMatchObject({canSet:true,canSetModel:true})
  session.reloadWouldWait=true
  const unknown=(await send()).state
  expect(unknown).toMatchObject({canSet:false,canSetModel:false})
  expect((await send('set',{...unknown,level:'medium'})).ok).toBe(false)
  expect((await send('model',{...unknown,nextProvider:'local',nextModelId:'beta'})).ok).toBe(false)
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  // Normal streaming with usage-aware preflight disabled is distinct.
  session.reloadWouldWait=false
  session.settings.usageAware=false
  ++session.settings.revision
  expect((await send()).state.canSetModel).toBe(true)
  session.reloadWouldWait=true
  session.agent.state.isStreaming=false
  expect((await send()).state.canSet).toBe(false) // missing-credential/setup gap
  session.agent.state.isStreaming=true
  expect((await send()).state.canSetModel).toBe(true)
})

test('19.8.15 revision away/back detaches policy until quiescent; metadata cannot use a refreshed baseline', async () => {
  const {send,session,pi}=await openChannel({version:'19.8.15'})
  const initial=(await send()).state
  session.reloadWouldWait=true
  session.settings.chains={default:['local/alpha:medium']}
  ++session.settings.revision
  session.settings.chains={}
  ++session.settings.revision
  expect((await send()).state).toMatchObject({canSet:false,canSetModel:false})
  session.reloadWouldWait=false
  const fresh=(await send()).state
  expect(fresh.canSetModel).toBe(true)
  const pending=Promise.withResolvers(),started=Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(()=>{started.resolve();return pending.promise})
  const attempt=send('model',{...fresh,nextProvider:'local',nextModelId:'beta'})
  await started.promise
  ++session.settings.revision
  pending.resolve(b)
  expect((await attempt).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
})

test('19.8.15 prepublication pause and late native selection remain guarded', async () => {
  const {send,session,pauseGate}=await openChannel({version:'19.8.15'})
  const first=(await send()).state
  const pending=Promise.withResolvers(),started=Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(()=>{started.resolve();return pending.promise})
  const attempt=send('model',{...first,nextProvider:'local',nextModelId:'beta'})
  await started.promise
  const release=pauseGate.hold()
  pending.resolve(b)
  expect((await attempt).ok).toBe(false)
  release()
  const fresh=(await send()).state
  const more=Promise.withResolvers(),again=Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(()=>{again.resolve();return more.promise})
  const second=send('model',{...fresh,nextProvider:'local',nextModelId:'beta'})
  await again.promise
  session.startSwap(basic)
  session.commitSwap()
  more.resolve(b)
  expect((await second).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
})


test('19.8.15 completed native same-route selection supersedes pending metadata without model_changed', async () => {
  const {send,session}=await openChannel({version:'19.8.15'})
  const initial=(await send()).state
  const pending=Promise.withResolvers(),started=Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(()=>{started.resolve();return pending.promise})
  const attempt=send('model',{...initial,nextProvider:'local',nextModelId:'beta'})
  await started.promise
  // /switch alpha:medium publishes the same model object and appends the
  // temporary receipt. Neither model_changed nor Settings.revision changes.
  session.commitSwap(false,'temporary')
  session.level='medium'
  pending.resolve(b)
  expect(await attempt).toMatchObject({ok:false,state:null})
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
  const fresh=(await send()).state
  expect(fresh).toMatchObject({modelId:'alpha',configuredLevel:'medium',canSetModel:true})
  expect(await send('model',{...fresh,nextProvider:'local',nextModelId:'beta'})).toMatchObject({ok:true,state:{modelId:'beta'}})
  expect(session.setModelTemporary).toHaveBeenCalledOnce()
})

test.each(['new-array-same-tail','rewritten-tail'])('19.8.15 a recovered journal rewrite supersedes pending metadata: %s', async rewrite => {
  const {send,session}=await openChannel({version:'19.8.15'})
  session.commitSwap(false,'temporary')
  const initial=(await send()).state
  const pending=Promise.withResolvers(),started=Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(()=>{started.resolve();return pending.promise})
  const attempt=send('model',{...initial,nextProvider:'local',nextModelId:'beta'})
  await started.promise
  const rows=session.sessionManager.getEntriesView()
  const replacement=rewrite==='new-array-same-tail' ? [{...rows[0]}, rows.at(-1)] : rows.map(row=>({...row}))
  session.sessionManager.getEntriesView=()=>replacement
  session.sessionManager.getBranchView=()=>replacement
  pending.resolve(b)
  expect(await attempt).toMatchObject({ok:false,state:null})
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(session.model).toBe(a)
  expect((await send()).state.canSetModel).toBe(true)
})

test.each(['compaction','competing-same-route'])('19.8.15 own receipt attribution despite later %s', async outcome => {
  const {send,session}=await openChannel({version:'19.8.15'})
  const initial=(await send()).state
  const published=Promise.withResolvers(),reconcile=Promise.withResolvers()
  session.setModelTemporary.mockImplementationOnce(async model=>{
    session.startSwap(model)
    session.commitSwap(false,'temporary')
    published.resolve()
    await reconcile.promise
  })
  const attempt=send('model',{...initial,nextProvider:'local',nextModelId:'beta'})
  await published.promise
  if(outcome==='compaction') {
    session.isCompacting=true
    session.sessionManager.getEntriesView().push({type:'compaction'})
  } else {
    // A newer explicit native B:medium may append before reconcileHead ends.
    session.commitSwap(false,'temporary')
    session.level='medium'
  }
  reconcile.resolve()
  const receipt=await attempt
  if(outcome==='compaction') expect(receipt).toMatchObject({ok:true,state:{modelId:'beta',canSet:false,canSetModel:false}})
  else expect(receipt).toMatchObject({ok:false,state:null})
  expect(session.setModelTemporary).toHaveBeenCalledOnce()
  session.isCompacting=false
  expect((await send()).state).toMatchObject({modelId:'beta',canSetModel:true})
})

test('19.8.15 rejects same selection without metadata or fabricated receipt', async () => {
  const {send,session}=await openChannel({version:'19.8.15'})
  const initial=(await send()).state
  expect(await send('model',{...initial,nextProvider:'local',nextModelId:'alpha'})).toMatchObject({ok:false,state:null})
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
  expect(session.setModelTemporary).not.toHaveBeenCalled()
})

test.each([true, false])('19.8.15 first poll during work survives layer rebuilds and repeated compaction (empty: %s)', async empty => {
  const { session, send, child } = await openChannel({ version: '19.8.15' })
  if (!empty) session.settings.rebuild({ modelFallback: false, usageAware: true, chains: { default: ['local/alpha:medium'] } })
  session.reloadWouldWait = true
  session.emit({ type: 'agent_start' })
  session.settings.rebuild()
  session.settings.rebuild()
  const first = (await send()).state
  expect(first).toMatchObject({ canSet: true, canSetModel: true, effortBlock: null, modelBlock: null })
  session.emit({ type: 'tool_execution_start', toolCallId: 'delegation', toolName: 'task', args: {} })
  session.agent.state.isStreaming = false // parked on the child, still inside the prompt
  for (const flag of ['isCompacting', 'isBackgroundCompacting', 'isCompacting']) {
    session[flag] = true
    session.sessionManager.getEntriesView().push({ type: 'compaction' })
    expect((await send()).state).toMatchObject({ canSet: false, canSetModel: false,
      effortBlock: 'compaction', modelBlock: 'compaction', selectionRevision: first.selectionRevision })
    session.settings.rebuild()
    session[flag] = false
  }
  const effort = await send('set', { ...first, level: 'medium' })
  expect(effort.state.selectionRevision).toBeGreaterThan(first.selectionRevision)
  expect(await send('model', { ...change, ...first })).toMatchObject({ ok: false })
  const model = await send('model', { ...change, ...effort.state })
  expect(model.state.selectionRevision).toBeGreaterThan(effort.state.selectionRevision)
  expect(model.state.modelId).toBe('beta')
  session.emit({ type: 'tool_execution_end', toolCallId: 'delegation', toolName: 'task', isError: false })
  expect((await send()).state).toMatchObject({ modelId: 'beta', canSet: true, canSetModel: true })
  expect(child.model).toBe(basic)
  expect(session.queue).toEqual(['next user message'])
})

test.each(['isRetrying', 'isCompacting', 'isBackgroundCompacting'].flatMap(flag => ['19.8.15', '19.8.16'].map(version => [version, flag])))('%s %s does not mask a stronger write fence', async (version, flag) => {
  const { send, session, hooks, context, pauseGate } = await openChannel({ version })
  session[flag] = true
  const deferred = flag === 'isRetrying' ? 'retry' : 'compaction'
  expect((await send()).state).toMatchObject({ effortBlock: deferred, modelBlock: deferred })
  session.approvals.push({ id: 'tool' })
  expect((await send()).state).toMatchObject({ effortBlock: 'approval', modelBlock: 'approval' })
  session.approvals.length = 0
  const release = pauseGate.hold()
  expect((await send()).state).toMatchObject({ effortBlock: 'paused', modelBlock: 'paused' })
  release()
  session.isSessionTransitioning = true
  expect((await send()).state).toMatchObject({ effortBlock: 'transition', modelBlock: 'transition' })
  session.isSessionTransitioning = false
  session[flag] = false
  await hooks.get('input')({ source: 'interactive', text: '/clear' }, context)
  session[flag] = true
  expect((await send()).state).toMatchObject({ effortBlock: 'clear', modelBlock: 'clear' })
  session.retryFallbackPrimary = () => a
  expect((await send()).state).toMatchObject({ effortBlock: 'fallback', modelBlock: 'fallback' })
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s deleting the active chain before first busy GET cannot erase an outstanding preflight', async version => {
  const { send, session } = await openChannel({ version })
  if (version === '19.8.14') {
    delete session.reloadWouldWait
    Object.assign(session, { isStreaming: false, hasAdmittedSubmission: false, hasPostPromptWork: false })
  }
  session.settings.rebuild({ usageAware: true, chains: { 'local/alpha:high': ['local/beta'] } })
  expect((await send()).state.canSet).toBe(true)
  if (version === '19.8.14') session.hasAdmittedSubmission = true
  else session.reloadWouldWait = true
  session.settings.rebuild({ chains: {} })
  expect((await send()).state).toMatchObject({ effortBlock: 'policy', modelBlock: 'policy' })
  if (version === '19.8.14') session.hasAdmittedSubmission = false
  else session.reloadWouldWait = false
  expect((await send()).state.canSet).toBe(true)
})

test.each(['19.8.15', '19.8.16'])('%s observed active preflight policy ABA before first poll is sticky until idle', async version => {
  const { session, send } = await openChannel({ version })
  session.reloadWouldWait = true
  session.settings.rebuild({ usageAware: true, chains: { default: ['local/alpha:medium'] } })
  session.settings.rebuild({ chains: {} })
  session.settings.rebuild()
  expect((await send()).state).toMatchObject({ effortBlock: 'policy', modelBlock: 'policy' })
  session.reloadWouldWait = false
  expect((await send()).state).toMatchObject({ canSet: true, canSetModel: true })
})

test.each(['19.8.14', '19.8.15', '19.8.16'])('%s native effort ABA during metadata and same-route receipts revoke stale picks', async version => {
  const { session, send, pi } = await openChannel({ version })
  const first = (await send()).state
  const started = Promise.withResolvers(), metadata = Promise.withResolvers()
  session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
    started.resolve()
    return metadata.promise
  })
  const attempt = send('model', { ...change, ...first })
  await started.promise
  session.effort('medium')
  session.effort('high')
  metadata.resolve(b)
  expect((await attempt).ok).toBe(false)
  const fresh = (await send()).state
  expect(fresh.selectionRevision).toBeGreaterThan(first.selectionRevision)
  session.commitSwap(false, 'temporary')
  expect((await send('set', { ...fresh, level: 'medium' })).ok).toBe(false)
  expect((await send('model', { ...change, ...fresh })).ok).toBe(false)
  expect(session.setModelTemporary).not.toHaveBeenCalled()
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  session.effort('high', 'auto')
  const auto = (await send()).state
  session.effort('medium', 'auto')
  expect((await send()).state).toMatchObject({ selectionRevision: auto.selectionRevision, effectiveLevel: 'medium' })
})

test('a repeated explicit pick and an unseen pair of fixed receipts revoke delayed choices', async () => {
  const { session, send } = await openChannel({ version: '19.8.15' })
  const first = (await send()).state
  const repeated = (await send('set', { ...first, level: first.configuredLevel })).state
  expect(repeated.selectionRevision).toBeGreaterThan(first.selectionRevision)
  const rows = session.sessionManager.getEntriesView()
  rows.push({ type: 'thinking_level_change', configured: 'medium', thinkingLevel: 'medium' },
    { type: 'thinking_level_change', configured: 'high', thinkingLevel: 'high' })
  expect((await send('model', { ...change, ...repeated })).ok).toBe(false)
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
})

test('missing or malformed selection revisions never authorize a setter', async () => {
  const { send, session, pi } = await openChannel({ version: '19.8.15' })
  for (const selectionRevision of [undefined, null, '0', -1, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    expect((await send('set', { ...target, selectionRevision, level: 'medium' })).ok).toBe(false)
    expect((await send('model', { ...change, selectionRevision })).ok).toBe(false)
  }
  expect(pi.setThinkingLevel).not.toHaveBeenCalled()
  expect(session.modelRegistry.refreshSelectedModelMetadata).not.toHaveBeenCalled()
})

test.each(['metadata', 'published'])('transport loss during %s keeps lifecycle barriers and never replays or forwards an old reply', async phase => {
  const { session, send, disconnect, dispatch, connections, subscriptions } = await openChannel({ version: '19.8.15' })
  const before = (await send()).state
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  if (phase === 'metadata') {
    session.modelRegistry.refreshSelectedModelMetadata.mockImplementationOnce(() => {
      started.resolve()
      return finish.promise
    })
  } else {
    session.setModelTemporary.mockImplementationOnce(async model => {
      session.startSwap(model)
      started.resolve()
      await finish.promise
      session.commitSwap(false, 'temporary')
    })
  }
  dispatch('model', { ...change, ...before })
  await started.promise
  await disconnect()
  const current = (await send()).state
  expect(current.runtimeGeneration).toBeGreaterThan(before.runtimeGeneration)
  expect(current.effortBlock).toBe(phase === 'published' ? 'busy' : null)
  expect((await send('set', { ...before, level: 'medium' })).ok).toBe(false)
  finish.resolve(b)
  await new Promise(resolve => setImmediate(resolve))
  const fresh = (await send()).state
  expect(fresh).toMatchObject({ modelId: phase === 'published' ? 'beta' : 'alpha', canSet: true, canSetModel: true })
  expect((await send('set', { ...fresh, level: 'medium' })).ok).toBe(true)
  expect(session.setModelTemporary).toHaveBeenCalledTimes(phase === 'published' ? 1 : 0)
  expect(connections()).toBe(2)
  expect(subscriptions()).toBe(1)
})

test('reconnect preserves request sequence and a replay permanently retires the socket', async () => {
  const { send, disconnect, replay, closed, connections } = await openChannel({ version: '19.8.15' })
  await send()
  await disconnect()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    replay()
    await closed(true)
    await vi.advanceTimersByTimeAsync(10000)
    await new Promise(resolve => setImmediate(resolve))
    expect(connections()).toBe(2)
  } finally { vi.useRealTimers() }
})
