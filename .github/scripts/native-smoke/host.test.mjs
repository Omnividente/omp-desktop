import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { cleanupFailed, createCdpSender, failAttach, probeWindowsListener, request, stopWindowsTree, until } from './host.mjs'

const pid = 123, port = 4321
const run = shell => probeWindowsListener(pid, port, shell)
const code = message => ({ name: 'Error', message })

test('polls pending, admits owned, and rejects all other shell data without echoing it', async () => {
  const replies = ['pending', 'owned']
  assert.equal(await until('webview-listener', () => run(() => replies.shift())), true)
  assert.equal(replies.length, 0)
  for (const input of ['', 'Owned', 'owned\nwarning', 'private-value', 'webview-unrecognized']) {
    assert.throws(() => run(() => input), code('webview-probe-result'))
  }
  assert.throws(() => probeWindowsListener(undefined, port, () => assert.fail()), code('webview-probe-input'))
})

test('drops command text and output for executable, timeout and other command failures', () => {
  for (const [native, expected] of [['ENOENT', 'executable'], ['EACCES', 'executable'], ['ETIMEDOUT', 'timeout'], [undefined, 'command']]) {
    assert.throws(() => run(() => { throw Object.assign(new Error('private command'), { code: native, stdout: 'private' }) }),
      code('webview-probe-' + expected))
  }
})

test('launch cleanup cannot replace the primary diagnosis with a native command error', async () => {
  for (const fails of [false, true]) {
    const primary = new Error('webview-probe-query')
    let called = 0
    await assert.rejects(() => failAttach(primary, () => { called++; if (fails) throw Error('private cleanup') }),
      error => error === primary && error.cleanupFailed === (fails || undefined) && cleanupFailed(error) === fails)
    assert.equal(called, 1)
  }
})

test('Windows shutdown rejects the wrong image and stops the entire owned tree', {
  skip: process.platform !== 'win32', timeout: 25000,
}, async t => {
  // The grandchild holds the same stdout pipe open until it exits. Killing only
  // the parent would deliver exit but not close before the test deadline.
  const child = spawn(process.execPath, ['-e', `
    require('node:child_process').spawn(process.execPath,
      ['-e', 'console.log("ready"); setTimeout(() => {}, 35000)'], { stdio: 'inherit' })
  `], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill() })
  const closed = once(child, 'close')
  const [message] = await once(child.stdout, 'data')
  assert.equal(message.toString().trim(), 'ready')
  assert.throws(() => stopWindowsTree(child.pid, "wrong ' image.exe"), code('shutdown'))
  stopWindowsTree(child.pid, process.execPath)
  await closed
  assert.notEqual(child.exitCode, 0)
})

// Exercise the actual probe script in PowerShell, without querying any real listener or process.
const exe = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh'
const noShell = process.platform !== 'win32' && spawnSync(exe, ['-Version']).error?.code === 'ENOENT'
const row = (address = '127.0.0.1') => ({ LocalAddress: address, OwningProcess: 10 })
const browser = { Name: 'msedgewebview2.exe', ProcessId: 10, ParentProcessId: pid }
const desktop = { Name: 'desktop.exe', ProcessId: pid }
const procs = { 10: browser, [pid]: desktop }
function chain(edges) {
  const map = { ...procs }
  for (let i = 0; i < edges; i++) map[10 + i] = {
    ...browser, ProcessId: 10 + i, ParentProcessId: i + 1 === edges ? pid : 11 + i,
  }
  return map
}
const cases = [
  ['no listener', [], procs, false],
  ['all loopback rows owned', [row(), row('::1')], procs, true],
  ['reject a bad second listener', [row(), row('0.0.0.0')], procs, 'webview-listener-address'],
  ['browser absent', [row()], {}, 'webview-browser-missing'],
  ['wrong browser', [row()], { 10: { ...browser, Name: 'other.exe' } }, 'webview-browser-name'],
  ['ancestor absent', [row()], { 10: browser }, 'webview-listener-ancestry'],
  ['twelve hops allowed', [row()], chain(12), true],
  ['thirteen hops rejected', [row()], chain(13), 'webview-listener-ancestry'],
  ['listener query failed', null, procs, 'webview-probe-query'],
  ['process query failed', [row()], null, 'webview-probe-query'],
]
for (const [desc, rows, processes, expected] of cases) {
  test('synthetic CIM: ' + desc, { skip: noShell && 'PowerShell unavailable' }, () => {
    const probe = () => run(script => {
      const fixture = JSON.stringify({ rows, processes })
      const preamble = `
        $ErrorActionPreference='Stop'
        $f=ConvertFrom-Json -AsHashtable '${fixture}'
        function Get-CimInstance {
          param($ClassName,$Filter,$Namespace,$Property)
          if ($ClassName -eq 'MSFT_NetTCPConnection' -and $Namespace -eq 'root/StandardCimv2' -and $Filter -eq 'State=2 AND LocalPort=${port}') {
            if ($null -eq $f.rows) { Write-Error 'synthetic read error' }
            foreach ($r in $f.rows) { [pscustomobject]$r }
          } elseif ($ClassName -eq 'Win32_Process' -and $Filter -match '^ProcessId=([0-9]+)$') {
            if ($null -eq $f.processes) { Write-Error 'synthetic read error' }
            $p=$f.processes[$Matches[1]]
            if ($p) { [pscustomobject]$p }
          } else { throw 'unexpected query' }
        }`
      return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', preamble + '\n' + script],
        { encoding: 'utf8', timeout: 12000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    })
    if (typeof expected === 'boolean') assert.equal(probe(), expected)
    else assert.throws(probe, code(expected))
  })
}

test('native HTTP failure detail identifies operation and only the closed category, with one request', async () => {
  const cases = [
    ['element-click', 400, JSON.stringify({ value: { error: 'element not interactable', message: 'private' } }), 'element-not-interactable'],
    ['element-lookup', 404, JSON.stringify({ value: { error: 'stale element reference', stacktrace: 'private' } }), 'stale-element-reference'],
    ['element-click', 400, JSON.stringify({ value: { error: 'element click intercepted', data: 'private' } }), 'element-click-intercepted'],
    ['element-value', 404, JSON.stringify({ value: { error: 'no such element' } }), 'no-such-element'],
    ['session-delete', 404, JSON.stringify({ value: { error: 'invalid session id' } }), 'invalid-session-id'],
    ['execute-sync', 500, JSON.stringify({ value: { error: 'timeout' } }), 'webdriver-timeout'],
    ['execute-async', 500, JSON.stringify({ value: { error: 'script timeout' } }), 'script-timeout'],
    ['window-rect', 500, JSON.stringify({ value: { error: 'private' } }), 'unknown-webdriver-error'],
    ['driver-status', 500, 'private broken JSON', 'invalid-error-json'],
    ['driver-status', 500, 'private'.repeat(4096), 'error-body-limit'],
    ['webview-list', 500, JSON.stringify({ value: { error: 'element not interactable', message: 'private' } }), 'http-error'],
  ]
  for (const [operation, status, body, category] of cases) {
    let calls = 0
    await assert.rejects(() => request('http://127.0.0.1:12345/private', 'POST', { private: true }, operation, async () => {
      calls++
      return new Response(body, { status })
    }), error => {
      assert.equal(error.message, 'driver-request')
      assert.deepEqual(error.nativeFailure, { transport: 'http', operation, status, category })
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
    assert.equal(calls, 1)
  }
})

test('native HTTP broken, excessive or timed out transport is bounded and does not retry', async () => {
  for (const [name, category] of [['TimeoutError', 'timeout'], ['AbortError', 'aborted'], ['TypeError', 'transport']]) {
    let calls = 0
    await assert.rejects(() => request('http://127.0.0.1:12345/private', 'GET', undefined, 'driver-status', async () => {
      calls++
      throw Object.assign(new Error('private'), { name })
    }), error => {
      assert.deepEqual(error.nativeFailure, { transport: 'http', operation: 'driver-status', status: null, category })
      assert.equal(error.message, 'driver-request')
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
    assert.equal(calls, 1)
  }
  for (const [stream, category] of [
    [new ReadableStream({ start(c) { c.error(new Error('private')) } }), 'error-body-read'],
    [new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(0)) } }), 'error-body-limit'],
  ]) {
    let calls = 0
    await assert.rejects(() => request('http://127.0.0.1:12345/private', 'GET', undefined, 'driver-status', async () => {
      calls++
      return new Response(stream, { status: 500 })
    }), error => {
      assert.deepEqual(error.nativeFailure, { transport: 'http', operation: 'driver-status', status: 500, category })
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
    assert.equal(calls, 1)
  }
})

test('native HTTP retains successful response semantics and rejects malformed success JSON', async () => {
  let calls = 0
  const fetcher = async (_url, options) => {
    calls++
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body, '{"synthetic":true}')
    return new Response(JSON.stringify({ value: { synthetic: true } }), { status: 200 })
  }
  assert.deepEqual(await request('http://127.0.0.1:12345/private', 'POST', { synthetic: true }, 'execute-sync', fetcher),
    { value: { synthetic: true } })
  assert.equal(calls, 1)
  await assert.rejects(() => request('http://127.0.0.1:12345/private', 'POST', {}, 'private', fetcher), code('driver-request'))
  assert.equal(calls, 1)
  await assert.rejects(() => request('http://127.0.0.1:12345/private', 'GET', undefined, 'driver-status',
    async () => new Response('private', { status: 200 })), error => {
    assert.deepEqual(error.nativeFailure, { transport: 'http', operation: 'driver-status', status: 200, category: 'response-json' })
    assert.doesNotMatch(JSON.stringify(error), /private/)
    return true
  })
})

function fakeSocket(reply) {
  let listener
  const requests = []
  return {
    requests,
    addEventListener(_type, fn, { signal }) {
      listener = fn
      signal.addEventListener('abort', () => { listener = undefined }, { once: true })
    },
    send(command) {
      const parsed = JSON.parse(command)
      requests.push(parsed)
      reply(parsed, body => listener?.({ data: body }))
    },
  }
}

test('native CDP actual sender preserves only method, press/release phase and bounded protocol category', async () => {
  const cases = [
    ['Runtime.evaluate', undefined, -32000, -32000, 'server'],
    ['Runtime.evaluate', undefined, -32602, -32602, 'invalid-params'],
    ['Input.dispatchMouseEvent', 'mousePressed', -32603, -32603, 'internal'],
    ['Input.dispatchMouseEvent', 'mouseReleased', -32603, -32603, 'internal'],
    ['Input.dispatchKeyEvent', 'keyDown', -32603, -32603, 'internal'],
    ['Input.dispatchKeyEvent', 'keyUp', -32603, -32603, 'internal'],
    ['Input.insertText', undefined, 7, 7, 'unknown'],
    ['Input.insertText', undefined, 'private', null, 'response'],
    ['Page.captureScreenshot', undefined, 65537, null, 'response'],
  ]
  for (const [operation, phase, rawCode, cdpCode, category] of cases) {
    const socket = fakeSocket((q, emit) => emit(JSON.stringify({ id: q.id, error: { code: rawCode, message: 'private', data: 'private' } })))
    const send = createCdpSender(socket)
    await assert.rejects(() => send(operation, { type: phase, private: true }), error => {
      assert.equal(error.message, 'cdp-command')
      assert.deepEqual(error.nativeFailure, { transport: 'cdp', operation, code: cdpCode, category, ...(phase ? { phase } : {}) })
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
    assert.equal(socket.requests.length, 1)
  }
  for (const [method, phase] of [['private', undefined], ['Input.dispatchKeyEvent', 'private']]) {
    const socket = fakeSocket((q, emit) => emit(JSON.stringify({ id: q.id, error: { code: -32000, message: 'private' } })))
    await assert.rejects(() => createCdpSender(socket)(method, { type: phase }), error => {
      assert.equal(error.message, 'cdp-command')
      assert.equal(error.nativeFailure, undefined)
      return true
    })
    assert.equal(socket.requests.length, 1)
  }
})

test('native CDP actual sender never replays input after timeout, send or response failure', async () => {
  for (const [reply, message, category] of [
    [() => {}, 'cdp-timeout', 'timeout'],
    [() => { throw Error('private') }, 'cdp-command', 'send'],
    [(_q, emit) => emit('private invalid JSON'), 'cdp-command', 'response'],
  ]) {
    const socket = fakeSocket(reply)
    await assert.rejects(() => createCdpSender(socket, 5)('Input.dispatchMouseEvent', { type: 'mousePressed' }), error => {
      assert.equal(error.message, message)
      assert.deepEqual(error.nativeFailure, { transport: 'cdp', operation: 'Input.dispatchMouseEvent', code: null, category, phase: 'mousePressed' })
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
    assert.equal(socket.requests.length, 1)
  }
  const socket = fakeSocket((q, emit) => {
    emit(JSON.stringify({ method: 'synthetic-notification' }))
    emit(JSON.stringify({ id: q.id + 1, result: { wrong: true } }))
    emit(JSON.stringify({ id: q.id, result: { synthetic: true } }))
  })
  assert.deepEqual(await createCdpSender(socket)('Browser.getVersion'), { synthetic: true })
  assert.equal(socket.requests.length, 1)
})

test('native shared attach cleanup preserves frozen primary and sanitizes non-Error failure', async () => {
  const primary = Object.freeze(new Error('driver-request'))
  let calls = 0
  await assert.rejects(() => failAttach(primary, () => { calls++; throw Error('private') }),
    error => error === primary && cleanupFailed(error))
  assert.equal(calls, 1)
  await assert.rejects(() => failAttach('private', () => { calls++ }), code('native-operation'))
  assert.equal(calls, 2)
})

test('native CDP malformed matching acknowledgement stops before the next input event', async () => {
  const malformed = [
    {}, { result: null }, { result: false }, { result: 0 }, { result: '' }, { result: [] },
    { error: null }, { error: false }, { error: 0 }, { error: [] }, { error: {} },
    { error: { code: -32000 } }, { error: { code: -32000, message: null } },
    { error: { code: 'private', message: 'private' } }, { error: { code: -65537, message: 'private' } },
    { error: { code: 0.1, message: 'private' } },
    { result: {}, error: null }, { result: {}, error: { code: -32000, message: 'private' } },
  ]
  for (const envelope of malformed) {
    const socket = fakeSocket((q, emit) => emit(JSON.stringify({ id: q.id, ...envelope })))
    const send = createCdpSender(socket)
    await assert.rejects(async () => {
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type })
    }, error => {
      assert.equal(error.message, 'cdp-command')
      assert.deepEqual(error.nativeFailure, { transport: 'cdp', operation: 'Input.dispatchMouseEvent', code: null, category: 'response', phase: 'mousePressed' })
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
    assert.deepEqual(socket.requests.map(q => q.params.type), ['mousePressed'])
  }
  const rejected = fakeSocket((q, emit) => emit(JSON.stringify({ id: q.id, error: { code: -32000, message: 'private' } })))
  const sendRejected = createCdpSender(rejected)
  await assert.rejects(async () => {
    for (const type of ['mousePressed', 'mouseReleased']) await sendRejected('Input.dispatchMouseEvent', { type })
  }, error => {
    assert.deepEqual(error.nativeFailure, { transport: 'cdp', operation: 'Input.dispatchMouseEvent', code: -32000, category: 'server', phase: 'mousePressed' })
    return true
  })
  assert.deepEqual(rejected.requests.map(q => q.params.type), ['mousePressed'])
  const valid = fakeSocket((q, emit) => emit(JSON.stringify({ id: q.id, result: {} })))
  const send = createCdpSender(valid)
  for (const type of ['mousePressed', 'mouseReleased']) assert.deepEqual(await send('Input.dispatchMouseEvent', { type }), {})
  assert.deepEqual(valid.requests.map(q => q.params.type), ['mousePressed', 'mouseReleased'])
})
