// The public dot/proof-540-combined-linux and dot/proof-546-transcript probes use
// these transports. No dev server, JS bridge calls, DOM mutations or storage access.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, readlink, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const windows = process.platform === 'win32'

// Bounded X11 owner query; no clipboard text read. Only called in the
// strictly admitted fresh Xvfb host below.
export function clipboardOwnerValue(reply) {
  requireThat(reply?.error===undefined && reply?.status===0 && typeof reply.stdout==='string' &&
    /^(?:0|[1-9]\d{0,9})\n$/.test(reply.stdout), 'clipboard-owner-query')
  const owner=Number(reply.stdout)
  requireThat(Number.isSafeInteger(owner)&&owner>=0&&owner<=0xffffffff, 'clipboard-owner-query')
  return owner
}
const ownerScript = `
import ctypes as C
x=C.CDLL("libX11.so.6")
x.XOpenDisplay.argtypes=[C.c_char_p]
x.XOpenDisplay.restype=C.c_void_p
x.XInternAtom.argtypes=[C.c_void_p,C.c_char_p,C.c_int]
x.XInternAtom.restype=C.c_ulong
x.XGetSelectionOwner.argtypes=[C.c_void_p,C.c_ulong]
x.XGetSelectionOwner.restype=C.c_ulong
x.XCloseDisplay.argtypes=[C.c_void_p]
d=x.XOpenDisplay(None)
if not d: raise SystemExit(2)
try:
 a=x.XInternAtom(d,b"CLIPBOARD",0)
 if not a: raise SystemExit(3)
 print(x.XGetSelectionOwner(d,a))
finally:
 x.XCloseDisplay(d)
`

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

async function request(url, method = 'GET', body) {
  const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  requireThat(response.ok, 'driver-request')
  return response.json()
}

// Only a successful query with zero listeners may retry. Never log shell output.
export function probeWindowsListener(pid, port, shell = ps, expectedExecutable) {
  requireThat(Number.isSafeInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0 && port <= 65535, 'webview-probe-input')
  const bindPath = expectedExecutable === undefined ? '' :
    `if ($p.ExecutablePath -ine ${windowsExecutableLiteral(expectedExecutable)}) { return 'webview-browser-path' }`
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
          ${bindPath}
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
  if (['webview-listener-address', 'webview-browser-missing', 'webview-browser-name', 'webview-browser-path',
    'webview-listener-ancestry', 'webview-probe-query'].includes(verdict)) throw new Error(verdict)
  throw new Error('webview-probe-result')
}

function windowsExecutableLiteral(path) {
  requireThat(typeof path === 'string' && win32.isAbsolute(path) &&
    win32.basename(path).toLowerCase() === 'msedgewebview2.exe' && !/[\r\n\0]/.test(path), 'webview-probe-input')
  return "'" + path.replaceAll("'", "''") + "'"
}

// A failed taskkill must not replace the attach diagnosis with its command line.
export async function failWindowsAttach(error, stop) {
  try { await stop() } catch { error.cleanupFailed = true }
  throw error
}

async function attachWindows(app, port, base, stop, expectedExecutable) {
  await until('webview-listener', () => {
    requireThat(app.exitCode === null, 'desktop-exit')
    return probeWindowsListener(app.pid, port, ps, expectedExecutable)
  }, 45000)
  const page = await until('webview-page', async () => {
    const targets = (await request(base + '/json/list')).filter(t => t.type === 'page' &&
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
  // Commands are sequential; ignore unsolicited CDP notifications.
  let id = 0
  async function send(method, params = {}) {
    const sequence = ++id
    const controller = new AbortController()
    let timer
    try {
      const reply = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('cdp-timeout')), 10000)
        socket.addEventListener('message', event => {
          const response = JSON.parse(event.data)
          if (response.id === sequence) resolve(response)
        }, { signal: controller.signal })
        socket.send(JSON.stringify({ id: sequence, method, params }))
      })
      requireThat(!reply.error, 'cdp-command')
      return reply.result
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true })
    requireThat(!result.exceptionDetails, 'webview-evaluation')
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
      const vk = { Tab:9, Space:32, Home: 36, End: 35, Enter: 13, Escape: 27, ArrowDown: 40, F6: 117 }[key]
      requireThat(vk, 'unsupported-key')
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk, modifiers: key === 'F6' ? 10 : 0,
          text: type === 'keyDown' && key === 'Enter' ? '\r' : type === 'keyDown' && key === 'Space' ? ' ' : '' })
      }
    },
    async holdEnter(committed){
      const press=(type,autoRepeat=false)=>send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,autoRepeat,text:type==='keyDown'?'\r':''})
      await press('keyDown')
      try{
        const deadline=Date.now()+15000
        do{await delay(150);await press('keyDown',true)
          if(await committed()){await delay(150);await press('keyDown',true);return}
        }while(Date.now()<deadline)
        throw Error('folder-held-repeat')
      }finally{await press('keyUp')}
    },
    async holdSpace(committed){
      const press=(type,autoRepeat=false)=>send('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32,nativeVirtualKeyCode:32,autoRepeat,text:type==='keyDown'?' ':''})
      await press('keyDown')
      try{
        const deadline=Date.now()+15000
        do{await delay(150);await press('keyDown',true)
          if(await committed()){await delay(150);await press('keyDown',true);return}
        }while(Date.now()<deadline)
        throw Error('other-history-held-repeat')
      }finally{await press('keyUp')}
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
      if (target === `socket:[${socket[9]}]`) return (await request(base + '/status')).value.ready
    }
    return false
  })
  const { value } = await request(base + '/session', 'POST', { capabilities: { alwaysMatch: {
    'webkitgtk:browserOptions': { binary: exe, args: [] },
  } } })
  requireThat(/^[a-zA-Z0-9-]{4,128}$/.test(value.sessionId) && value.capabilities.browserName === 'wry', 'wry-session')
  const endpoint = `${base}/session/${value.sessionId}`
  stop.disconnect = () => request(endpoint, 'DELETE')
  const post = async (path, body) => (await request(endpoint + path, 'POST', body)).value
  const evaluate = expression => post('/execute/sync', { script: `return (${expression});`, args: [] })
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
    const id = (await evaluate(expression))?.['element-6066-11e4-a52e-4f735466cecf']
    requireThat(typeof id === 'string' && /^[a-zA-Z0-9._:-]+$/.test(id), 'gtk-element')
    return '/element/' + id
  }
  return {
    pid, engine: 'WebKitGTK', version: command('dpkg-query', ['-W', '-f=${Version}', 'libwebkit2gtk-4.1-0']), evaluate,
    click: async selector => post(await element(`document.querySelector(${JSON.stringify(selector)})`) + '/click', {}),
    text: async text => {
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      // xterm's helper textarea is not an ordinary WebDriver text field.
      if (/^[a-z]+$/.test(text)) x('type', '--', text)
      else await post(await element('document.activeElement') + '/value', { text })
    },
    async pasteOversize(text, ready, committed) {
      // Only this fresh hosted Xvfb display/authority and the one exact synthetic
      // value. Short text keeps the original trusted WebDriver/xdo input route.
      requireThat(process.env.NATIVE_WITNESS_PRIVATE_XVFB === '1' &&
        process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
        process.env.RUNNER_OS === 'Linux' && /^:\d+$/.test(process.env.DISPLAY ?? '') &&
        typeof process.env.XAUTHORITY === 'string' && /^\/tmp\/xvfb-run\.[^/]+\/Xauthority$/.test(process.env.XAUTHORITY) &&
        text === 'x'.repeat(4096) + '!', 'clipboard-admission')
      const foreground = async () => x('getwindowfocus') === window &&
        Number(x('getwindowpid', window)) === pid && await realpath(`/proc/${pid}/exe`) === exe && await ready()
      requireThat(await foreground(), 'clipboard-focus')
      const selection = target => spawnSync('/usr/bin/xclip', ['-selection','clipboard','-out','-target',target], {
        encoding: 'utf8', timeout: 1000, maxBuffer: 8192, stdio: ['ignore','pipe','ignore']
      })
      // XGetSelectionOwner, rather than TARGETS support, establishes zero
      // owner. Do not query any existing clipboard contents.
      const clipboardOwner = () => clipboardOwnerValue(spawnSync('/usr/bin/python3',['-c',ownerScript],{
        encoding:'utf8',timeout:1200,maxBuffer:128,stdio:['ignore','pipe','ignore']
      }))
      requireThat(clipboardOwner()===0, 'clipboard-not-empty')
      const owner = spawn('/usr/bin/xclip', ['-selection','clipboard','-in','-quiet','-loops','0'], {
        stdio: ['pipe','ignore','ignore']
      })
      let firstError, spawned=false, ownerWindow=0
      try {
        await once(owner, 'spawn'); spawned=true
        await new Promise((resolve,reject) => {
          owner.stdin.once('error',reject); owner.stdin.end(text,resolve)
        })
        await until('clipboard-selection', () => {
          requireThat(owner.exitCode===null && owner.signalCode===null, 'clipboard-owner')
          const current=clipboardOwner()
          if(!current)return false
          if(!ownerWindow)ownerWindow=current
          requireThat(current===ownerWindow,'clipboard-owner')
          const r=selection('UTF8_STRING')
          if (r.error || r.status !== 0) return false
          requireThat(r.stdout===text && clipboardOwner()===ownerWindow &&
            owner.exitCode===null && owner.signalCode===null, 'clipboard-selection')
          return true
        },5000)
        requireThat(await foreground(), 'clipboard-focus')
        requireThat(ownerWindow>0 && clipboardOwner()===ownerWindow && owner.exitCode===null && owner.signalCode===null,'clipboard-owner')
        x('key','ctrl+v')
        await until('clipboard-delivery', committed,5000)
        requireThat(clipboardOwner()===ownerWindow && owner.exitCode===null && owner.signalCode===null,'clipboard-owner')
      } catch (error) { firstError=error }
      finally {
        try {
          if (spawned && owner.exitCode===null && owner.signalCode===null) owner.kill('SIGKILL')
          if (spawned) await until('clipboard-cleanup',()=>owner.exitCode!==null||owner.signalCode!==null,3000)
          await until('clipboard-cleanup', ()=>clipboardOwner()===0,3000)
        } catch { if(firstError) firstError.cleanupFailed=true; else firstError=Error('clipboard-cleanup') }
      }
      if(firstError) throw firstError
    },
    key(key) {
      const chord = { Tab:'Tab', Space:'space', Home:'Home', End:'End', Enter: 'Return', Escape: 'Escape', ArrowDown: 'Down', 'Control+Shift+F6': 'ctrl+shift+F6' }[key]
      requireThat(chord, 'unsupported-key')
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      x('key', chord)
    },
    async holdEnter(committed){
      requireThat(x('getwindowfocus')===window,'gtk-foreground')
      x('keydown','Return')
      try{await until('folder-held-repeat',committed,15000)}finally{x('keyup','Return')}
    },
    async holdSpace(committed){
      requireThat(x('getwindowfocus')===window,'gtk-foreground')
      x('keydown','space')
      try{await until('other-history-held-repeat',committed,15000)}finally{x('keyup','space')}
    },
    resize: (width, height) => post('/window/rect', { x: 30, y: 30, width, height }),
    async screenshot() {
      // WebKitGTK's screenshot endpoint can hang after a resize or modal change.
      // Wait for paint, then capture just the verified X11 client, never the root window.
      await post('/execute/async', { args: [], script:
        'const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done(true)))' })
      requireThat(Number(x('getwindowpid', window)) === pid && await realpath(`/proc/${pid}/exe`) === exe, 'gtk-window')
      return execFileSync('/usr/bin/import', ['-silent', '-window', window, '-strip', 'png24:-'], {
        timeout: 10000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      })
    },
  }
}

export async function launch(root, env, exe, expectedExecutable) {
  if (expectedExecutable !== undefined) {
    requireThat(windows && await realpath(expectedExecutable) === expectedExecutable, 'webview-probe-input')
    windowsExecutableLiteral(expectedExecutable)
  }
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(windows ? exe : '/usr/bin/WebKitWebDriver', windows ? [] : ['--host=127.0.0.1', `--port=${port}`], {
    cwd: root, stdio: 'ignore', detached: !windows,
    env: windows ? { ...env, WEBVIEW2_USER_DATA_FOLDER: join(root, 'wv-data'),
      ...(expectedExecutable !== undefined && { WEBVIEW2_BROWSER_EXECUTABLE_FOLDER: dirname(expectedExecutable) }),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--disable-background-networking --disable-component-update --force-device-scale-factor=1 --remote-debugging-port=${port}`
    } : { ...env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true' },
  })
  await once(child, 'spawn')
  const stop = async () => {
    try {
      await stop.disconnect?.()
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        if (windows) command('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)])
        else process.kill(-child.pid, 'SIGKILL')
      }
      await until('shutdown', () => child.exitCode !== null || child.signalCode !== null)
    }
  }
  try {
    const host = windows ? await attachWindows(child, port, base, stop, expectedExecutable) : await attachLinux(child, port, base, exe, stop)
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
    if (windows) return failWindowsAttach(error, stop)
    try { await stop() } catch { error.cleanupFailed = true }
    throw error
  }
}
