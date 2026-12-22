import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product584 = '43c1e9b290775112d8d8a7acb908eb5c3172d544'
export const tree584 = '8f61084eb469891450de49e8ade0c40a91e79b5b'
export const witness584 = 'dot/proof-584-launch-native'
const model = 'fixture/ReasonCase'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function launch584Metadata(read, agent) {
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

export function parseLaunch584Receipt(name, contents, desktopPid) {
  const suffix = /^launch-584-terminal-([1-9]\d*)-([0-9]+)$/.exec(name)
  const row = /^([1-9]\d*) (model-only|fixed|auto|rejected-(?:pty|argv|cwd|session-dir))\r?\n$/.exec(contents)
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

export async function launch584({ host, root, settings, exe, receiver, record }) {
  const wait = (code, expression) => until('launch-584-' + code, () => host.evaluate(
    `(${origin}) && ${appTitle} && (${expression})`,
  ))
  const tabs = "document.querySelectorAll('.terminal-tab').length"
  const workspace = join(root, 'workspace')
  const expectedPath = comparablePath(workspace, windows)
  const atHome = `document.hasFocus() &&
    (${comparablePath})(${q('.workspace-heading .workspace-path span')}?.textContent, ${windows})===${JSON.stringify(expectedPath)}`
  const sessionDir = join(root, 'sessions'), history = new Map()
  const originalSettings = await readFile(settings)
  const fingerprint = async () => { const s = await stat(settings, { bigint: true }); return [s.dev, s.ino, s.mtimeNs, s.ctimeNs].join(':') }
  const originalStamp = await fingerprint()
  const seeded = await readdir(sessionDir, { withFileTypes: true })
  requireThat(seeded.length === 2 && seeded.every(entry => entry.isFile() && entry.name.endsWith('.jsonl')),
    'launch-584-history-fixture')
  for (const entry of seeded) history.set(entry.name, await readFile(join(sessionDir, entry.name)))

  async function unchanged(started) {
    requireThat((await readFile(settings)).equals(originalSettings), 'launch-584-settings-changed')
    requireThat(await fingerprint() === originalStamp, 'launch-584-settings-rewritten')
    const entries = await readdir(sessionDir, { withFileTypes: true })
    const extra = entries.filter(entry => !history.has(entry.name))
    requireThat(entries.length === history.size + Number(started) && extra.length === Number(started) &&
      (!started || extra[0].isDirectory() && (await readdir(join(sessionDir, extra[0].name))).length === 0),
    'launch-584-history-entries')
    for (const [name, before] of history) {
      requireThat(entries.some(entry => entry.name === name && entry.isFile()) &&
        (await readFile(join(sessionDir, name))).equals(before), 'launch-584-history-bytes')
    }
  }

  requireThat(Number.isSafeInteger(host.pid) && host.pid > 0 &&
    host.engine === (windows ? 'WebView2' : 'WebKitGTK'), 'launch-584-owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Launch584 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Launch584.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Launch584.Window]::GetForegroundWindow() -ne $h) { [void][Launch584.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Launch584.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('launch-584-foreground')
    }
  }
  async function receipts(expected) {
    const files = (await readdir(root, { withFileTypes: true })).filter(file => file.name.startsWith('launch-584-terminal-'))
    requireThat(files.length <= expected.length && files.every(file => file.isFile()), 'launch-584-duplicate-receipt')
    if (files.length !== expected.length) return false
    const rows = []
    for (const f of files) {
      const body = await readFile(join(root, f.name), 'utf8')
      if (!body.endsWith('\n')) return false
      const row = parseLaunch584Receipt(f.name, body, host.pid)
      requireThat(row, 'launch-584-receipt-format')
      const rejected = row.mode.startsWith('rejected-')
      requireThat(!rejected, 'launch-584-' + row.mode)
      rows.push(row)
    }
    requireThat(rows.map(row => row.mode).sort().join() === [...expected].sort().join() &&
      new Set(rows.map(row => row.pid)).size === rows.length, 'launch-584-requested-argv')
    const pids = await ownedReceiverPids(host.pid, receiver)
    return pids.length === rows.length && rows.every(row => pids.includes(row.pid))
  }

  // Changing the native list selection is not a launch. Enter goes through the
  // owned WebView2 CDP input / foreground-checked isolated X11 input, not JS.
  const selector = '.project-preset-actions > select'
  const launch = '.project-preset-actions > button[title]'
  const modes = []
  await host.resize(1040, 710)
  await wait('initial', `${atHome} && ${tabs}===0 && ${q(selector)}?.value==='' && !${q(launch)} &&
    Math.abs(innerWidth-1040)<=50 && Math.abs(innerHeight-710)<=90`)
  for (const [name, , label, mode] of cases584) {
    if (modes.length) await host.click('.workspace-overview-button')
    await wait('home', `${atHome} && ${tabs}===${modes.length} && ${q(selector)}?.disabled===false`)
    const selected = await host.evaluate(`(${origin}) && ${appTitle} && ${atHome} &&
      ((s) => {if (!(s instanceof HTMLSelectElement) || s.disabled ||
        [...s.options].map(o=>o.value).join('|')!=='|Fixed|Explicit|Inherited') return false;
        s.value=${JSON.stringify(name)}; s.dispatchEvent(new Event('change',{bubbles:true})); return s.value===${JSON.stringify(name)};
      })(${q(selector)})`)
    requireThat(selected, 'launch-584-choose')
    const summary = model + ' · ' + label
    const text = 'Launch: ' + name + ' · ' + summary
    await wait('visible-before-enter', `${atHome} && ${tabs}===${modes.length} &&
      (${button584})(${JSON.stringify(launch)},${JSON.stringify(text)},${JSON.stringify(summary)})`)
    await until('launch-584-no-start-on-select', () => receipts(modes), 3000)
    await unchanged(modes.length > 0)
    await wait('focused-for-key', `${atHome} && ${q(selector)}?.value===${JSON.stringify(name)} &&
      document.activeElement===${q(launch)} && ${q(launch)}?.textContent===${JSON.stringify(text)}`)
    record('launch-584-pre-enter-' + mode)
    await host.key('Enter')
    modes.push(mode)
    await until('launch-584-one-pty', () => receipts(modes))
    await wait('tab', `${tabs}===${modes.length} && !!${q('.terminal-pane.is-active')}`)
    await delay(350)
    requireThat(await receipts(modes), 'launch-584-final-owned')
    await unchanged(true)
    record('launch-584-after-enter-' + mode)
  }
  return { status: 'passed', preview: ['High', 'Automatic', 'OMP default'],
    seenAt: 'before focused native Enter', receiverModes: modes, singularPerEnter: true,
    unchangedSettingsBytesAndFileStamp: true, unchangedHistory: true }
}

// A different selector case, a skipped title, collapsed row or clipped text
// must not become positive evidence. Scroll and focus only this owned control.
export function button584(css, text, summary) {
  const nodes = document.querySelectorAll(css), el = nodes[0]
  if (nodes.length !== 1 || !(el instanceof HTMLButtonElement) || el.disabled ||
    el.title !== summary || el.textContent !== text || el.innerText !== text ||
    document.fonts.status !== 'loaded' || !document.hasFocus()) return false
  el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
  el.focus({preventScroll:true})
  const b = el.getBoundingClientRect(), range = document.createRange()
  range.selectNodeContents(el)
  const rendered = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0)
  return document.activeElement === el && b.width > 5 && b.height > 5 && b.left >= 0 && b.top >= 0 &&
    b.right <= innerWidth+1 && b.bottom <= innerHeight+1 && rendered.length > 0 &&
    getComputedStyle(el).visibility === 'visible' && Number(getComputedStyle(el).opacity) > 0 &&
    el.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2)) &&
    rendered.every(r => r.left >= b.left-1 && r.right <= b.right+1 && r.top >= b.top-1 && r.bottom <= b.bottom+1)
}

export const cases584 = [
  ['Fixed', 'high', 'High', 'fixed'],
  ['Explicit', 'auto', 'Automatic', 'auto'],
  ['Inherited', null, 'OMP default', 'model-only'],
]
export function seedPresets584(path, onWindows) {
  if (!isAbsolute(path) && !/^[A-Za-z]:[\\/]/.test(path)) throw new Error('launch-584-workspace')
  return { [comparablePath(path,onWindows)]: cases584.map(([name,thinkingLevel]) =>
    ({ name, model: { selector: model, thinkingLevel } })) }
}
