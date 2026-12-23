import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product589 = '15953127b4859a1e0da9562197e705e8a735a3d6'
export const tree589 = '479fea28aa976bede0bb98bd8bbd9a9450c5fad6'
export const witness589 = 'dot/proof-589-declared-native'
const model = 'fixture/ReasonCase'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function launch589Metadata(read, agent) {
  const path = value => windows ? normalize(value).toLowerCase() : normalize(value)
  const catalog = text => {
    const models = JSON.parse(text).models
    return Array.isArray(models) && models.length === 1 && models[0].provider === 'fixture' &&
      models[0].id === 'ReasonCase' && models[0].kind === 'chat' && models[0].reasoning === true &&
      Array.isArray(models[0].thinking) && models[0].thinking.join(',') === 'medium,high'
  }
  const checks = [
    ['version', ['--version'], text => text === '19.8.6'],
    ['agentPath', ['config','path'], text => isAbsolute(text) && path(text) === path(agent)],
    ['configJson', ['config','list','--json'], text => JSON.parse(text).modelRoles.default === model + ':medium'],
    ['configText', ['config','list'], text => text === 'modelRoles = ' + model + ':medium'],
    ['catalogList', ['models','--json','--kind','all'], catalog],
    ['catalogRefresh', ['models','refresh','--json','--kind','all'], catalog],
    ['usage', ['usage','--json'], text => text === '{}'],
    ['update', ['update','--check'], text => text === 'Fixture updates disabled'],
  ]
  return Object.fromEntries(checks.map(([name, args, valid]) => {
    let output
    try { output = read(args).trim() } catch { return [name, 'command-failed'] }
    try { return [name, valid(output) ? 'ok' : 'invalid-response'] }
    catch { return [name, 'invalid-response'] }
  }))
}

export function parseLaunch589Receipt(name, contents, desktopPid) {
  const suffix = /^launch-589-terminal-([1-9]\d*)-([0-9]+)$/.exec(name)
  const row = /^([1-9]\d*) (ordinary|rejected-(?:pty|argv|cwd|session-dir))\r?\n$/.exec(contents)
  const pid = Number(row?.[1])
  return suffix && Number(suffix[1]) === desktopPid && Number.isSafeInteger(pid) && pid !== desktopPid
    ? { pid, mode: row[2] }
    : null
}

// Windows discovery may preserve different case/separator spelling than Node.
// This is comparison only; the receiver independently requires canonical paths.
function comparablePath(path, onWindows) {
  return typeof path !== 'string' ? null : onWindows ? path.replaceAll(String.fromCharCode(92), '/').toLowerCase() : path
}

async function ownedReceiverPids(desktopPid, receiver) {
  if (windows) {
    const output = ps(`$rows=@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${desktopPid}' |
      Where-Object { $_.ExecutablePath -ieq ${literal(receiver)} });
      $rows | ForEach-Object { $_.ProcessId }`)
    return output ? output.split(/\s+/).map(Number) : []
  }
  const tasks = `/proc/${desktopPid}/task`
  const pids = new Set()
  for (const tid of await readdir(tasks)) {
    if (!/^\d+$/.test(tid)) continue
    const children = await readFile(join(tasks, tid, 'children'), 'utf8')
      .catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    for (const pid of children.trim().split(/\s+/)) {
      if (/^[1-9]\d*$/.test(pid) && await realpath(`/proc/${pid}/exe`).catch(() => null) === receiver) pids.add(Number(pid))
    }
  }
  return [...pids]
}

// Captured before preflight or Desktop startup, not from already rendered Home.
// settings load may tighten ACLs, so do not equate its initial ctime with content.
export async function seedBaseline589(settings, sessionDir) {
  const entries = await readdir(sessionDir, {withFileTypes:true})
  requireThat(entries.length === 2 && entries.every(e => e.isFile() && e.name.endsWith('.jsonl')),
    'launch-589-history-fixture')
  const history = new Map()
  for (const {name} of entries) {
    const path = join(sessionDir,name)
    history.set(name,{bytes:await readFile(path),stamp:await fileStamp(path)})
  }
  return {settingsBytes:await readFile(settings),settingsStamp:await fileStamp(settings,false),history}
}

export async function baselineUnchanged589(settings, sessionDir, before, started) {
  requireThat((await readFile(settings)).equals(before.settingsBytes), 'launch-589-settings-changed')
  requireThat(await fileStamp(settings,false) === before.settingsStamp, 'launch-589-settings-rewritten')
  const entries = await readdir(sessionDir,{withFileTypes:true})
  const extra = entries.filter(e => !before.history.has(e.name))
  requireThat(entries.length === before.history.size + Number(started) && extra.length === Number(started) &&
    (!started || extra[0].isDirectory() && (await readdir(join(sessionDir,extra[0].name))).length === 0),
    'launch-589-history-entries')
  for (const [name, original] of before.history) {
    const path = join(sessionDir,name)
    requireThat(entries.some(e => e.name === name && e.isFile()) &&
      (await readFile(path)).equals(original.bytes) && await fileStamp(path) === original.stamp,
      'launch-589-history-changed')
  }
}

export async function launch589({ host, root, settings, exe, receiver, record, declaration, baseline }) {
  const wait = (code, expression) => until('launch-589-' + code, () => host.evaluate(
    `(${origin}) && ${appTitle} && (${expression})`,
  ))
  const tabs = "document.querySelectorAll('.terminal-tab').length"
  const workspace = join(root, 'workspace')
  const expectedPath = comparablePath(workspace, windows)
  const atHome = `document.hasFocus() &&
    (${comparablePath})(${q('.workspace-heading .workspace-path span')}?.textContent, ${windows})===${JSON.stringify(expectedPath)}`
  const sessionDir = join(root,'sessions')
  const postOpenSettingsStamp = await fileStamp(settings)
  async function unchanged(started) {
    requireThat((await readFile(declaration.path)).equals(declaration.bytes) &&
      await fileStamp(declaration.path) === declaration.stamp, 'launch-589-file-changed')
    await baselineUnchanged589(settings, sessionDir, baseline, started)
    requireThat(await fileStamp(settings) === postOpenSettingsStamp, 'launch-589-settings-rewritten')
  }

  requireThat(Number.isSafeInteger(host.pid) && host.pid > 0 &&
    host.engine === (windows ? 'WebView2' : 'WebKitGTK'), 'launch-589-owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Launch589 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Launch589.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Launch589.Window]::GetForegroundWindow() -ne $h) { [void][Launch589.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Launch589.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('launch-589-foreground')
    }
  }
  async function receipts(expected) {
    const files = (await readdir(root, { withFileTypes: true })).filter(file => file.name.startsWith('launch-589-terminal-'))
    requireThat(files.length <= expected.length && files.every(file => file.isFile()), 'launch-589-duplicate-receipt')
    if (files.length !== expected.length) return false
    const rows = []
    for (const f of files) {
      const body = await readFile(join(root, f.name), 'utf8')
      if (!body.endsWith('\n')) return false
      const row = parseLaunch589Receipt(f.name, body, host.pid)
      requireThat(row, 'launch-589-receipt-format')
      const rejected = row.mode.startsWith('rejected-')
      requireThat(!rejected, 'launch-589-' + row.mode)
      rows.push(row)
    }
    requireThat(rows.map(row => row.mode).sort().join() === [...expected].sort().join() &&
      new Set(rows.map(row => row.pid)).size === rows.length, 'launch-589-requested-argv')
    const pids = await ownedReceiverPids(host.pid, receiver)
    return pids.length === rows.length && rows.every(row => pids.includes(row.pid))
  }

  await host.resize(1040, 710)
  // The verifier only reads the DOM. No bridge calls, scripted events or focus.
  const before = `${atHome} && ${tabs}===0 && (${card589})(${JSON.stringify(declaration.selector)})`
  await wait('card-before-new', before)
  await until('launch-589-no-start-on-preview', () => receipts([]), 3000)
  await unchanged(false)
  await wait('card-before-click', before)
  record('launch-589-card-before-new')
  await host.click('.workspace-heading .workspace-new')
  await until('launch-589-one-pty', () => receipts(['ordinary']))
  await wait('tab', `${tabs}===1 && !!${q('.terminal-pane.is-active')}`)
  await delay(350)
  requireThat(await receipts(['ordinary']), 'launch-589-final-owned')
  await unchanged(true)
  record('launch-589-after-one-new')
  return { status: 'passed', projectDeclarationVisibleBeforeNew: true,
    sourceLabelAndRuntimeDisclaimerVisible: true, oneOwnedPty: true, requestedModelOrThinking: false,
    unchangedProjectConfigBytesAndStamp: true, unchangedSettingsBytesAndMtimeSinceSeed: true, unchangedHistorySinceSeed: true }
}

async function fileStamp(path, includeCtime = true) {
  const s = await stat(path, { bigint: true })
  return [s.dev,s.ino,s.size,s.mtimeNs,...(includeCtime ? [s.ctimeNs] : [])].join(':')
}

export async function seedDeclaration589(workspace, nonce) {
  requireThat(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(nonce), 'launch-589-fixture')
  // Only the project file carries this randomized selector; the inert metadata
  // says fixture/ReasonCase:medium. The production card must not echo the latter.
  const selector = 'project/Case-' + nonce.slice(0,8)
  const bytes = Buffer.from('modelRoles:\n  default: ' + selector + '\ndefaultThinkingLevel: low\n')
  const dir = join(workspace,'.omp'), path = join(dir,'config.yml')
  await mkdir(dir,{mode:0o700})
  await writeFile(path,bytes,{flag:'wx',mode:0o600})
  return {path,selector,bytes,stamp:await fileStamp(path)}
}

// Stringified into the owned native view. Verify actual visible text ranges,
// separately for the filename, selector, level and disclaimer, not title/ARIA alone.
export function card589(selector) {
  if (!document.hasFocus() || document.fonts.status !== 'loaded') return false
  const cards = document.querySelectorAll('.workspace-heading .workspace-launch-declaration')
  const keys = document.querySelectorAll('.workspace-heading .workspace-new')
  const card = cards[0], button = keys[0]
  if (cards.length !== 1 || keys.length !== 1 || !(button instanceof HTMLButtonElement) ||
    !card.id || button.disabled || button.innerText !== 'New session' ||
    button.getAttribute('aria-describedby') !== card.id || document.getElementById(card.id) !== card) return false
  const fields = [...card.children], expected = ['Read from .omp/config.yml',
    'Model selector: ' + selector,'Default reasoning level: low','OMP selects the active settings at startup.']
  const codes = [...card.querySelectorAll('code')]
  if (fields.length !== 4 || !fields.every((node,i) => node.innerText === expected[i]) ||
    codes.length !== 3 || !codes.every((node,i) => node.textContent === ['.omp/config.yml',selector,'low'][i])) return false
  // The shipped fixture uses solid sRGB theme colors. Accept only an opaque
  // resolved ink color on the actual text container. A transparent inline code
  // still owns hit tests and a text rect, even when all of its glyphs disappear.
  const opaque = s => /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i.test(s) ||
    /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*1(?:\.0+)?\s*\)$/i.test(s)
  const show = (node) => {
    const walk = document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
    let text, seen = false
    while ((text = walk.nextNode())) {
      if (!text.textContent.trim()) continue
      const style = getComputedStyle(text.parentElement)
      const fill = style.getPropertyValue('-webkit-text-fill-color').trim().toLowerCase()
      if (!opaque(style.color) || (fill !== '' && fill !== 'currentcolor' && !opaque(fill))) return false
      for (let ancestor = text.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor)
        if (css.visibility !== 'visible' || Number(css.opacity) !== 1 || css.display === 'none') return false
      }
      const range = document.createRange()
      range.selectNodeContents(text)
      const rects = [...range.getClientRects()]
      if (!rects.length) return false
      for (const r of rects) {
        if (r.width <= 0 || r.height <= 0 || r.left < 0 || r.top < 0 ||
          r.right > innerWidth || r.bottom > innerHeight) return false
        const y = (r.top+r.bottom)/2
        if (![r.left + Math.min(1,r.width/2), (r.left+r.right)/2, r.right - Math.min(1,r.width/2)].every(
          x => text.parentElement.contains(document.elementFromPoint(x,y)))) return false
      }
      seen = true
    }
    return seen
  }
  return fields.every(show) && show(button)
}
