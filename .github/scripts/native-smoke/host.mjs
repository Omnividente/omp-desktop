// The public dot/proof-540-combined-linux and dot/proof-546-transcript probes use
// these transports. No dev server, JS bridge calls, DOM mutations or storage access.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, readlink, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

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

// Only bounded W3C error categories can leave the driver setup path.
export function setupDriverCategory(response){
  const known={'element click intercepted':'intercepted','element not interactable':'not-interactable','stale element reference':'stale','javascript error':'javascript','no such element':'no-element','no such window':'no-window','invalid session id':'session','timeout':'timeout','script timeout':'timeout','unknown error':'unknown'}
  const value=response?.value?.error
  return typeof value==='string'&&Object.hasOwn(known,value)?known[value]:'other'
}
async function request(url, method = 'GET', body, diagnoseSetup = false) {
  const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if(!response.ok&&diagnoseSetup){
    let category='other';try{category=setupDriverCategory(await response.json())}catch{/* No raw driver text */}
    throw new Error('gtk-setup-driver-'+category)
  }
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
    resize(width, height) {
      ps(`Add-Type -Name Window -Namespace Smoke -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int hgt, uint flags);'
        $h=(Get-Process -Id ${app.pid}).MainWindowHandle
        if (!$h -or ![Smoke.Window]::SetWindowPos($h,0,0,0,${width},${height},4)) { throw 'resize' }`)
    },
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  }
}

// Document-local precondition only: scrolling is not activation. Retain the
// exact original connected button, require unique target and actual center hit
// after two rendered frames, then return that same button to W3C click.
export function prepareSetupClick(selector){
  const candidates=document.querySelectorAll(selector),el=candidates.length===1?candidates[0]:null
  if(!el||el.tagName!=='BUTTON'||el.disabled||!el.isConnected)return false
  const capture={selector,el,frames:0};window.__folderSetupClick=capture
  try{
    el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
    requestAnimationFrame(()=>requestAnimationFrame(()=>{if(window.__folderSetupClick===capture)capture.frames=2}))
  }catch{window.__folderSetupClick=null;return false}
  return true
}
export function readySetupClick(selector,returnElement=false){
  const capture=window.__folderSetupClick,el=capture?.el,nodes=document.querySelectorAll(selector)
  if(!capture||capture.selector!==selector||capture.frames!==2||nodes.length!==1||nodes[0]!==el||el.tagName!=='BUTTON'||el.disabled||!el.isConnected)return false
  for(let n=el;n;n=n.parentElement){const s=getComputedStyle(n);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return false}
  const r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2
  if(![r.left,r.right,r.top,r.bottom,r.width,r.height,x,y].every(Number.isFinite)||r.width<=0||r.height<=0||x<0||x>=innerWidth||y<0||y>=innerHeight||!el.contains(document.elementFromPoint(x,y)))return false
  return returnElement?el:true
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
  const post = async (path, body, diagnoseSetup=false) => (await request(endpoint + path, 'POST', body, diagnoseSetup)).value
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
    async clickSetup(selector){
      requireThat(selector==='.workspace-new'||selector==='.new-tab-button'||/^\.project-list > \.project-item-row:nth-of-type\([1-3]\) > button\.project-item$/.test(selector),'gtk-setup-selector')
      const evalSetup=expression=>post('/execute/sync',{script:`return (${expression});`,args:[]},true)
      const prepare=`(${prepareSetupClick})(${JSON.stringify(selector)})`,ready=ret=>`(${readySetupClick})(${JSON.stringify(selector)},${ret})`
      requireThat(await evalSetup(prepare)===true,'gtk-setup-prepare')
      await until('gtk-setup-hit-target',async()=>await evalSetup(ready(false))===true,5000)
      const id=(await evalSetup(ready(true)))?.['element-6066-11e4-a52e-4f735466cecf']
      requireThat(typeof id==='string'&&/^[a-zA-Z0-9._:-]+$/.test(id),'gtk-setup-element-handle')
      // Actual WebDriver native element click exactly once. No DOM click, no retry.
      await post('/element/'+id+'/click',{},true)
    },
    text: async text => {
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      // xterm's helper textarea is not an ordinary WebDriver text field.
      if (/^[a-z]+$/.test(text)) x('type', '--', text)
      else await post(await element('document.activeElement') + '/value', { text })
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
    await stop()
    throw error
  }
}
