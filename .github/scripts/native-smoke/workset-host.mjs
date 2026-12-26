// The public dot/proof-540-combined-linux and dot/proof-546-transcript probes use
// these transports. No dev server, JS bridge calls, DOM mutations or storage access.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, readlink, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

async function attachWindows(app, port, base, stop, exe) {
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
    requestClose() {
      ps(`$p=Get-Process -Id ${app.pid};$expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(exe).toString('base64')}'));if($p.Path -cne $expected -or !$p.MainWindowHandle -or !$p.CloseMainWindow()){throw 'owned-close'};if(!$p.WaitForExit(10000)){throw 'normal-close-timeout'}`)
    },
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  }
}

// Verify bounded actual server evidence, using the same read-only X11/XRes
// observer independently exercised on stock WebKitGTK and overlay controls.
// No xdotool WINDOW heuristic (it can report an Openbox ancestor frame).
const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i])
const fields=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&same(Object.keys(o).sort(),keys.slice().sort())
const ints=(v,n,min,max)=>Array.isArray(v)&&v.length===n&&v.every(x=>Number.isSafeInteger(x)&&x>=min&&x<=max)
const xid=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff
const point=(v)=>ints(v,2,-4096,4096)
export function validateX11Observation(n,expectedWindow,x,y){
  const chain=v=>Array.isArray(v)&&v.length>=1&&v.length<=16&&v.every(xid)&&new Set(v).size===v.length&&v.at(-1)===n.root
  requireThat(fields(n,['accepted','predicates','owner','root','size','border','origin','local','roundedLocal','expectedRoot','actualRoot','ownerChain','xresVersion','pointer','focus'])&&xid(n.owner)&&xid(n.root)&&n.owner!==n.root&&n.owner===expectedWindow,'gtk-x11-shape')
  requireThat(chain(n.ownerChain)&&n.ownerChain[0]===n.owner&&ints(n.size,2,1,4096)&&Number.isSafeInteger(n.border)&&n.border>=0&&n.border<=128&&point(n.origin)&&point(n.expectedRoot)&&ints(n.actualRoot,2,0,4096),'gtk-x11-shape')
  requireThat(Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&y>=0&&x<=4096&&y<=4096&&same(n.local,[x,y])&&same(n.roundedLocal,[Math.round(x),Math.round(y)])&&ints(n.xresVersion,2,0,100)&&(n.xresVersion[0]>1||n.xresVersion[0]===1&&n.xresVersion[1]>=2),'gtk-x11-shape')
  const p=n.predicates
  requireThat(fields(p,['ownerPid','localInside','translated','rootPointExact','pointerOwned','focusOwned'])&&Object.values(p).every(v=>typeof v==='boolean')&&typeof n.accepted==='boolean','gtk-x11-shape')
  requireThat(p.rootPointExact===same(n.actualRoot,n.expectedRoot)&&p.translated===same(n.expectedRoot,n.origin.map((v,i)=>v+n.roundedLocal[i]))&&p.localInside===n.local.every((v,i)=>0<=v&&v<n.size[i]&&0<=n.roundedLocal[i]&&n.roundedLocal[i]<n.size[i]),'gtk-x11-coordinates')
  for(const kind of ['pointer','focus']){
    const q=n[kind]
    requireThat(fields(q,['relation','chain','sameClient','pidClass','owned'])&&typeof q.sameClient==='boolean'&&typeof q.owned==='boolean'&&Array.isArray(q.chain),'gtk-x11-shape')
    if(!q.chain.length){
      requireThat(kind==='focus'&&q.relation==='none'&&q.pidClass==='none'&&!q.sameClient&&!q.owned,'gtk-x11-relation')
    }else{
      requireThat(chain(q.chain)&&['root','owner','foreign','unknown'].includes(q.pidClass),'gtk-x11-relation')
      const tip=q.chain[0],at=q.chain.indexOf(n.owner),inside=at>=0
      requireThat(!inside||same(q.chain.slice(at),n.ownerChain),'gtk-x11-ancestry')
      const relation=tip===n.root?'root':tip===n.owner?'client':inside?'child':n.ownerChain.includes(tip)?'ancestor-frame':q.sameClient||q.pidClass==='owner'?'same-client-outside':'foreign'
      requireThat((q.pidClass==='root')===(tip===n.root)&&(!q.sameClient||q.pidClass!=='foreign')&&(tip!==n.root||!q.sameClient)&&(tip!==n.owner||q.sameClient&&(!p.ownerPid||q.pidClass==='owner')),'gtk-x11-relation')
      requireThat(q.relation===relation&&q.owned===(inside&&(q.sameClient||q.pidClass==='owner')),'gtk-x11-relation')
    }
    requireThat(p[kind+'Owned']===q.owned,'gtk-x11-ownership')
  }
  requireThat(n.accepted===Object.values(p).every(Boolean),'gtk-x11-accepted')
  return n
}
const x11Helper=fileURLToPath(new URL('./workset-x11-owner.py',import.meta.url))
const observerErrors=new Set(['observer-arguments','display','display-root','xres-unavailable','x11-error','query-tree','tree-identity','tree-depth','geometry','translate','query-pointer','pointer-moved','pointer-tree','pointer-depth','pointer-chain-changed','xres-clients','xres-client-count','xres-client-range','xres-client-ambiguous','xres-client-id','xres-client-id-count','xres-client-id-shape','owner-resource','observer-error'])
function pointerError(code,probe){const e=new Error(code);e.pointerProbe=probe;throw e}
export function readX11Pointer(window,pid,x,y,run=spawnSync){
  const expectedWindow=Number(window)
  requireThat(xid(expectedWindow)&&Number.isSafeInteger(pid)&&pid>0&&pid<=0x7fffffff&&Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&x<=4096&&y>=0&&y<=4096,'gtk-owned-pointer')
  const child=run('/usr/bin/python3',['-B','-I',x11Helper,String(expectedWindow),String(pid),String(x),String(y)],{encoding:'utf8',timeout:10000,maxBuffer:16384,env:{DISPLAY:process.env.DISPLAY,...(process.env.XAUTHORITY?{XAUTHORITY:process.env.XAUTHORITY}:{}),PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:['ignore','pipe','pipe']})
  if(child.error||child.status!==0||child.signal!==null||typeof child.stdout!=='string'||typeof child.stderr!=='string'||child.stderr.length||child.stdout.length>16384) pointerError('gtk-x11-helper',{status:'transport',code:child.error?.code==='ETIMEDOUT'?'timeout':child.error?.code==='ENOBUFS'?'output-limit':'child-failed'})
  let r
  try{r=JSON.parse(child.stdout)}catch{pointerError('gtk-x11-helper',{status:'transport',code:'json'})}
  if(fields(r,['status','code'])&&r.status==='error'&&observerErrors.has(r.code))pointerError('gtk-x11-helper',r)
  if(!(fields(r,['status','observation'])&&r.status==='observed'))pointerError('gtk-x11-helper',{status:'transport',code:'shape'})
  let n
  try{n=validateX11Observation(r.observation,expectedWindow,x,y)}catch{pointerError('gtk-x11-helper',{status:'transport',code:'shape'})}
  // Preserve actual bounded enum/booleans/coordinates only, never raw shell output.
  if(!n.accepted)pointerError('gtk-pointer-position',{status:'observed',observation:n})
  return {transport:'x11-res-root-client',ownedClient:true,rootMatch:true,desktopPid:pid,clientWindow:expectedWindow,observation:n}
}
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
  const desktopIdentity=await procIdentity(pid)
  requireThat(desktopIdentity&&!['Z','X'].includes(desktopIdentity.state)&&await realpath(`/proc/${pid}/exe`)===exe,'gtk-desktop-identity')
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
    async pointerDown(xp,yp) {
      requireThat(Number.isFinite(xp)&&Number.isFinite(yp)&&xp>=0&&yp>=0&&x('getwindowfocus')===window&&Number(x('getwindowpid',window))===pid,'gtk-owned-pointer')
      x('mousemove','--window',window,Math.round(xp),Math.round(yp))
      const current=await procIdentity(pid)
      requireThat(current&&current.start===desktopIdentity.start&&current.group===desktopIdentity.group&&!['Z','X'].includes(current.state)&&await realpath(`/proc/${pid}/exe`)===exe,'gtk-desktop-identity')
      // Last readback before actual mousedown is the direct X server, not
      // xdotool getmouselocation's WM_STATE inference. It checks exact root
      // coordinates, actual deepest pointer AND focus ownership/ancestry,
      // and the XRes owner PID bound to this captured Desktop instance.
      const proof=readX11Pointer(window,pid,xp,yp)
      try{x('mousedown','1')}catch(error){try{x('mouseup','1')}catch{};throw error}
      return proof
    },
    pointerUp() { x('mouseup','1') },
    async heldEnter(observed) {
      requireThat(x('getwindowfocus') === window,'gtk-foreground')
      try {x('keydown','Return');await until('trusted-repeat', observed, 3500)} finally {x('keyup','Return')}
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
    const host = windows ? await attachWindows(child, port, base, stop, exe) : await attachLinux(child, port, base, exe, stop)
    return { ...host, async closeNormally(proveOldActorsGone) {
      requireThat(typeof proveOldActorsGone==='function','pre-transport-proof-required')
      await host.requestClose()
      await until('normal-desktop-close', async () => {
        if(windows)return child.exitCode!==null
        try{return await realpath(`/proc/${host.pid}/exe`)!==exe}catch(error){if(error.code==='ENOENT')return true;throw error}
      },15000)
      if(windows)requireThat(child.exitCode===0&&child.signalCode===null,'normal-desktop-exit')
      // Critical: prove all captured old Desktop/WebView identities are gone
      // BEFORE touching the driver transport. A failed proof is never a
      // normal exit. The driver's failure-cleanup group kill is not used here.
      requireThat(await proveOldActorsGone()===true,'pre-transport-actor-zero')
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
