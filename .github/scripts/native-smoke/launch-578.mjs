import { readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product578 = '7c6f169f86c4e31f3ce2e38504659fb9fff6945c'
export const tree578 = 'a9b74c80dfe85dc41d6a1421766ab2144c7ca01e'
export const witness578 = 'dot/proof-578-launch-native'
const model = 'fixture/reason'
const requested = `Requested at launch: ${model} · High`
const open = '.workspace-heading .workspace-one-time-launch'
const ordinary = '.workspace-heading .workspace-new'
const modal = '.one-time-launch-dialog[role="dialog"]'
const start = modal + ' .one-time-launch-start'
const cancel = modal + ' footer .secondary'
const focus = css => `document.activeElement===${q(css)}`
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function launch578Metadata(read, agent) {
  const path = value => windows ? normalize(value).toLowerCase() : normalize(value)
  const catalog = text => {
    const models = JSON.parse(text).models
    return Array.isArray(models) && models.length === 1 && models[0].provider === 'fixture' &&
      models[0].id === 'reason' && models[0].kind === 'chat' && models[0].reasoning === true &&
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

export function parseLaunch578Receipt(name, contents, desktopPid) {
  const suffix = /^launch-578-terminal-([1-9]\d*)-([0-9]+)$/.exec(name)
  const row = /^([1-9]\d*) (default|explicit|rejected-(?:pty|argv|cwd|session-dir))\r?\n$/.exec(contents)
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

// Pure DOM predicates evaluated in the real renderer; only dimensions leave it.
function modalGeometry(size, expectedPath, onWindows, comparePath) {
  const dialog = document.querySelectorAll('.one-time-launch-dialog[role="dialog"]')
  if (document.fonts.status !== 'loaded' || !document.hasFocus() || dialog.length !== 1 ||
      Math.abs(innerWidth - size[0]) > 50 || Math.abs(innerHeight - size[1]) > 90) return false
  const panel = dialog[0], fields = [...panel.querySelectorAll('select')]
  const accept = panel.querySelector('.one-time-launch-start'), reject = panel.querySelector('footer .secondary')
  const title = document.getElementById(panel.getAttribute('aria-labelledby'))
  const desc = document.getElementById(panel.getAttribute('aria-describedby'))
  const path = panel.querySelector('code')
  if (document.activeElement !== panel || panel.getAttribute('aria-modal') !== 'true' ||
      !panel.contains(title) || title.textContent !== 'Model and reasoning…' ||
      !panel.contains(desc) || desc.textContent !== 'For this new session only. Settings and saved presets stay unchanged.' ||
      comparePath(path?.textContent, onWindows) !== expectedPath || fields.length !== 2 ||
      fields[0].labels?.[0]?.firstElementChild?.textContent !== 'Model' ||
      fields[1].labels?.[0]?.firstElementChild?.textContent !== 'Reasoning' ||
      fields[0].value !== '' || fields[0].disabled || fields[1].value !== '' ||
      !fields[1].disabled || !accept?.disabled || !reject || reject.disabled) return false

  const box = panel.getBoundingClientRect()
  if (box.left < 0 || box.top < 0 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1 ||
      panel.scrollWidth > panel.clientWidth + 1 || panel.scrollHeight > panel.clientHeight + 1) return false
  const nodes = [title, desc, path, ...fields, accept, reject]
  const boxes = nodes.map(node => node.getBoundingClientRect())
  for (const [i, node] of nodes.entries()) {
    const b = boxes[i], style = getComputedStyle(node)
    if (b.width < 5 || b.height < 5 || b.left < box.left || b.top < box.top ||
        b.right > box.right || b.bottom > box.bottom || style.visibility !== 'visible' ||
        Number(style.opacity) <= 0 ||
        !node.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)) ||
        boxes.slice(0, i).some(other => b.left < other.right - 1 && b.right > other.left + 1 &&
          b.top < other.bottom - 1 && b.bottom > other.top + 1)) return false
  }
  return { width: innerWidth, height: innerHeight, dialogWidth: Math.round(box.width) }
}

function chooseDom(css, value) {
  const matches = document.querySelectorAll(css), element = matches[0]
  if (!document.hasFocus() || matches.length !== 1 || !(element instanceof HTMLSelectElement) ||
      element.disabled || element.getClientRects().length !== 1 ||
      !element.closest('[role="dialog"][aria-modal="true"]')) return false
  const options = [...element.options].filter(option => option.value === value)
  if (options.length !== 1 || options[0].disabled || options[0].hidden || getComputedStyle(options[0]).display === 'none') return false
  element.value = value
  element.dispatchEvent(new Event('change', { bubbles: true }))
  return element.value === value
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

export async function launch578({ host, root, settings, exe, receiver, record }) {
  const wait = (code, expression) => until('launch-578-' + code, () => host.evaluate(
    `(${origin}) && ${appTitle} && (${expression})`,
  ))
  const tabs = "document.querySelectorAll('.terminal-tab').length"
  const workspace = join(root, 'workspace')
  const expectedPath = comparablePath(workspace, windows)
  const atHome = `document.hasFocus() &&
    (${comparablePath})(${q('.workspace-heading .workspace-path span')}?.textContent, ${windows})===${JSON.stringify(expectedPath)}`
  const sessionDir = join(root, 'sessions'), history = new Map()
  const originalSettings = await readFile(settings)
  const seeded = await readdir(sessionDir, { withFileTypes: true })
  requireThat(seeded.length === 2 && seeded.every(entry => entry.isFile() && entry.name.endsWith('.jsonl')),
    'launch-578-history-fixture')
  for (const entry of seeded) history.set(entry.name, await readFile(join(sessionDir, entry.name)))

  async function unchanged(started) {
    requireThat((await readFile(settings)).equals(originalSettings), 'launch-578-settings-changed')
    const entries = await readdir(sessionDir, { withFileTypes: true })
    const extra = entries.filter(entry => !history.has(entry.name))
    requireThat(entries.length === history.size + Number(started) && extra.length === Number(started) &&
      (!started || extra[0].isDirectory() && (await readdir(join(sessionDir, extra[0].name))).length === 0),
    'launch-578-history-entries')
    for (const [name, before] of history) {
      requireThat(entries.some(entry => entry.name === name && entry.isFile()) &&
        (await readFile(join(sessionDir, name))).equals(before), 'launch-578-history-bytes')
    }
  }

  requireThat(Number.isSafeInteger(host.pid) && host.pid > 0 &&
    host.engine === (windows ? 'WebView2' : 'WebKitGTK'), 'launch-578-owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Launch578 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Launch578.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Launch578.Window]::GetForegroundWindow() -ne $h) { [void][Launch578.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Launch578.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('launch-578-foreground')
    }
  }
  const ready = `${atHome} && ${q(open)}?.disabled===false && ${q(ordinary)}?.disabled===false &&
    ${q(open)}.previousElementSibling===${q(ordinary)}`
  await wait('ready', `${ready} && ${tabs}===0`)
  async function receipts(expected) {
    const files = (await readdir(root, { withFileTypes: true })).filter(file => file.name.startsWith('launch-578-terminal-'))
    requireThat(files.length <= expected.length && files.every(file => file.isFile()), 'launch-578-duplicate-receipt')
    if (files.length !== expected.length) return false
    const rows = []
    for (const f of files) {
      const body = await readFile(join(root, f.name), 'utf8')
      if (!body.endsWith('\n')) return false
      const row = parseLaunch578Receipt(f.name, body, host.pid)
      requireThat(row, 'launch-578-receipt-format')
      const rejected = row.mode.startsWith('rejected-')
      requireThat(!rejected, 'launch-578-' + row.mode)
      rows.push(row)
    }
    requireThat(rows.map(row => row.mode).sort().join() === [...expected].sort().join() &&
      new Set(rows.map(row => row.pid)).size === rows.length, 'launch-578-requested-argv')
    const pids = await ownedReceiverPids(host.pid, receiver)
    return pids.length === rows.length && rows.every(row => pids.includes(row.pid))
  }

  // Use only the two actual native selects. Options are chosen with an owned DOM
  // change because WebView2's OS popup is not in the CDP renderer. Modal buttons
  // still use the stock CDP/WebDriver pointer implementation.
  const input = (index, value) => host.evaluate(`(${origin}) && ${appTitle} && ${atHome} &&
    (${chooseDom})(${JSON.stringify(modal + ` label:nth-of-type(${index + 1}) select`)}, ${JSON.stringify(value)})`)
  async function choosePair() {
    requireThat(await input(0, model), 'launch-578-model-option')
    await wait('effort-option-ready', `${q(modal + ' label:nth-of-type(2) select')}?.disabled===false`)
    requireThat(await input(1, 'high'), 'launch-578-effort-option')
    await wait('start-ready', `${q(start)}?.disabled===false && ${tabs}===0`)
    await until('launch-578-before-confirm-start', () => receipts([]), 3000)
  }

  const sizes = []
  for (const size of [[1040, 710], [1400, 880]]) {
    await host.resize(...size)
    await wait('size', `${ready} && Math.abs(innerWidth-${size[0]})<=50 && Math.abs(innerHeight-${size[1]})<=90`)
    await host.click(open)
    sizes.push(await wait('dialog-layout', `(${modalGeometry})(${JSON.stringify(size)},${JSON.stringify(expectedPath)},${windows},(${comparablePath}))`))
    await choosePair()
    if (sizes.length === 1) {
      await host.click(cancel)
      await wait('cancel-focus', `!${q(modal)} && ${tabs}===0 && ${focus(open)}`)
      await delay(350)
      await until('launch-578-cancel-start', () => receipts([]), 3000)
      await unchanged(false)
      record('launch-578-cancelled')
    }
  }
  requireThat(sizes[1].width > sizes[0].width, 'launch-578-distinct-viewport')

  await host.click(start)
  await until('launch-578-explicit-pty', () => receipts(['explicit']))
  await wait('pending-pair', `${tabs}===1 && !${q(modal)} &&
    ${q('.terminal-pane.is-active')} && ${q('.session-thinking-select')}?.disabled===true &&
    ${q('.session-thinking-select')}.value==='' &&
    ${q('.session-startup-request[role="status"]')}?.textContent===${JSON.stringify(requested)} &&
    ${q('.session-controls')}?.getAttribute('aria-describedby')===${q('.session-startup-request')}?.id`)
  await unchanged(true)
  record('launch-578-explicit-pending')

  await host.click('.workspace-overview-button')
  await wait('default-home', `${ready} && ${tabs}===1`)
  await host.click(ordinary)
  await until('launch-578-default-pty', () => receipts(['explicit', 'default']))
  await wait('default-unmodified', `${tabs}===2 && !${q(modal)} && ${q('.terminal-pane.is-active')} &&
    ${q('.session-thinking-select')}?.disabled===true && ${q('.session-thinking-select')}.value==='' &&
    !${q('.session-startup-request')}`)
  await delay(350)
  requireThat(await receipts(['explicit', 'default']), 'launch-578-final-owned')
  await unchanged(true)
  return { status: 'passed', sizes, selection: 'owned-dom-change', actions: 'owned-renderer-pointer',
    cancelledWithoutPty: true, explicitPtys: 1, ordinaryPtys: 1, requestedPending: true, unchangedSettingsAndHistory: true }
}
