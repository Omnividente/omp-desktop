// The public dot/proof-540-combined-linux and dot/proof-546-transcript probes use
// these transports. No dev server, JS bridge calls, DOM mutations or storage access.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { linuxOriginalGone } from './linux-isolation.mjs'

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

async function request(url, method = 'GET', body) {
  const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  requireThat(response.ok, 'driver-request')
  return response.json()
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
export async function failWindowsAttach(error, stop) {
  try { await stop() } catch { error.cleanupFailed = true }
  throw error
}

async function attachWindows(app, port, base, stop) {
  await until('webview-listener', () => {
    requireThat(app.exitCode === null, 'desktop-exit')
    return probeWindowsListener(app.pid, port)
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
      const key = { 'Control+Shift+F6':'F6', 'Control+Shift+F9':'F9', 'Control+U':'u' }[chord] ?? chord
      const vk = { Tab:9, Enter:13, Escape:27, Home:36, End:35, ArrowDown:40, ArrowUp:38, F6:117, F9:120, u:85 }[key]
      requireThat(vk, 'unsupported-key')
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key, code: key==='u'?'KeyU':key, windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk, modifiers: key==='F6'||key==='F9'?10:key==='u'?2:0,
          text: type === 'keyDown' && key === 'Enter' ? '\r' : '' })
      }
    },
    resize(width, height) {
      ps(`Add-Type -Name Window -Namespace Smoke -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int hgt, uint flags);'
        $h=(Get-Process -Id ${app.pid}).MainWindowHandle
        if (!$h -or ![Smoke.Window]::SetWindowPos($h,0,0,0,${width},${height},4)) { throw 'resize' }`)
    },
    async paintFrame() {
      const result = await send('Runtime.evaluate', {
        expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
        awaitPromise: true, returnByValue: true,
      })
      requireThat(!result.exceptionDetails && result.result.value === true, 'webview-paint-frame')
    },
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  }
}

// Read-only geometry plus actual XTEST pointer. No DOM click/dispatch or
// WebDriver element-click (which may reject a disabled native select).
export function xFields(raw, keys) {
  requireThat(typeof raw==='string'&&raw.length<=256,'x11-fields')
  const rows=raw.trim().split('\n'),out={}
  for(const row of rows){
    const m=/^([A-Z]+)=(-?\d{1,12})$/.exec(row.trim())
    requireThat(m&&keys.includes(m[1])&&!(m[1] in out)&&Number.isSafeInteger(Number(m[2])),'x11-fields')
    out[m[1]]=Number(m[2])
  }
  requireThat(rows.length===keys.length&&keys.every(k=>k in out),'x11-fields')
  return out
}
export function linuxPointerPlan(dom,geo,xid,disabled) {
  requireThat(Number.isSafeInteger(xid)&&xid>0&&typeof disabled==='boolean','x11-pointer-identity')
  requireThat(dom&&dom.unique===true&&dom.focused===true&&dom.hit===true&&(!disabled||dom.hitExact===true)&&dom.disabled===disabled&&dom.dpr===1,'x11-pointer-target')
  const r=dom.rect
  requireThat(r&&[r.left,r.top,r.right,r.bottom].every(Number.isFinite)&&r.left>=0&&r.top>=0&&r.right<=dom.width&&r.bottom<=dom.height&&r.right-r.left>=2&&r.bottom-r.top>=2,'x11-pointer-rect')
  requireThat([dom.width,dom.height,geo.X,geo.Y,geo.WIDTH,geo.HEIGHT].every(Number.isSafeInteger)&&geo.WINDOW===xid&&geo.SCREEN===0&&geo.WIDTH===dom.width&&geo.HEIGHT===dom.height&&geo.X>=0&&geo.Y>=0&&geo.X+geo.WIDTH<=1680&&geo.Y+geo.HEIGHT<=1050,'x11-pointer-geometry')
  const x=Math.floor((r.left+r.right)/2),y=Math.floor((r.top+r.bottom)/2)
  requireThat(dom.x===x&&dom.y===y&&x>=0&&y>=0&&x<dom.width&&y<dom.height,'x11-pointer-center')
  return {xid,x,y,rootX:geo.X+x,rootY:geo.Y+y,width:geo.WIDTH,height:geo.HEIGHT,disabled}
}
export function linuxPointerMatches(plan,pointer) {
  return pointer.WINDOW===plan.xid&&pointer.SCREEN===0&&pointer.X===plan.rootX&&pointer.Y===plan.rootY
}
function pointerDom(selector) {
  const rows=document.querySelectorAll(selector),e=rows.length===1?rows[0]:null
  if(!e)return null
  const r=e.getBoundingClientRect(),x=Math.floor((r.left+r.right)/2),y=Math.floor((r.top+r.bottom)/2)
  const hit=document.elementFromPoint(x,y)
  return {unique:true,focused:document.hasFocus(),hit:hit===e||e.contains(hit),hitExact:hit===e,disabled:e.disabled===true,
    dpr:devicePixelRatio,width:innerWidth,height:innerHeight,x,y,rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom}}
}
async function desktopStart(pid,exe) {
  const p='/proc/'+pid
  const get=async()=>{
    const raw=await readFile(p+'/stat','utf8'),end=raw.lastIndexOf(') ')
    requireThat(end>0&&raw.startsWith(pid+' ('),'gtk-desktop-identity')
    const start=raw.slice(end+2).trim().split(/\s+/)[19]
    requireThat(/^[1-9]\d*$/.test(start)&&(await stat(p)).uid===process.getuid()&&await realpath(p+'/exe')===exe,'gtk-desktop-identity')
    return start
  }
  const start=await get();requireThat(await get()===start,'gtk-desktop-reused');return {pid,start}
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
  const owner=await desktopStart(pid,exe);stop.linuxDesktop=owner
  const x = (...args) => command('/usr/bin/xdotool', args.map(String))
  await until('gtk-ready', () => evaluate(`document.title === 'OMP Desktop' && location.protocol === 'tauri:' && location.hostname === 'localhost'`))
  const window = x('search', '--all', '--onlyvisible', '--pid', pid, '--name', '^OMP Desktop$')
  requireThat(/^\d+$/.test(window) && Number(x('getwindowpid', window)) === pid, 'gtk-window')
  if (process.argv[2] === '--local-linux') x('windowfocus', '--sync', window)
  else x('windowactivate', '--sync', window)
  const focused=async()=>{
    requireThat(x('getwindowfocus')===window&&x('getactivewindow')===window&&Number(x('getwindowpid',window))===pid,'gtk-foreground')
    requireThat((await desktopStart(pid,exe)).start===owner.start,'gtk-desktop-reused')
  }
  const geo=()=>xFields(x('getwindowgeometry','--shell',window),['WINDOW','X','Y','WIDTH','HEIGHT','SCREEN'])
  const pointer=()=>xFields(x('getmouselocation','--shell'),['X','Y','SCREEN','WINDOW'])
  const click=async(selector,disabled=false)=>{
    await focused()
    const sample=()=>evaluate("("+pointerDom.toString()+")("+JSON.stringify(selector)+")")
    const plan=linuxPointerPlan(await sample(),geo(),Number(window),disabled)
    // --window is for coordinate translation ONLY. The actual click omits
    // --window, so xdotool uses XTEST on the verified current window.
    x('mousemove','--window',window,plan.x,plan.y)
    await until('x11-pointer-position',()=>linuxPointerMatches(plan,pointer()),1000)
    await focused()
    const again=linuxPointerPlan(await sample(),geo(),Number(window),disabled)
    requireThat(JSON.stringify(again)===JSON.stringify(plan)&&linuxPointerMatches(again,pointer()),'x11-pointer-changed')
    x('click','1')
    if(disabled){
      await focused()
      const after=linuxPointerPlan(await sample(),geo(),Number(window),true)
      requireThat(JSON.stringify(after)===JSON.stringify(plan)&&linuxPointerMatches(plan,pointer()),'x11-disabled-pointer-changed')
    }
    return {desktopPid:pid,desktopStart:owner.start,xid:Number(window),x:plan.x,y:plan.y,rootX:plan.rootX,rootY:plan.rootY,originX:plan.rootX-plan.x,originY:plan.rootY-plan.y,width:plan.width,height:plan.height,screen:0,
      disabled,hit:true,focused:true,rootPosition:true,windowIdentity:true,geometry:true,button:1,transport:'XTEST'}
  }
  return {
    pid, processStart:owner.start, engine: 'WebKitGTK', version: command('dpkg-query', ['-W', '-f=${Version}', 'libwebkit2gtk-4.1-0']), evaluate,click,
    text: async text => {
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      // Actual X11 keystrokes to the verified foreground window, including the
      // bounded ASCII fixture prompts, form-buffer search and reload command.
      // xterm's helper textarea is not an ordinary WebDriver text field.
      requireThat(/^[A-Za-z0-9 /-]{1,128}$/.test(text), 'fixture-text')
      x('type', '--', text)
    },
    key(key) {
      const chord = { Tab:'Tab', Enter:'Return', Escape:'Escape', Home:'Home', End:'End', ArrowDown:'Down', ArrowUp:'Up', 'Control+Shift+F6':'ctrl+shift+F6', 'Control+Shift+F9':'ctrl+shift+F9', 'Control+U':'ctrl+u' }[key]
      requireThat(chord, 'unsupported-key')
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      x('key', chord)
    },
    resize: (width, height) => post('/window/rect', { x: 30, y: 30, width, height }),
    async paintFrame() {
      requireThat(await post('/execute/async', { args: [], script:
        'const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done(true)))' }) === true, 'webkit-paint-frame')
    },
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
    if(windows){
      try { await stop.disconnect?.() }
      finally {
        if(child.exitCode===null&&child.signalCode===null)stopWindowsTree(child.pid,exe)
        await until('shutdown',()=>child.exitCode!==null||child.signalCode!==null)
      }
      return
    }
    // Never SIGKILL a process group to obtain a successful Linux receipt.
    // Standard session DELETE must retire the original Desktop first. Only the
    // owned WebDriver may then receive ordinary SIGTERM. Any leak/error is a
    // failed witness, left to the outer private PID namespace/cgroup teardown.
    await stop.disconnect?.()
    const owner=stop.linuxDesktop
    if(owner)await until('desktop-shutdown',()=>linuxOriginalGone(owner),10000)
    let driverStop='natural'
    if(child.exitCode===null&&child.signalCode===null){
      requireThat(child.kill('SIGTERM'),'gtk-driver-term')
      driverStop='owned-term'
    }
    await until('shutdown',()=>child.exitCode!==null||child.signalCode!==null,10000)
    requireThat(child.signalCode===null&&child.exitCode===0||driverStop==='owned-term'&&child.signalCode==='SIGTERM','gtk-driver-exit')
    return owner?{desktopPid:owner.pid,desktopStart:owner.start,desktopAbsentBeforeDriverStop:true,driverStopped:true,driverStop,forcedGroupKill:false}:null
  }
  try {
    const host = windows ? await attachWindows(child, port, base, stop) : await attachLinux(child, port, base, exe, stop)
    return { ...host, async stop() { return stop() } }
  } catch (error) {
    if (windows) return failWindowsAttach(error, stop)
    await stop()
    throw error
  }
}
