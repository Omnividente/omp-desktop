// The public dot/proof-540-combined-linux and dot/proof-546-transcript probes use
// these transports. No dev server, JS bridge calls, DOM mutations or storage access.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, readlink, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { cdpError, driverCategory, httpError, httpOperation, transportCategory, validCdpCode } from './transport-diagnostics.mjs'

export const windows = process.platform === 'win32'

export function requireThat(condition, code) {
  if (!condition) throw new Error(code)
}

export async function until(code, probe, ms = 15000) {
  const end = Date.now() + ms
  do {
    const result = await probe()
    if (result) return result
    await delay(120)
  } while (Date.now() < end)
  throw new Error(code)
}

function command(file, args) {
  return execFileSync(file, args, { timeout: 12000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

export function ps(script) {
  return command('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`])
}

async function freePort() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = listener.address().port
  listener.close()
  await once(listener, 'close')
  return port
}

// Only inspect the fixed error category on our owned loopback driver. Never log
// the body; a malformed or oversized body still fails the original operation.
async function errorCategory(response) {
  let reader
  try {
    reader = response.body?.getReader()
    if (!reader) return 'invalid-error-json'
    const bytes = new Uint8Array(16 * 1024)
    let offset = 0, chunks = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (++chunks > 1024 || value.length > bytes.length - offset) {
        void reader.cancel().catch(() => {})
        return 'error-body-limit'
      }
      bytes.set(value, offset)
      offset += value.length
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset))
      return driverCategory(JSON.parse(text)?.value?.error)
    } catch { return 'invalid-error-json' }
  } catch { return 'error-body-read' }
  finally { try { reader?.releaseLock() } catch { /* primary HTTP status remains authoritative */ } }
}

export async function request(url, method, body, operation, fetcher = fetch) {
  requireThat(httpOperation(operation), 'driver-request')
  let response
  try {
    response = await fetcher(url, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch (error) {
    throw httpError(operation, null, transportCategory(error))
  }
  if (!response.ok) {
    const category = operation === 'webview-list' ? 'http-error' : await errorCategory(response)
    if (operation === 'webview-list') void response.body?.cancel().catch(() => {})
    throw httpError(operation, response.status, category)
  }
  try { return await response.json() } catch {
    throw httpError(operation, response.status, 'response-json')
  }
}

// Only a successful query with zero listeners may retry. Never log shell output.
export function probeWindowsListener(pid, port, shell = ps) {
  requireThat(Number.isSafeInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0 && port <= 65535, 'webview-probe-input')
  let verdict
  try {
    verdict = shell(`
      try {
        # MSFT_NetTCPConnection.State = 2 means Listen. An empty CIM result is not a provider error.
        $rows=@(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter 'State=2 AND LocalPort=${port}' -Property LocalAddress,OwningProcess)
        if (!$rows.Count) { return 'pending' }
        foreach ($r in $rows) {
          if ($r.LocalAddress -notin @('127.0.0.1','::1')) { return 'webview-listener-address' }
          $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.OwningProcess)
          if (!$p) { return 'webview-browser-missing' }
          if ($p.Name -ine 'msedgewebview2.exe') { return 'webview-browser-name' }
          for ($i=0; $p -and $p.ProcessId -ne ${pid} -and $i -lt 12; $i++) {
            $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.ParentProcessId)
          }
          if (!$p -or $p.ProcessId -ne ${pid}) { return 'webview-listener-ancestry' }
        }
        'owned'
      } catch { 'webview-probe-query' }`)
  } catch (error) {
    // execFileSync errors can contain the script, stdout, executable and arguments.
    if (error.code === 'ETIMEDOUT') throw new Error('webview-probe-timeout')
    if (error.code === 'ENOENT' || error.code === 'EACCES') throw new Error('webview-probe-executable')
    throw new Error('webview-probe-command')
  }
  if (verdict === 'owned') return true
  if (verdict === 'pending') return false
  if (['webview-listener-address', 'webview-browser-missing', 'webview-browser-name',
    'webview-listener-ancestry', 'webview-probe-query'].includes(verdict)) throw new Error(verdict)
  throw new Error('webview-probe-result')
}

// taskkill /T can report a partial failure as WebView2 subprocesses exit.
// Keep a handle to the verified process throughout the tree shutdown.
export function stopWindowsTree(pid, exe) {
  requireThat(Number.isSafeInteger(pid) && pid > 0, 'shutdown')
  try {
    ps(`
      $app = [Diagnostics.Process]::GetProcessById(${pid})
      try {
        $null = $app.Handle
        $expected = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(exe).toString('base64')}'))
        if ($app.Path -cne $expected) { throw 'Unexpected executable' }
        $app.Kill($true)
        if (!$app.WaitForExit(6000)) { throw 'Shutdown timeout' }
      } finally { $app.Dispose() }
    `)
  } catch {
    // Never put a command line or the profile path in diagnostics.
    throw new Error('shutdown')
  }
}

// A failed stop must not replace the attach diagnosis with its command line.
const failedCleanup = new WeakSet()
export const cleanupFailed = error => error instanceof Error && (error.cleanupFailed === true || failedCleanup.has(error))
export async function failAttach(error, stop) {
  if (!(error instanceof Error)) error = new Error('native-operation')
  try { await stop() } catch {
    failedCleanup.add(error)
    try { error.cleanupFailed = true } catch { /* preserve even an immutable Error */ }
  }
  throw error
}

// Commands are sequential; ignore unsolicited CDP notifications.
export function createCdpSender(socket, timeout = 10000) {
  let id = 0
  return async function send(method, params = {}) {
    const sequence = ++id
    const controller = new AbortController()
    let timer
    try {
      const reply = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(cdpError('cdp-timeout', method, params.type)), timeout)
        socket.addEventListener('message', event => {
          let response
          try { response = JSON.parse(event.data) } catch {
            reject(cdpError('cdp-command', method, params.type, null, 'response'))
            return
          }
          if (!response || typeof response !== 'object' || Array.isArray(response)) {
            reject(cdpError('cdp-command', method, params.type, null, 'response'))
          } else if (response.id === sequence) resolve(response)
        }, { signal: controller.signal })
        try { socket.send(JSON.stringify({ id: sequence, method, params })) } catch {
          reject(cdpError('cdp-command', method, params.type, null, 'send'))
        }
      })
      // A matched id alone is not acknowledgement. In particular, never
      // proceed from an ambiguous press response to the next input event.
      const hasResult = Object.hasOwn(reply, 'result'), hasError = Object.hasOwn(reply, 'error')
      const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
      if (hasResult === hasError ||
          (hasResult && !record(reply.result)) ||
          (hasError && (!record(reply.error) || !Object.hasOwn(reply.error, 'code') || !validCdpCode(reply.error.code) ||
            !Object.hasOwn(reply.error, 'message') || typeof reply.error.message !== 'string'))) {
        throw cdpError('cdp-command', method, params.type, null, 'response')
      }
      if (hasError) throw cdpError('cdp-command', method, params.type, reply.error.code)
      return reply.result
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
}

async function attachWindows(app, port, base, stop) {
  await until('webview-listener', () => {
    requireThat(app.exitCode === null, 'desktop-exit')
    return probeWindowsListener(app.pid, port)
  }, 45000)
  const page = await until('webview-page', async () => {
    const targets = (await request(base + '/json/list', 'GET', undefined, 'webview-list')).filter(t => t.type === 'page' &&
      t.title === 'OMP Desktop' && /^http:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url))
    requireThat(targets.length <= 1, 'ambiguous-page')
    return targets[0]
  })
  const ws = new URL(page.webSocketDebuggerUrl)
  requireThat(ws.origin === `ws://127.0.0.1:${port}` && /^[\w-]+$/.test(page.id) &&
    ws.pathname === `/devtools/page/${page.id}` && !ws.search && !ws.hash, 'webview-target')
  const socket = new WebSocket(ws)
  stop.disconnect = () => socket.close()
  await once(socket, 'open', { signal: AbortSignal.timeout(6000) })
  const send = createCdpSender(socket)
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (result.exceptionDetails) throw cdpError('webview-evaluation', 'Runtime.evaluate')
    return result.result.value
  }
  const version = (await send('Browser.getVersion')).product.match(/^(?:Edg|Chrome)\/(\d+(?:\.\d+){1,3})$/)?.[1]
  requireThat(version, 'webview-version')
  return {
    pid: app.pid, engine: 'WebView2', version, evaluate,
    async click(selector) {
      const point = await until('click-target', () => evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
        const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
        return el.contains(document.elementFromPoint(x,y)) && {x,y}
      })()`))
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      }
    },
    text: text => send('Input.insertText', { text }),
    async key(chord) {
      const key = chord === 'Control+Shift+F6' ? 'F6' : chord
      if (key === 'Tab' || key === 'End') requireThat(
        process.env.SCENARIO === 'SessionCopy' || (key === 'Tab' && process.env.SCENARIO === 'Settings'), 'unsupported-key')
      const vk = { Tab: 9, Enter: 13, Escape: 27, End: 35, F6: 117 }[key]
      requireThat(vk, 'unsupported-key')
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk, modifiers: key === 'F6' ? 10 : 0,
          text: type === 'keyDown' && key === 'Enter' ? '\r' : '' })
      }
    },
    async swapKey(key, beforeRelease, beforeRepeat) {
      requireThat(process.env.SCENARIO === 'TerminalMonitorSwap' && ['Tab', 'Enter', 'Space'].includes(key), 'unsupported-key')
      const vk = { Tab: 9, Enter: 13, Space: 32 }[key]
      const event = (type, repeat = false) => send('Input.dispatchKeyEvent', {
        type, code: key, key: key === 'Space' ? ' ' : key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
        autoRepeat: repeat, text: type === 'keyDown' ? ({ Enter: '\r', Space: ' ' }[key] ?? '') : '',
      })
      await event('keyDown')
      try {
        if (beforeRepeat) await beforeRepeat()
        if (beforeRelease) { await event('keyDown', true); await beforeRelease() }
      } finally { await event('keyUp') }
    },
    resize(width, height) {
      ps(`Add-Type -Name Window -Namespace Smoke -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int hgt, uint flags);'
        $h=(Get-Process -Id ${app.pid}).MainWindowHandle
        if (!$h -or ![Smoke.Window]::SetWindowPos($h,0,0,0,${width},${height},4)) { throw 'resize' }`)
    },
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  }
}

async function attachLinux(driver, port, base, exe, stop) {
  const proc = `/proc/${driver.pid}`
  await until('webkit-listener', async () => {
    const socket = (await readFile('/proc/net/tcp', 'utf8')).split('\n').map(s => s.trim().split(/\s+/))
      .find(row => row[1] === `0100007F:${port.toString(16).toUpperCase()}` && row[3] === '0A')
    if (!socket) return false
    for (const fd of await readdir(`${proc}/fd`)) {
      const target = await readlink(`${proc}/fd/${fd}`).catch(() => null)
      if (target === `socket:[${socket[9]}]`) return (await request(base + '/status', 'GET', undefined, 'driver-status')).value.ready
    }
    return false
  })
  const { value } = await request(base + '/session', 'POST', { capabilities: { alwaysMatch: {
    'webkitgtk:browserOptions': { binary: exe, args: [] },
  } } }, 'session-create')
  requireThat(/^[a-zA-Z0-9-]{4,128}$/.test(value.sessionId) && value.capabilities.browserName === 'wry', 'wry-session')
  const endpoint = `${base}/session/${value.sessionId}`
  stop.disconnect = () => request(endpoint, 'DELETE', undefined, 'session-delete')
  const post = async (path, body, operation) => (await request(endpoint + path, 'POST', body, operation)).value
  const evaluate = (expression, operation = 'execute-sync') => post('/execute/sync', { script: `return (${expression});`, args: [] }, operation)
  const pid = await until('desktop-child', async () => {
    const children = await readFile(`${proc}/task/${driver.pid}/children`, 'utf8')
    for (const child of children.trim().split(/\s+/)) {
      if (child && await realpath(`/proc/${child}/exe`).catch(() => null) === exe) return Number(child)
    }
  })
  requireThat((await readFile(`/proc/${pid}/maps`, 'utf8')).includes('libwebkit2gtk-4.1.so.'), 'webkit-library')
  const x = (...args) => command('/usr/bin/xdotool', args.map(String))
  await until('gtk-ready', () => evaluate(`document.title === 'OMP Desktop' && location.protocol === 'tauri:' && location.hostname === 'localhost'`))
  const window = x('search', '--all', '--onlyvisible', '--pid', pid, '--name', '^OMP Desktop$')
  requireThat(/^\d+$/.test(window) && Number(x('getwindowpid', window)) === pid, 'gtk-window')
  if (process.argv[2] === '--local-linux') x('windowfocus', '--sync', window)
  else x('windowactivate', '--sync', window)
  const element = async expression => {
    const id = (await evaluate(expression, 'element-lookup'))?.['element-6066-11e4-a52e-4f735466cecf']
    requireThat(typeof id === 'string' && /^[a-zA-Z0-9._:-]+$/.test(id), 'gtk-element')
    return '/element/' + id
  }
  return {
    pid, engine: 'WebKitGTK', version: command('dpkg-query', ['-W', '-f=${Version}', 'libwebkit2gtk-4.1-0']), evaluate,
    click: async selector => post(await element(`document.querySelector(${JSON.stringify(selector)})`) + '/click', {}, 'element-click'),
    text: async text => {
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      // xterm's helper textarea is not an ordinary WebDriver text field.
      if (/^[a-z]+$/.test(text)) x('type', '--', text)
      else await post(await element('document.activeElement') + '/value', { text }, 'element-value')
    },
    key(key) {
      if (key === 'Tab' || key === 'End') requireThat(
        process.env.SCENARIO === 'SessionCopy' || (key === 'Tab' && process.env.SCENARIO === 'Settings'), 'unsupported-key')
      const chord = { Tab: 'Tab', End: 'End', Enter: 'Return', Escape: 'Escape', 'Control+Shift+F6': 'ctrl+shift+F6' }[key]
      requireThat(chord, 'unsupported-key')
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      x('key', chord)
    },
    async swapKey(key, beforeRelease, beforeRepeat) {
      requireThat(process.env.SCENARIO === 'TerminalMonitorSwap' && ['Tab', 'Enter', 'Space'].includes(key), 'unsupported-key')
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      const symbol = { Tab: 'Tab', Enter: 'Return', Space: 'space' }[key]
      x('keydown', symbol)
      try {
        if (beforeRepeat) await beforeRepeat()
        if (beforeRelease) await beforeRelease() // X11 auto-repeat must actually be observed in the WebView.
      } finally { x('keyup', symbol) }
    },
    resize: (width, height) => post('/window/rect', { x: 30, y: 30, width, height }, 'window-rect'),
    async screenshot() {
      // WebKitGTK's screenshot endpoint can hang after a resize or modal change.
      // Wait for paint, then capture just the verified X11 client, never the root window.
      await post('/execute/async', { args: [], script:
        'const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done(true)))' }, 'execute-async')
      requireThat(Number(x('getwindowpid', window)) === pid && await realpath(`/proc/${pid}/exe`) === exe, 'gtk-window')
      return execFileSync('/usr/bin/import', ['-silent', '-window', window, '-strip', 'png24:-'], {
        timeout: 10000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      })
    },
  }
}

export async function launch(root, env, exe) {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(windows ? exe : '/usr/bin/WebKitWebDriver', windows ? [] : ['--host=127.0.0.1', `--port=${port}`], {
    cwd: root, stdio: 'ignore', detached: !windows,
    env: windows ? { ...env, WEBVIEW2_USER_DATA_FOLDER: join(root, 'wv-data'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--disable-background-networking --disable-component-update --force-device-scale-factor=1 --remote-debugging-port=${port}`
    } : { ...env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true' },
  })
  await once(child, 'spawn')
  const stop = async () => {
    try {
      await stop.disconnect?.()
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        if (windows) stopWindowsTree(child.pid, exe)
        else process.kill(-child.pid, 'SIGKILL')
      }
      await until('shutdown', () => child.exitCode !== null || child.signalCode !== null)
    }
  }
  try {
    const host = windows ? await attachWindows(child, port, base, stop) : await attachLinux(child, port, base, exe, stop)
    return { ...host, async stop() {
      await stop()
      if (!windows) await until('desktop-shutdown', async () => {
        try { return await realpath(`/proc/${host.pid}/exe`) !== exe } catch (error) {
          if (error.code === 'ENOENT') return true
          throw error
        }
      })
    } }
  } catch (error) {
    return failAttach(error, stop)
  }
}
