import { readFile, readdir, stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until } from './host.mjs'

export const focusProduct = 'd55c24750ec8d2f990c9a3e75fd97f4462fbbbc4'
export const focusTree = '91132929dd1dfcb4fad8a44c6da3bc5d294fc73a'
export const focusBranch = 'dot/proof-564-focus-r4'
const cue = '.session-effort-help button[aria-label="Focus terminal"]'
const terminal = '.terminal-pane.is-active .xterm-helper-textarea'
const controls = '.terminal-meta .session-controls[tabindex="-1"]'
const select = '.terminal-meta .session-thinking-select'
const q = selector => `document.querySelector(${JSON.stringify(selector)})`
const literal = value => `'${value.replaceAll("'", "''")}'`

export function exactInput(bytes, entered = false) {
  return entered ? bytes.equals(Buffer.from([13])) : bytes.length === 0
}

export function exactTrace(actual, expected) {
  return Array.isArray(actual) && JSON.stringify(actual) === JSON.stringify(expected)
}

// Actual prelaunch commands for the inert receiver. The optional bundled-agent
// export is deliberately unsupported; Desktop records that as a warning only.
export function focusMetadataPreflight(read, expectedAgent) {
  const path = value => win32.normalize(value).toLowerCase()
  const catalog = text => {
    const models = JSON.parse(text).models
    return Array.isArray(models) && models.length === 1 && models[0].provider === 'fixture' &&
      models[0].id === 'reason' && models[0].kind === 'chat' && models[0].reasoning === true &&
      Array.isArray(models[0].thinking) && models[0].thinking.join(',') === 'medium,high'
  }
  const checks = [
    ['version', ['--version'], text => text === '19.8.6'],
    ['configJson', ['config','list','--json'], text => JSON.parse(text).modelRoles.default === 'fixture/reason'],
    ['configText', ['config','list'], text => text === 'modelRoles = fixture/reason'],
    ['agentPath', ['config','path'], text => win32.isAbsolute(text) && path(text) === path(expectedAgent)],
    ['catalogRefresh', ['models','refresh','--json','--kind','all'], catalog],
    ['catalogList', ['models','--json','--kind','all'], catalog],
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

export function boundedFocusFixture(state) {
  return {
    appTitle: state?.appTitle === true, appOrigin: state?.appOrigin === true,
    soleTab: state?.soleTab === true, activeXterm: state?.activeXterm === true,
    effort: ['absent','disabled-empty','disabled-set','enabled-empty','enabled-set'].includes(state?.effort)
      ? state.effort : 'unknown',
    cue: ['absent','hidden','visible'].includes(state?.cue) ? state.cue : 'unknown',
  }
}

export function focusFixtureReady(state) {
  return state.appTitle && state.appOrigin && state.soleTab && state.activeXterm &&
    state.effort === 'disabled-empty' && state.cue === 'visible'
}

function exactRegularEntries(entries, expected) {
  const names = new Set(expected)
  return entries.length === names.size && entries.every(entry => entry.isFile() && names.delete(entry.name))
}

export function exactFocusReceipts(entries, id) {
  const receipt = /^(?:resumed-|focus-(?:bytes|pid)-)?terminal-[0-9]+-[0-9]+$/
  return exactRegularEntries(entries.filter(entry => receipt.test(entry.name)),
    [id, `resumed-${id}`, `focus-bytes-${id}`, `focus-pid-${id}`])
}

export function exactFocusHistory(entries, journals, resumed) {
  // The product creates the exact resumed journal's sidecar before PTY spawn.
  // The lock file is deliberately retained even on clean unlock; do not read it.
  return journals.includes(resumed) && exactRegularEntries(entries, [...journals, `${resumed}.omp-desktop.lock`])
}

// Own HWND activation only. All later keyboard and pointer input is scoped to the
// exact WebView2 CDP target identified by the stock host; never the OS input queue.
function prime(host, exe) {
  try {
    ps(`Add-Type -Name Window -Namespace Focus564 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $p.Refresh(); $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Focus564.Window]::IsWindowVisible($h) -or [Focus564.Window]::IsIconic($h) -or
  ![Focus564.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned Desktop' }
if ([Focus564.Window]::GetForegroundWindow() -ne $h) { [void][Focus564.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Focus564.Window]::GetForegroundWindow() -ne $h) { throw 'foreground denied' }`)
  } catch { throw new Error('focus-delivery-foreground') }
}

export async function focus564({ host, root, sessionDir, sessionName, exe, receiver, startTab, record, noteFixture }) {
  const wait = (code, expression) => until(code, () => host.evaluate(expression))
  requireThat(host.engine === 'WebView2' && typeof host.focusEnter === 'function' &&
    Number.isSafeInteger(host.pid) && host.pid > 0, 'focus-delivery-owned-app')
  prime(host, exe)
  await wait('focus-delivery-document-focus', "document.hasFocus() && location.origin === 'http://tauri.localhost'")
  const seeded = await readdir(sessionDir, { withFileTypes: true })
  requireThat(seeded.length === 2 && seeded.every(entry => entry.isFile() && entry.name.endsWith('.jsonl')) &&
    seeded.some(entry => entry.name === sessionName), 'focus-history-fixture')
  const history = new Map()
  for (const { name } of seeded) history.set(name, await readFile(join(sessionDir, name)))
  const id = await startTab(1, '.session-item:has(.session-select[aria-label="Cobalt report"]) .session-play[title="Resume session"]')
  requireThat(new RegExp(`^terminal-${host.pid}-[0-9]+$`).test(id) &&
    await readFile(join(root, `resumed-${id}`), 'utf8') === sessionName, 'focus-owned-journal')
  const pid = Number(await readFile(join(root, `focus-pid-${id}`), 'utf8'))
  requireThat(Number.isSafeInteger(pid) && pid > 0, 'focus-pty-pid')
  const owned = () => requireThat(ps(`$p=@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${host.pid}' |
    Where-Object { $_.ExecutablePath -ieq ${literal(receiver)} });
    if($p.Count -ne 1 -or $p[0].ProcessId -ne ${pid}) { throw 'not sole owned receiver' }; 'owned'`) === 'owned', 'focus-owned-pty')
  owned()
  let fixtureState = boundedFocusFixture()
  try {
    await until('focus-active-fixture', async () => {
      fixtureState = boundedFocusFixture(await host.evaluate(`(() => {
        const effort = ${q(select)}, cue = ${q(cue)};
        return {
          appTitle: document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'),
          appOrigin: location.origin === 'http://tauri.localhost',
          soleTab: document.querySelectorAll('.terminal-tab').length === 1,
          activeXterm: !!${q(terminal)},
          effort: !effort ? 'absent' : (effort.disabled ? 'disabled-' : 'enabled-') + (effort.value === '' ? 'empty' : 'set'),
          cue: !cue ? 'absent' : (cue.getClientRects().length > 0 ? 'visible' : 'hidden'),
        };
      })()`))
      return focusFixtureReady(fixtureState)
    })
  } finally { noteFixture(fixtureState) }
  const raw = join(root, `focus-bytes-${id}`)
  const quiet = async () => {
    await delay(350)
    requireThat(exactInput(await readFile(raw)), 'focus-observed-unexpected-bytes')
  }
  await wait('focus-delivery-observer', `(() => {
    const o = window.__focus564 = { keys: [], clicks: 0, cueBlur: 0 };
    ${q(cue)}.addEventListener('blur', ev => { if (ev.isTrusted) o.cueBlur++; });
    for (const type of ['keydown', 'keyup']) document.addEventListener(type, ev => {
      if (ev.isTrusted && ev.key === 'Enter' && ev.code === 'Enter' && o.keys.length < 24) {
        const target = ev.target === ${q(cue)} ? 'cue' : ev.target === ${q(terminal)} ? 'pty' :
          ev.target === ${q(controls)} ? 'controls' : 'other';
        o.keys.push([type, ev.repeat, target]);
      }
    }, true);
    document.addEventListener('click', ev => { if (ev.isTrusted && ${q(cue)}?.contains(ev.target)) o.clicks++; }, true);
    return true;
  })()`)
  const hasFocus = name => `document.hasFocus() && document.activeElement===${q(name)}`
  const position = name => wait('focus-delivery-position', `(() => { ${q(name)}.focus({preventScroll:true});
    return ${hasFocus(name)}; })()`)
  const observeFocus = async target => {
    const present = await host.evaluate(`document.hasFocus() ? document.activeElement===${q(target)} : null`)
    requireThat(present !== null, 'focus-delivery-lost-document-focus')
    return present
  }
  const changedUnexpectedly = async (label, target) =>
    requireThat(await observeFocus(target), `focus-observed-${label}`)
  const send = async (phase, deliver) => {
    requireThat(await host.evaluate("location.origin === 'http://tauri.localhost'"), 'focus-delivery-origin')
    try { await deliver() } catch { throw new Error(`focus-delivery-cdp-${phase}`) }
  }
  const keys = []
  const expectKeys = phase => until(`focus-delivery-${phase}`, async () => exactTrace(await host.evaluate('window.__focus564.keys'), keys))
  let controlStarted = false
  try {
    await quiet()
    await position(cue) // fixture starting position, not CTA activation and not dispatchEvent
    await send('down', () => host.focusEnter('down'))
    keys.push(['keydown', false, 'cue']); await expectKeys('initial-down')
    await changedUnexpectedly('focus-before-click', cue)
    await send('pointer', () => host.click(cue))
    await wait('focus-delivery-held-pointer', 'window.__focus564.clicks === 1')
    await changedUnexpectedly('focus-after-held-click', cue)
    await send('repeat', () => host.focusEnter('repeat'))
    keys.push(['keydown', true, 'cue']); await expectKeys('auto-repeat')
    await changedUnexpectedly('focus-after-repeat', cue)
    await quiet()
    await send('up', () => host.focusEnter('up'))
    keys.push(['keyup', false, 'cue']); await expectKeys('initial-up')
    await until('focus-observed-no-focus-on-release', () => observeFocus(terminal))
    await quiet()
    record('focus-held-and-click')

    await position(cue)
    await send('down', () => host.focusEnter('down'))
    keys.push(['keydown', false, 'cue']); await expectKeys('blur-down')
    const before = await host.evaluate('window.__focus564.cueBlur')
    await position(controls)
    await wait('focus-delivery-dom-blur', `window.__focus564.cueBlur > ${before}`)
    await send('up', () => host.focusEnter('up'))
    keys.push(['keyup', false, 'controls']); await expectKeys('blur-up')
    await changedUnexpectedly('focus-after-blurred-up', controls)
    await quiet()
    await send('pointer', () => host.click(cue))
    await wait('focus-delivery-after-blur-pointer', 'window.__focus564.clicks === 2')
    await until('focus-observed-no-focus-after-blur', () => observeFocus(terminal))
    await quiet()
    record('focus-dom-blur-release')

    owned()
    controlStarted = true
    await send('control', () => host.key('Enter')) // same owned target; the single deliberate Enter used by stock smoke
    keys.push(['keydown', false, 'pty'], ['keyup', false, 'pty']); await expectKeys('positive-enter')
    await until('focus-observed-deliberate-cr-missing', async () => exactInput(await readFile(raw), true))
    await delay(350)
    requireThat(exactInput(await readFile(raw), true), 'focus-observed-final-bytes')
    record('focus-positive-cr')
    requireThat(exactFocusReceipts(await readdir(root, { withFileTypes: true }), id), 'focus-pty-receipt-set')
    requireThat(exactFocusHistory(await readdir(sessionDir, { withFileTypes: true }), [...history.keys()], sessionName),
      'focus-history-layout')
    for (const [name, before] of history) requireThat(before.equals(await readFile(join(sessionDir, name))), 'focus-history-unchanged')
    requireThat(await host.evaluate(`${hasFocus(terminal)} && ${q(select)}?.disabled && ${q(select)}.value === '' &&
      document.querySelectorAll('.terminal-tab').length === 1`), 'focus-toolbar-unchanged')
    owned()
    return { status: 'passed', input: 'owned WebView2 CDP; not OS keyboard', heldEnter: true,
      releaseAfterDomBlur: true, inputBeforeExplicitEnter: 0, explicitInput: '0d', singlePty: true,
      historyUnchanged: true, fixture: 'synthetic raw byte sink; no focus reports enabled' }
  } catch (error) {
    if (!controlStarted) {
      const bytes = await stat(raw).then(file => file.size, () => undefined)
      if (Number.isSafeInteger(bytes)) error.observedBeforeControlBytes = bytes
    }
    // Do not repair input after a failed observation. Stock cleanup stops this owned renderer.
    throw error
  }
}
