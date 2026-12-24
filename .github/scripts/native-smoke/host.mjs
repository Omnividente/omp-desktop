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
      if (reply.error) throw Object.assign(new Error('cdp-command'), { proofCdpMethod: method })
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
    async axName(selector){
      requireThat(/^\.saved-work-tabs-list li:nth-child\([1-5]\) \.saved-work-tabs-(resume|remove)$/.test(selector),'ax-selector')
      const root=(await send('DOM.getDocument',{depth:0})).root
      const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector})
      requireThat(Number.isSafeInteger(nodeId)&&nodeId>0,'ax-node')
      const node=(await send('DOM.describeNode',{nodeId})).node
      const rows=(await send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false})).nodes
      const matches=rows.filter(v=>v.backendDOMNodeId===node.backendNodeId)
      requireThat(matches.length===1&&!matches[0].ignored&&typeof matches[0].name?.value==='string','ax-node')
      return {role:matches[0].role?.value,name:matches[0].name.value}
    },
    async cancelLeaseDialog(){
      const exe=app.spawnfile
      requireThat(typeof exe==='string'&&win32.isAbsolute(exe)&&win32.basename(exe).toLowerCase()==='omp-desktop.exe'&&!/[\r\n\0]/.test(exe),'dialog-owner')
      const exeLiteral="'"+exe.replaceAll("'","''")+"'"
      const systemRoot=process.env.SystemRoot,powershell=win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
      requireThat(win32.isAbsolute(systemRoot)&&win32.isAbsolute(powershell),'windows-powershell')
      await until('lease-dialog-cancel',()=>{
        requireThat(app.exitCode===null,'desktop-exit')
        const script=`$ErrorActionPreference='Stop';Add-Type -AssemblyName UIAutomationClient;Add-Type -AssemblyName UIAutomationTypes
Add-Type -Name Window -Namespace Restore613 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${app.pid};if($p.Path -ine ${exeLiteral}){throw 'desktop-owner'}
$h=[Restore613.Window]::GetForegroundWindow();[uint32]$owner=0
if(!$h -or ![Restore613.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne ${app.pid}){return 'waiting'}
$dlg=[System.Windows.Automation.AutomationElement]::FromHandle($h)
if(!$dlg -or $dlg.Current.Name -cne 'Recover session ownership'){return 'waiting'}
if($dlg.Current.IsOffscreen -or $dlg.Current.ProcessId -ne ${app.pid} -or $dlg.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window){throw 'dialog'}
$bt=[System.Windows.Automation.AndCondition]::new(
 [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Cancel'),
 [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))
$bs=@($dlg.FindAll([System.Windows.Automation.TreeScope]::Descendants,$bt))
if($bs.Count -ne 1 -or !$bs[0].Current.IsEnabled -or $bs[0].Current.IsOffscreen -or $bs[0].Current.ProcessId -ne ${app.pid}){throw 'cancel'}
$pattern=$bs[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke();'cancelled'`
        const v=command(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script])
        requireThat(['waiting','cancelled'].includes(v),'dialog-result');return v==='cancelled'
      })
    },

    async halfKey(key,down){
      const spec={End:[35,'End'],Enter:[13,'Enter'],Space:[32,' ']}[key];requireThat(spec&&typeof down==='boolean','unsupported-key')
      await send('Input.dispatchKeyEvent',{type:down?'keyDown':'keyUp',key:spec[1],code:key,windowsVirtualKeyCode:spec[0],nativeVirtualKeyCode:spec[0],
        ...(down && {text:key==='Enter'?'\r':key==='Space'?' ':''})})
    },
    async halfPointer(point,down){
      requireThat(Number.isInteger(point?.x)&&Number.isInteger(point.y)&&typeof down==='boolean','click-target')
      if(down)await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point})
      await send('Input.dispatchMouseEvent',{type:down?'mousePressed':'mouseReleased',...point,button:'left',buttons:down?1:0,clickCount:1})
    },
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
      const vk = { Enter: 13, Escape: 27, Tab: 9, Space: 32, F6: 117 }[key]
      requireThat(vk, 'unsupported-key')
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key:key==='Space'?' ':key, code:key, windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk, modifiers: key === 'F6' ? 10 : 0,
          text: type === 'keyDown' && key === 'Enter' ? '\r' : type === 'keyDown' && key === 'Space' ? ' ' : '' })
      }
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
    async axName(selector){
      requireThat(/^\.saved-work-tabs-list li:nth-child\([1-5]\) \.saved-work-tabs-(resume|remove)$/.test(selector),'ax-selector')
      const uri=endpoint+await element('document.querySelector('+JSON.stringify(selector)+')')
      const probe=async suffix=>{
        const reply=await fetch(uri+suffix,{redirect:'error',signal:AbortSignal.timeout(10000)})
        const value=(await reply.json()).value
        if(!reply.ok&&['unknown command','unsupported operation'].includes(value?.error))return null
        requireThat(reply.ok&&typeof value==='string','ax-driver');return value
      }
      const role=await probe('/computedrole');if(role===null)return {unsupported:true}
      const name=await probe('/computedlabel');return name===null?{unsupported:true}:{role,name}
    },
    async cancelLeaseDialog(){
      requireThat(await realpath('/proc/'+pid+'/exe')===exe,'lease-dialog-owner')
      const dialog=await until('lease-dialog',()=>{
        let result;try{result=x('search','--all','--onlyvisible','--pid',pid,'--name','^Recover session ownership$')}catch(e){if(e.status===1)return false;throw e}
        requireThat(/^\d+$/.test(result)&&Number(x('getwindowpid',result))===pid&&x('getwindowname',result)==='Recover session ownership','lease-dialog-owner')
        return x('getwindowfocus')===result&&result
      })
      // Only a verified visible native dialog in the disposable Desktop PID.
      requireThat(await realpath('/proc/'+pid+'/exe')===exe&&Number(x('getwindowpid',dialog))===pid&&x('getwindowfocus')===dialog&&x('getwindowname',dialog)==='Recover session ownership','lease-dialog-owner')
      x('key','--window',dialog,'Escape')
    },

    async halfKey(key,down){
      const value={End:'\uE010',Enter:'\uE007',Space:'\uE00D'}[key];requireThat(value&&typeof down==='boolean'&&x('getwindowfocus')===window,'gtk-foreground')
      await post('/actions',{actions:[{type:'key',id:'waiting-keys',actions:[{type:down?'keyDown':'keyUp',value}]}]})
    },
    async halfPointer(point,down){
      requireThat(Number.isInteger(point?.x)&&Number.isInteger(point.y)&&typeof down==='boolean'&&x('getwindowfocus')===window,'gtk-foreground')
      await post('/actions',{actions:[{type:'pointer',id:'waiting-mouse',parameters:{pointerType:'mouse'},actions:[
        ...(down?[{type:'pointerMove',duration:0,origin:'viewport',...point}]:[]),{type:down?'pointerDown':'pointerUp',button:0}]}]})
    },
    click: async selector => post(await element(`document.querySelector(${JSON.stringify(selector)})`) + '/click', {}),
    text: async text => {
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      // xterm's helper textarea is not an ordinary WebDriver text field.
      if (/^[a-z]+$/.test(text)) x('type', '--', text)
      else await post(await element('document.activeElement') + '/value', { text })
    },
    key(key) {
      const chord = { Enter: 'Return', Escape: 'Escape', Tab:'Tab', Space:'space', 'Control+Shift+F6': 'ctrl+shift+F6' }[key]
      requireThat(chord, 'unsupported-key')
      requireThat(x('getwindowfocus') === window, 'gtk-foreground')
      x('key', chord)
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
    let action='already-exited'
    try {
      await stop.disconnect?.()
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        if (windows && expectedExecutable !== undefined) {
          // libuv signals the ORIGINAL CreateProcess handle, never a PID lookup.
          // The outer exclusive Job verifies the whole owned group after this.
          action=child.kill('SIGKILL')?'original-handle':'exit-confirmed'
        } else if (windows) command('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)])
        else process.kill(-child.pid, 'SIGKILL')
      }
      await until('shutdown', () => child.exitCode !== null || child.signalCode !== null)
    }
    return action
  }
  try {
    const host = windows ? await attachWindows(child, port, base, stop, expectedExecutable) : await attachLinux(child, port, base, exe, stop)
    return { ...host, ...(expectedExecutable !== undefined && {proofPort:port}), async stop() {
      const stopped=await stop()
      if (!windows) await until('desktop-shutdown', async () => {
        try { return await realpath(`/proc/${host.pid}/exe`) !== exe } catch (error) {
          if (error.code === 'ENOENT') return true
          throw error
        }
      })
      return stopped
    } }
  } catch (error) {
    if (windows) return failWindowsAttach(error, stop)
    await stop()
    throw error
  }
}
