// The public dot/proof-540-combined-linux and dot/proof-546-transcript probes use
// these transports. No dev server, JS bridge calls, DOM mutations or storage access.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, readlink, realpath, lstat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseX11Location, validateX11PressProof } from './next-steps-x11-proof.mjs'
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

function command(file, args, timeout = 12000) {
  return execFileSync(file, args, { timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

export function ps(script, timeout = 12000) {
  return command('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`], timeout)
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
  requireThat(typeof expectedExecutable==='string'&&win32.isAbsolute(expectedExecutable)&&win32.basename(expectedExecutable).toLowerCase()==='msedgewebview2.exe'&&!/[\r\n\0]/.test(expectedExecutable),'webview-browser-path')
  const bindPath="if ($p.ExecutablePath -ine '"+expectedExecutable.replaceAll("'","''")+"') { return 'webview-browser-path' }"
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

async function attachWindows(app, port, base, stop, exe, expectedExecutable) {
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
    async move(x, y) {
      requireThat(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && await evaluate(`!!document.elementFromPoint(${x},${y})`), 'owned-pointer-point')
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    },
    async wheelUp(x, y, steps) {
      requireThat(Number.isFinite(x) && Number.isFinite(y) && Number.isInteger(steps) && steps > 0 && steps <= 20 && await evaluate(`!!document.elementFromPoint(${x},${y})`), 'owned-wheel-point')
      // xterm consumes Chromium's legacy wheelDeltaY as notches, even
      // when CDP deltaY is a large pixel value. Deliver actual discrete
      // notches just as the owned X11 path does, not one oversized event.
      for (let i=0;i<steps;i++) {
        await send('Input.dispatchMouseEvent', {type:'mouseWheel',x,y,deltaX:0,deltaY:-120,button:'none',buttons:0})
        if(i+1<steps) await delay(12)
      }
    },
    async wheelDown(x, y) {
      requireThat(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && await evaluate(`!!document.elementFromPoint(${x},${y})`), 'owned-wheel-point')
      await send('Input.dispatchMouseEvent', {type:'mouseWheel',x,y,deltaX:0,deltaY:120,button:'none',buttons:0})
    },
    async pointerDown(x, y) {
      requireThat(Number.isFinite(x) && Number.isFinite(y) && await evaluate(`!!document.elementFromPoint(${x},${y})`), 'owned-pointer-point')
      await send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1})
      return {transport:'webview2-cdp',ownedClient:true,rootMatch:null}
    },
    async pointerUp(x, y) {
      requireThat(Number.isFinite(x) && Number.isFinite(y), 'owned-pointer-point')
      await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1})
    },
    async heldEnter(observed) {
      const evt = {key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,modifiers:0}
      try {
        await send('Input.dispatchKeyEvent', {type:'keyDown', ...evt,text:'\r'})
        for(let i=0;i<5;i++){await delay(60);await send('Input.dispatchKeyEvent',{type:'keyDown',...evt,text:'\r',autoRepeat:true})}
        await until('trusted-repeat', observed, 2500)
      } finally {await send('Input.dispatchKeyEvent',{type:'keyUp',...evt})}
    },
    async asciiKey(k) {
      requireThat(/^[a-z ]$/.test(k),'unsupported-key')
      const vk=k===' '?32:k.toUpperCase().charCodeAt(0),code=k===' '?'Space':'Key'+k.toUpperCase()
      for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:k,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers:0,text:type==='keyDown'?k:''})
    },
    text: text => send('Input.insertText', { text }),
    async key(chord) {
      const key = chord === 'Control+Shift+F6' ? 'F6' : chord === 'Shift+Tab' ? 'Tab' : chord === 'Control+a' ? 'a' : chord === 'Space' ? ' ' : chord
      const vk = { Enter: 13, Escape: 27, F6: 117, Tab: 9, Home:36, End:35, ArrowDown:40, ArrowUp:38, ' ':32, a:65 }[key]
      requireThat(vk, 'unsupported-key')
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key, code: key===' '?'Space':key==='a'?'KeyA':key, windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk, modifiers: key === 'F6' ? 10 : chord === 'Shift+Tab' ? 8 : chord==='Control+a'?2:0,
          text: type === 'keyDown' && key === 'Enter' ? '\r' : type==='keyDown'&&key===' '?' ':'' })
      }
    },
    resize(width, height) {
      ps(`Add-Type -Name Window -Namespace Smoke -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int hgt, uint flags);'
        $h=(Get-Process -Id ${app.pid}).MainWindowHandle
        if (!$h -or ![Smoke.Window]::SetWindowPos($h,0,0,0,${width},${height},4)) { throw 'resize' }`)
    },
    socketState: () => socket.readyState,
    requestClose(start) {
      requireThat(typeof start==='string'&&/^[1-9]\d{0,18}$/.test(start),'owned-close-start')
      ps(`$p=Get-Process -Id ${app.pid};try{$null=$p.Handle;$expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(exe).toString('base64')}'));$c=Get-CimInstance Win32_Process -Filter 'ProcessId=${app.pid}' -Property ProcessId,CreationDate;if(!$c -or !$c.CreationDate -or [string]($c.CreationDate.ToUniversalTime().Ticks) -cne '${start}' -or $p.Path -cne $expected -or !$p.MainWindowHandle -or !$p.CloseMainWindow()){throw 'owned-close'};if(!$p.WaitForExit(10000)){throw 'normal-close-timeout'}}finally{$p.Dispose()}`)
    },
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  }
}

export function confirmButton(row,n){requireThat(n===1||n===2,'confirmation-button-index');return `${row} .next-step-confirm > button:nth-of-type(${n})`}
async function procIdentity(pid){
  try{const raw=await readFile(`/proc/${pid}/stat`,'utf8'),f=raw.slice(raw.lastIndexOf(') ')+2).trim().split(/\s+/)
    requireThat(/^\d+$/.test(f[19])&&/^\d+$/.test(f[2]),'driver-process-identity')
    return {pid,group:Number(f[2]),state:f[0],start:f[19]}
  }catch(error){if(['ENOENT','ESRCH'].includes(error.code))return null;throw error}
}
async function liveProcessGroup(group){
  const live=[]
  for(const name of await readdir('/proc'))if(/^\d+$/.test(name)){
    try{const p=await procIdentity(Number(name));if(p&&p.group===group&&!['Z','X'].includes(p.state))live.push(p.pid)}
    catch(error){if(!['EACCES','EPERM'].includes(error.code))throw error}
  }
  return live.sort((a,b)=>a-b)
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
    move(xp, yp) {
      requireThat(Number.isFinite(xp) && Number.isFinite(yp) && xp >= 0 && yp >= 0 && x('getwindowfocus') === window && Number(x('getwindowpid', window)) === pid, 'gtk-owned-pointer')
      x('mousemove','--window',window,Math.round(xp),Math.round(yp))
    },
    wheelUp(xp,yp,steps) {
      requireThat(Number.isInteger(steps)&&steps>0&&steps<=20&&Number.isFinite(xp)&&Number.isFinite(yp)&&xp>=0&&yp>=0&&x('getwindowfocus')===window&&Number(x('getwindowpid',window))===pid,'gtk-owned-wheel')
      x('mousemove','--window',window,Math.round(xp),Math.round(yp));x('click','--repeat',steps,'--delay','12','4')
    },
    wheelDown(xp,yp) {
      requireThat(Number.isFinite(xp)&&Number.isFinite(yp)&&xp>=0&&yp>=0&&x('getwindowfocus')===window&&Number(x('getwindowpid',window))===pid,'gtk-owned-wheel')
      x('mousemove','--window',window,Math.round(xp),Math.round(yp));x('click','5')
    },
    // The disabled control needs actual native input. Only this Linux route
    // uses the atomic proof helper; Windows CDP press/release is unchanged.
    async disabledPress(point) {
      const expected={window:Number(window),pid,x:Math.round(point.x),y:Math.round(point.y),
        width:point.width,height:point.height}
      const env={DISPLAY:process.env.DISPLAY,XAUTHORITY:process.env.XAUTHORITY,PATH:'/usr/bin:/bin',LC_ALL:'C'}
      for(const key of ['GITHUB_ACTIONS','RUNNER_ENVIRONMENT','RUNNER_OS','RUNNER_ARCH','GITHUB_REPOSITORY',
        'GITHUB_EVENT_NAME','GITHUB_RUN_ATTEMPT','GITHUB_REF'])if(process.env[key])env[key]=process.env[key]
      const run=(file,args,timeout=500,maxBuffer=16384)=>execFileSync(file,args.map(String),{
        encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer,env,stdio:['ignore','pipe','ignore']}).trim()
      let stage='preflight',readback
      try{
        requireThat(env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&
          env.RUNNER_OS==='Linux'&&env.RUNNER_ARCH==='X64'&&env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&
          env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_RUN_ATTEMPT==='1'&&
          /^refs\/heads\/dot\/proof-next-steps-native-[a-z0-9-]+-once$/.test(env.GITHUB_REF||'')&&
          typeof env.XAUTHORITY==='string'&&env.XAUTHORITY.startsWith('/'),'gtk-hosted-display')
        const auth=await lstat(env.XAUTHORITY),interfaces=(await readFile('/proc/net/dev','utf8')).split('\n').filter(l=>l.includes(':')).map(l=>l.split(':',1)[0].trim())
        requireThat(auth.isFile()&&!auth.isSymbolicLink()&&auth.uid===process.getuid()&&(auth.mode&0o077)===0&&
          interfaces.length===1&&interfaces[0]==='lo','gtk-isolated-display')
        requireThat(point.dpr===1&&point.hit===true&&Number.isFinite(point.x)&&Number.isFinite(point.y)&&
          [expected.width,expected.height,expected.x,expected.y].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=8192)&&
          expected.x<expected.width&&expected.y<expected.height&&
          /^:[1-9]\d{0,3}(?:\.0)?$/.test(env.DISPLAY||'')&&typeof env.XAUTHORITY==='string'&&
          await realpath('/proc/'+pid+'/exe')===exe,'gtk-owned-pointer')
        const nativeX=(...args)=>run('/usr/bin/xdotool',args)
        requireThat(Number(nativeX('getwindowfocus'))===expected.window&&Number(nativeX('getwindowpid',window))===pid,'gtk-owned-pointer')
        stage='move';nativeX('mousemove','--window',window,expected.x,expected.y)
        stage='xdotool-readback';Object.assign(expected,parseX11Location(nativeX('getmouselocation','--shell')))
        // xdotool's default getwindowfocus resolves the nearest WM_CLASS;
        // -f returns raw XGetInputFocus. The helper must prove their exact
        // relationship under the same grab, not assume their IDs are equal.
        const id=(...args)=>{const v=nativeX(...args);requireThat(/^[1-9]\d{0,9}$/.test(v)&&Number(v)<=0xffffffff,'gtk-focus-readback');return Number(v)}
        expected.xdotoolFocus=id('getwindowfocus')
        expected.xdotoolRawFocus=id('getwindowfocus','-f')
        expected.xdotoolOwner=id('getwindowpid',window)
        requireThat(expected.xdotoolFocus===expected.window&&expected.xdotoolOwner===pid&&
          Number.isSafeInteger(expected.xdotoolRawFocus)&&expected.xdotoolRawFocus>1&&expected.xdotoolRawFocus<=0xffffffff,'gtk-focus-readback')
        // Never press via a second transport. XQueryPointer and the actual
        // down/up pair execute under a short server grab in one X connection.
        stage='xlib-xtest'
        const helper=fileURLToPath(new URL('./next-steps-x11-press.py',import.meta.url))
        const args=['-B',helper,...['window','pid','x','y','width','height','xdotoolWindow','rootX','rootY','screen','xdotoolFocus','xdotoolRawFocus','xdotoolOwner'].map(k=>expected[k])]
        readback=JSON.parse(run('/usr/bin/python3',args,2000))
        requireThat(readback?.ok===true,'gtk-pointer-refused')
        stage='receipt';validateX11PressProof(readback,expected)
        return {transport:'x11-owned-xtest',ownedClient:true,rootMatch:true,readback}
      }catch(error){
        const failure=new Error('gtk-pointer-'+stage)
        // The helper emits only bounded numeric/boolean diagnostics and fixed
        // failure codes. Suppress shell exception/stdout and arbitrary text.
        failure.pointerDiagnostic={stage,expected}
        if(readback?.schema===3&&typeof readback.ok==='boolean'&&JSON.stringify(readback).length<=16384)
          failure.pointerDiagnostic.readback=readback
        throw failure
      }
    },
    async heldEnter(observed) {
      requireThat(x('getwindowfocus') === window,'gtk-foreground')
      try {x('keydown','Return');await until('trusted-repeat', observed, 3500)} finally {x('keyup','Return')}
    },
    asciiKey(k) {
      requireThat(/^[a-z ]$/.test(k)&&x('getwindowfocus')===window&&Number(x('getwindowpid',window))===pid,'gtk-owned-key')
      x('key',k===' '?'space':k)
    },
    text: async text => {
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      // xterm's helper textarea is not an ordinary WebDriver text field.
      if (/^[a-z]+$/.test(text)) x('type', '--', text)
      else await post(await element('document.activeElement') + '/value', { text })
    },
    key(key) {
      const chord = { Enter: 'Return', Escape: 'Escape', Tab:'Tab', Space:'space', Home:'Home',End:'End',ArrowDown:'Down',ArrowUp:'Up','Control+a':'ctrl+a', 'Control+Shift+F6': 'ctrl+shift+F6' }[key]
      requireThat(chord || key === 'Shift+Tab', 'unsupported-key')
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      if (key === 'Shift+Tab') {
        requireThat(Number(x('getwindowpid', window)) === pid, 'gtk-window')
        // Match the stock GTK diagnostic's balanced physical chord. Release
        // Tab before ShiftLeft, including on an unsuccessful injection.
        try {
          x('keydown', 'Shift_L')
          try { x('keydown', 'Tab') } finally { x('keyup', 'Tab') }
        } finally { x('keyup', 'Shift_L') }
        requireThat(x('getwindowfocus') === window && Number(x('getwindowpid', window)) === pid, 'gtk-foreground')
        return
      }
      x('key', chord)
    },
    resize: (width, height) => post('/window/rect', { x: 30, y: 30, width, height }),
    requestClose() {
      requireThat(x('getwindowfocus')===window&&Number(x('getwindowpid',window))===pid,'gtk-owned-close')
      x('key','alt+F4')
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

export async function launch(root, env, exe, expectedExecutable) {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(windows ? exe : '/usr/bin/WebKitWebDriver', windows ? [] : ['--host=127.0.0.1', `--port=${port}`], {
    cwd: root, stdio: 'ignore', detached: !windows,
    env: windows ? { ...env, WEBVIEW2_USER_DATA_FOLDER: join(root, 'wv-data'),
      WEBVIEW2_BROWSER_EXECUTABLE_FOLDER:win32.dirname(expectedExecutable),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--disable-background-networking --disable-component-update --force-device-scale-factor=1 --remote-debugging-port=${port}`
    } : { ...env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true' },
  })
  await once(child, 'spawn')
  let driverIdentity=null,driverPath=null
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
    if(!windows){
      driverIdentity=await procIdentity(child.pid);driverPath=await realpath('/usr/bin/WebKitWebDriver')
      requireThat(driverIdentity&&driverIdentity.group===child.pid&&await realpath(`/proc/${child.pid}/exe`)===driverPath,'driver-process-identity')
    }
    const host = windows ? await attachWindows(child, port, base, stop, exe, expectedExecutable) : await attachLinux(child, port, base, exe, stop)
    return { ...host, async closeNormally(proveOldActorsGone, rootStart) {
      requireThat(typeof proveOldActorsGone==='function','pre-transport-proof-required')
      await host.requestClose(rootStart)
      await until('normal-desktop-close', async () => {
        if(windows)return child.exitCode!==null
        try{return await realpath(`/proc/${host.pid}/exe`)!==exe}catch(error){if(error.code==='ENOENT')return true;throw error}
      },15000)
      if(windows)requireThat(child.exitCode===0&&child.signalCode===null,'normal-desktop-exit')
      // Critical: prove all captured old Desktop/WebView identities are gone
      // BEFORE touching the driver transport. A failed proof is never a
      // normal exit. The driver's failure-cleanup group kill is not used here.
      const observed=windows?{pid:host.pid,start:rootStart,exitCode:child.exitCode,signalCode:child.signalCode,observedAtMs:Date.now()}:null
      const started=performance.now()
      requireThat(await proveOldActorsGone(observed,started)===true,'pre-transport-actor-zero')
      if(windows){
        await stop.disconnect?.();stop.disconnect=undefined
        return {preTransportActorZero:true,desktopExit:'exit-0',otherDriverGroupMembers:null,driverOnlyDisposed:null}
      }
      // Independently require the owned detached driver's group has no live
      // non-driver members. Then dispose ONLY that exact verified driver PID,
      // never SIGKILL its group on the success path. Check no live group member
      // after disposal too. No fabricated Linux Desktop exit code.
      await until('pre-transport-driver-alone',async()=>{const members=await liveProcessGroup(child.pid);return members.every(p=>p===child.pid)},15000)
      const current=await procIdentity(child.pid)
      stop.disconnect=undefined
      if(current&&!['Z','X'].includes(current.state)){
        requireThat(driverIdentity&&current.start===driverIdentity.start&&current.group===child.pid&&child.exitCode===null&&child.signalCode===null&&await realpath(`/proc/${child.pid}/exe`)===driverPath,'driver-only-disposal-owner')
        requireThat(child.kill('SIGTERM'),'driver-only-disposal')
      }
      await until('driver-only-disposed',()=>child.exitCode!==null||child.signalCode!==null,10000)
      requireThat((await liveProcessGroup(child.pid)).length===0,'driver-group-leak')
      return {preTransportActorZero:true,desktopExit:'observed-exited',otherDriverGroupMembers:0,driverOnlyDisposed:true}
    }, async stop() {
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
