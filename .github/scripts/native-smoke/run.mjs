import { beginScenario, completeScenarios, failureCode, identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './host.mjs'
import { clipboardMatches, codeBlock, matchesCode } from './clipboard.mjs'
import { geometry } from './visual/regions.mjs'
import { refresh592, refresh592Metadata, product592, tree592, witness592, seedRefresh592 } from './tab-refresh-592.mjs'

const env = { ...process.env }
const local = process.argv[2] === '--local-linux'
const only592 = process.argv[2] === '--refresh-592'
const hostedOs = windows ? env.RUNNER_OS === 'Windows' : process.platform === 'linux' &&
  env.RUNNER_OS === 'Linux' && /^:\d+$/.test(env.DISPLAY)
if (local) {
  requireThat(!env.GITHUB_ACTIONS && process.platform === 'linux' && /^:\d+$/.test(env.DISPLAY) &&
    env.OMP_DEV_RUN_DIR && await realpath(env.OMP_DEV_RUN_DIR) === process.cwd(), 'local-sandbox')
  env.RUNNER_TEMP = process.cwd()
  env.RUNNER_OS = 'Linux'
  env.SCENARIO ??= 'all'
  env.SOURCE_SHA = execFileSync('git', ['-C', 'product', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  await mkdir('native-evidence')
  await mkdir('native-diagnostics')
} else if (only592) {
  requireThat(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.RUNNER_ARCH === 'X64' && env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' &&
    env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REF === `refs/heads/${witness592}` && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') &&
    env.SOURCE_SHA === product592 && env.SCENARIO === 'Refresh592' && hostedOs && windows && env.NATIVE_592_WV2 &&
    typeof env.NATIVE_592_CONTROL==='string' && dirname(env.NATIVE_592_CONTROL).toLowerCase()===env.RUNNER_TEMP?.toLowerCase() &&
    /^job592-[0-9a-f]{32}$/.test(basename(env.NATIVE_592_CONTROL)), 'refresh-592-admission')
  const git = ref => execFileSync('git', ['-C', 'product', 'rev-parse', ref], { encoding: 'utf8' }).trim()
  requireThat(git('HEAD') === product592 && git('HEAD^{tree}') === tree592, 'refresh-592-product')
} else {
  requireThat(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' && (env.GITHUB_EVENT_NAME === 'workflow_dispatch' ||
      (env.GITHUB_EVENT_NAME === 'schedule' && env.SOURCE_BRANCH === 'main' && env.SOURCE_SHA === env.GITHUB_SHA && env.SCENARIO === 'all')) &&
    env.GITHUB_REF === 'refs/heads/main' && /^[a-f0-9]{40}$/.test(env.SOURCE_SHA) &&
    (windows ? env.RUNNER_OS === 'Windows' : env.RUNNER_OS === 'Linux' && /^:\d+$/.test(env.DISPLAY)), 'hosted-only')
}

const temp = await realpath(env.RUNNER_TEMP)
const root = await mkdtemp(join(temp, 'native-'))
const file = name => join(root, name)
const evidence = name => join(temp, 'native-evidence', name)
const diagnostics = join(temp, 'native-diagnostics', 'steps.json')
const targetDir = local ? env.CARGO_TARGET_DIR : 'product/src-tauri/target'
const exe = await realpath(join(targetDir, 'debug', windows ? 'omp-desktop.exe' : 'omp-desktop'))
const receiver = await realpath(join(temp, windows ? 'receiver.exe' : 'receiver'))
const expectedWebView2 = only592 && windows ? await realpath(env.NATIVE_592_WV2) : undefined
if (expectedWebView2 !== undefined) requireThat(expectedWebView2.toLowerCase() === env.NATIVE_592_WV2.toLowerCase(), 'refresh-592-webview-pin')
const result = {
  ...identity(env, local), status: 'running', scenarios: {}, screenshots: [],
  terminalProgram: 'synthetic offline PTY receiver', updater: 'out-of-scope',
  ...(only592 && { sourceTree: tree592 }),
}
const started = Date.now()
const steps = []
let current, host, settings, appEnv, sessionName, fixture

// Two barriers outside the measurement. Only the supervisor can attest actual Job
// membership and stable process creation times; no PID is used to terminate a process.
async function bindOwned(stage,owners) {
  const d=env.NATIVE_592_CONTROL,req=join(d,'request-'+stage),rx=['a1','a2','b1','b2'].map(key=>owners[key])
  requireThat([1,2].includes(stage) && Number.isInteger(host.proofPort) && rx.every(n=>Number.isSafeInteger(n)&&n>0),'refresh-592-job-bind')
  await writeFile(req+'.tmp',JSON.stringify({node:process.pid,desktop:host.pid,port:host.proofPort,receivers:rx}),{flag:'wx'})
  await rename(req+'.tmp',req)
  await until('refresh-592-job-bind',async()=>{
    try{return await readFile(join(d,'ack-'+stage),'utf8')==='bound'}catch(e){if(e.code==='ENOENT')return false;throw e}
  },20000)
}

function record(step) {
  steps.push({ step, elapsedMs: Date.now() - started })
  save(diagnostics, steps)
  save(evidence('result.json'), result)
}

async function missing(path) {
  try { await lstat(path) } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw new Error('nonempty-profile')
}

async function seed() {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(exe)) hash.update(chunk)
  result.binarySha256 = hash.digest('hex')
  for (const dir of ['workspace', 'sessions', 'agent', 'home', 'tmp', 'config']) {
    await mkdir(file(dir), { mode: 0o700 })
  }
  const keys = windows ? ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'ProgramFiles', 'ProgramFiles(x86)',
    'ProgramW6432', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'USERPROFILE',
    'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH'] : ['DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'USER', 'LOGNAME']
  const proxy = 'http://127.0.0.1:1'
  appEnv = {
    ...Object.fromEntries(keys.filter(k => env[k]).map(k => [k, env[k]])),
    PATH: windows ? `${env.SystemRoot}\\System32;${env.SystemRoot}` : '/usr/bin:/bin',
    HOME: file('home'), TEMP: file('tmp'), TMP: file('tmp'), TMPDIR: file('tmp'),
    OMP_EXECUTABLE: receiver, NATIVE_FIXTURE: root, PI_CODING_AGENT_DIR: file('agent'), CODEX_HOME: file('codex'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost',
    OMP_OFFLINE: '1', NO_UPDATE_NOTIFIER: '1',
  }
  if (only592) appEnv.NATIVE_REFRESH_592 = '1'
  let config = file('config')
  if (windows) {
    // Tauri uses Known Folders, not necessarily APPDATA overrides. Fail closed on
    // anything except a fresh disposable runner. Never read or replace a profile.
    const folders = JSON.parse(ps(`
      if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }
      [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress`))
    requireThat(folders.Home === env.USERPROFILE && folders.Local === env.LOCALAPPDATA && folders.Roaming === env.APPDATA, 'known-folders')
    for (const p of [join(folders.Local, 'com.ompdesk.desktop'), join(folders.Home, '.omp'), join(folders.Home, '.codex')]) await missing(p)
    config = folders.Roaming
  } else {
    Object.assign(appEnv, { XDG_CONFIG_HOME: config, XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'),
      XDG_RUNTIME_DIR: file('tmp'), GDK_BACKEND: 'x11', GDK_SCALE: '1', GDK_DPI_SCALE: '1', LANG: 'C.UTF-8',
      LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1' })
  }
  const folder = join(config, 'com.ompdesk.desktop')
  await mkdir(folder, { mode: 0o700 })
  settings = join(folder, 'settings.json')
  const workspace = file('workspace')
  if (only592) { fixture = await seedRefresh592(workspace,file('sessions'),settings,receiver); return }
  await writeFile(settings, JSON.stringify({ ompExecutable: receiver, sessionRoot: file('sessions'),
    lastWorkspace: workspace, recentWorkspaces: [workspace], language: 'en', railMode: 'expanded',
    desktopTheme: 'dark', completedAnswersExpandFill: false, providerEnv: {} }), { flag: 'wx' })
  for (const [title, text] of [
    ['Cobalt report', '## Native report\n\n```js\n' + codeBlock + '```\n\n| Name | Count |\n| --- | --- |\n| Pear | 42 |'],
    ['Amber notes', 'Unrelated saved text'],
  ]) {
    const timestamp = new Date().toISOString(), id = randomUUID()
    const rows = [
      { type: 'session', version: 3, id, timestamp, cwd: workspace, title, titleSource: 'user' },
      { type: 'message', id: 'a5460001', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.parse(timestamp) } },
    ]
    const name = `${timestamp.replace(/[:.]/g, '-')}_${id}.jsonl`
    if (title === 'Cobalt report') sessionName = name
    await writeFile(file(`sessions/${name}`),
      rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' })
  }
}

const query = selector => `document.querySelector(${JSON.stringify(selector)})`
const count = selector => `document.querySelectorAll(${JSON.stringify(selector)}).length`
const wait = (code, expression) => until(code, () => host.evaluate(expression))
const visible = selector => `${query(selector)}?.getClientRects().length > 0`
const search = '.project-sessions .search-box input'
const target = '.session-select[aria-label="Cobalt report"]'
const other = '.session-select[aria-label="Amber notes"]'
const active = '.terminal-pane.is-active'
const focused = `document.hasFocus() && document.activeElement === ${query(active + ' .xterm-helper-textarea')}`

async function open() {
  host = await launch(root, appEnv, exe, expectedWebView2)
  result.engine = host.engine
  if (expectedWebView2 !== undefined) result.webview2ExecutableBoundToEffectiveRule = true
  result.version = host.version
  if (only592) {
    host.proofPhase = 'surface'
    await wait('synthetic-surface', `(document.title==='OMP Desktop'||document.title.endsWith(' — OMP Desktop')) &&
      ${visible('.workspace-continuation-actions button')} && ${visible('.runtime-pill.is-ready')}`)
    return
  }
  await wait('synthetic-surface', `document.title === 'OMP Desktop' && ${visible(target)} && ${visible(other)} && ${visible('.runtime-pill.is-ready')}`)
}

async function click(selector) {
  await wait('action-ready', `${count(selector)} === 1 && ${visible(selector)} && !${query(selector)}.disabled`)
  await host.click(selector)
}

async function capture(name, reference) {
  // Only successful fixture states. Never dump a desktop, error page, console or DOM.
  const origin = windows ? 'http://tauri.localhost/' : 'tauri://localhost/'
  await wait('owned-frame', `location.href.startsWith('${origin}') && (document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop')) && ${visible('.app-shell')}`)
  let bytes
  if (env.SCENARIO === 'all') {
    result.visual ??= {}
    const expression = geometry(name)
    // WebKit can reflow after resize, between a successful DOM probe and the X11 capture.
    result.visual[name] = await until('geometry', async () => {
      const before = await host.evaluate(expression)
      if (!before || (reference && (before.width !== reference.width || before.height !== reference.height))) return false
      bytes = await host.screenshot()
      const after = await host.evaluate(expression)
      return after && after.width === before.width && after.height === before.height &&
        JSON.stringify(after.boxes) === JSON.stringify(before.boxes) && after
    })
  } else bytes = await host.screenshot()
  requireThat(bytes.length > 1024 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'png')
  save(evidence(name + '.png'), bytes)
  result.screenshots.push(name + '.png')
}

async function run(name, action) {
  beginScenario(result, name)
  current = name
  record(name)
  const observations = await action()
  result.scenarios[name] = { status: 'passed', ...observations }
  current = undefined
  record(name + '-passed')
}

async function layout() {
  const sizes = []
  for (const [width, height] of [[1040, 710], [1400, 880]]) {
    await host.resize(width, height)
    const size = await wait('viewport-overflow', `(() => {
      if (Math.abs(innerWidth - ${width}) > 50 || Math.abs(innerHeight - ${height}) > 90) return false
      for (const css of ['html','.app-shell','.topbar','#workspace-main','.project-sessions','.topbar-settings','.new-session-button']) {
        const el = document.querySelector(css), r = el.getBoundingClientRect()
        if (r.width < 1 || r.height < 1 || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 ||
            r.bottom > innerHeight + 1 || el.scrollWidth > el.clientWidth + 1) return false
      }
      return {width:innerWidth,height:innerHeight}
    })()`)
    const name = `interface-${width}`
    await capture(name, size)
    sizes.push(size)
  }
  if (env.SCENARIO === 'all') {
    const initial = await readFile(settings, 'utf8')
    for (const [language, desktopTheme, width, height, label] of [
      ['ru', 'light', 1040, 710, 'Новая сессия'], ['zh', 'dark', 1400, 880, '新建会话'], ['en', 'dark', 1400, 880, 'New session'],
    ]) {
      await host.stop()
      host = undefined
      save(settings, { ...JSON.parse(initial), language, desktopTheme })
      await open()
      await host.resize(width, height)
      // SetWindowPos includes the Windows frame. Wait for the same client area as the English capture.
      const client = result.visual[`interface-${width}`]
      await wait('localized-layout', `document.documentElement.dataset.desktopTheme === '${desktopTheme}' &&
        ${query('.workspace-new')}?.textContent === '${label}' && innerWidth === ${client.width} && innerHeight === ${client.height}`)
      if (language !== 'en') await capture(`${language}-${desktopTheme}-${width}`, client)
    }
  }
  return { sizes }
}

async function sessions() {
  await click(search)
  await host.text('cobalt')
  await wait('filtered-session', `${query(search)}.value === 'cobalt' && ${visible(target)} && !${query(other)} && ${count('.session-select')} === 1`)
  await capture('sessions-filtered')
  await click('.session-item .session-transcript')
  await wait('opened-history', `${visible('.transcript-panel .transcript-entry')} && ${query('.transcript-entry')}.innerText.includes('Native report') && !${query('.terminal-tab')}`)
  await capture('sessions-opened')
  return { selection: 'Cobalt report', results: 1 }
}

async function markdown() {
  const mode = '.transcript-filter[aria-label="Message display"] button:first-child'
  if (await host.evaluate(`${query(mode)}.getAttribute('aria-pressed') === 'false'`)) await click(mode)
  await wait('markdown-structure', `(() => {
    const md = document.querySelector('.transcript-entry .markdown-content')
    return ${query(mode)}.getAttribute('aria-pressed') === 'true' && md?.querySelector('h2')?.textContent === 'Native report' &&
      md.querySelectorAll('.markdown-code-block pre code').length === 1 &&
      [...md.querySelectorAll('table th,table td')].map(e => e.textContent).join('|') === 'Name\\t|Count\\n|Pear\\t|42' &&
      ['h2','pre code','table'].every(css => md.querySelector(css).getClientRects().length > 0)
  })()`)
  requireThat(matchesCode(await host.evaluate(`${query('.transcript-entry .markdown-content .markdown-code-block pre code')}.textContent`)), 'dom-code')
  const copy = '.transcript-entry .markdown-code-block .markdown-copy-button[aria-label="Copy block"]'
  await click(copy)
  await wait('copy-confirmed', `${query(copy + ' [role=status]')}.textContent === 'Copied'`)
  requireThat(clipboardMatches(), 'clipboard-code')
  await capture('markdown')
  return { heading: true, fencedCode: true, table: true, clipboard: true }
}

async function preferences() {
  const toggle = '#completed-answers-expand-fill'
  await click('.topbar-settings')
  await click('#settings-tab-general')
  await wait('initial-option', `${visible(toggle)} && !${query(toggle)}.checked`)
  await click(toggle)
  await wait('option-changed', `${query(toggle)}.checked`)
  await click('.workspace-settings-footer .settings-actions .primary')
  await wait('save-acknowledged', `!${query('.settings-save-error')} && ${query('.settings-save-status')}?.textContent.includes('were saved')`)
  await until('option-persisted', async () => JSON.parse(await readFile(settings, 'utf8')).completedAnswersExpandFill === true)
  record('saved-on-disk')
  const previous = host.pid
  await host.stop()
  host = undefined
  await open()
  requireThat(host.pid !== previous, 'process-reused')
  await click('.topbar-settings')
  await click('#settings-tab-general')
  await wait('option-after-restart', `${visible(toggle)} && ${query(toggle)}.checked`)
  await host.evaluate(`${query(toggle)}.scrollIntoView({block:'center',behavior:'instant'})`)
  await capture('settings-restarted')
  await host.key('Escape')
  await wait('settings-closed', `!${query('.workspace-settings')}`)
  return { restarted: true, completedAnswersExpandFill: true }
}

async function resume() {
  const name = await startTab(1, '.session-item .session-play[title="Resume session"]')
  requireThat(await readFile(file(`resumed-${name}`), 'utf8') === sessionName, 'resume-target')
  await send(name, 'alpha', 'alpha')
  await exit(name, 'alpha')
  return { selection: 'Cobalt report', exactResumePath: true }
}

async function startTab(index, selector = index === 1 ? '.new-session-button' : '.new-tab-button') {
  await click(selector)
  await wait('terminal-focus', `${count('.terminal-tab')} === ${index} && ${focused}`)
  return until('pty-receipt', async () => {
    const names = (await readdir(root)).filter(name => new RegExp(`^terminal-${host.pid}-[0-9]+$`).test(name))
    if (names.length !== index) return false
    const name = names.sort((a,b) => Number(a.split('-')[2]) - Number(b.split('-')[2])).at(-1)
    return (await readFile(file(name), 'utf8')) === 'ready\n' && name
  })
}

async function send(name, line, expected) {
  await wait('input-focused', focused)
  await host.text(line)
  await host.key('Enter')
  await until('pty-routing', async () => (await readFile(file(name), 'utf8')) === `ready\n${expected}\n`)
}

async function exit(name, prior) {
  await send(name, 'exit', `${prior}\nexit`)
  await wait('successful-exit', visible('.terminal-tab.is-active.is-exited > button[aria-label*="Process completed successfully"]'))
}

async function terminal() {
  const name = await startTab(1)
  await send(name, 'alpha', 'alpha')
  await exit(name, 'alpha')
  // Inspect the actual xterm buffer via its public Find UI, including WebGL builds.
  await click(active + ' .terminal-buffer-find-trigger')
  const input = active + ' .terminal-buffer-find input'
  await wait('buffer-focus', `document.activeElement === ${query(input)}`)
  await host.text('Ответ alpha 世界')
  await host.key('Enter')
  await wait('unicode-roundtrip', `${query(input)}.value === 'Ответ alpha 世界' && ${query(active + ' .terminal-buffer-find-status [role=status]')}.textContent === 'Match selected.'`)
  await capture('terminal-unicode-exit')
  return { response: 'Ответ alpha 世界', exit: 'success' }
}

async function navigation() {
  const first = await startTab(1)
  const second = await startTab(2)
  requireThat(first !== second, 'duplicate-pty')
  const trigger = '.terminal-tab-picker-trigger[aria-keyshortcuts="Control+Shift+F6"]'
  await host.key('Control+Shift+F6')
  await wait('picker-shortcut', `document.activeElement === ${query(trigger)}`)
  await host.key('Enter')
  await wait('picker-open', `${query(trigger)}.getAttribute('aria-expanded') === 'true' && document.activeElement.matches('[aria-modal=true] input')`)
  await host.key('Escape')
  await wait('picker-closed', `${query(trigger)}.getAttribute('aria-expanded') === 'false' && !${query('[aria-modal=true]')}`)
  const switchTo = async index => {
    const tab = `.terminal-tab:nth-child(${index})`
    await click(tab + ' > button:first-child')
    await wait('tab-focus', `${visible(tab + '.is-active')} && ${visible(`.terminal-pane:nth-child(${index}).is-active`)} && ${focused}`)
  }
  await switchTo(1)
  await send(first, 'alpha', 'alpha')
  await switchTo(2)
  await send(second, 'beta', 'beta')
  await capture('navigation-focus')
  await exit(second, 'beta')
  await switchTo(1)
  await exit(first, 'alpha')
  return { independentPtys: 2, focusAndRouting: true, pickerShortcut: true }
}

const selected = name => env.SCENARIO === 'all' || env.SCENARIO === name
// The workflow enforces a six-minute hard stop. Checkpoint the deadline before the runner kills the process.
const deadline = local ? undefined : setTimeout(() => {
  result.status = 'failed'
  result.failure ??= 'smoke-timeout'
  process.exitCode = 1
  record('smoke-timeout')
}, 330000)
try {
  record('fixture')
  await seed()
  if (only592) {
    result.fixtureMetadata = refresh592Metadata(args => execFileSync(receiver, args, {
      cwd: root, env: appEnv, encoding: 'utf8', windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, maxBuffer: 16384,
    }), appEnv.PI_CODING_AGENT_DIR)
    record('refresh-592-preflight')
    requireThat(Object.values(result.fixtureMetadata).every(status => status === 'ok'), 'refresh-592-metadata')
  }
  record('launch')
  await open()
  if (only592) {
    current = 'Refresh592'
    result.scenarios.Refresh592 = { status: 'running' }
    result.isolation = windows ? 'synthetic receiver and fresh hosted profile; verified per-program outbound block' :
      'synthetic receiver and fresh hosted profile; loopback-only network namespace'
    result.scenarios.Refresh592 = await refresh592({ host, root, settings, exe, receiver, record, fixture, bindOwned })
  }
  if (selected('Interface')) await run('Interface', layout)
  if (selected('Sessions') || selected('Markdown')) {
    await run('Sessions', sessions)
    if (selected('Markdown')) await run('Markdown', markdown)
    await click('.transcript-header-actions .icon-button[title="Close"]')
    await wait('history-closed', `!${query('.transcript-panel')}`)
    if (selected('Sessions')) {
      await run('Resume', resume)
      if (selected('Settings')) {
        await host.stop()
        host = undefined
        await open()
      }
    }
  }
  if (selected('Settings')) await run('Settings', preferences)
  if (selected('Navigation')) await run('Navigation', navigation)
  if (selected('Terminal')) {
    if (selected('Navigation')) {
      await host.stop()
      host = undefined
      await open()
    }
    await run('Terminal', terminal)
  }
  requireThat(!result.failure, 'smoke-timeout')
  requireThat(only592 ? result.scenarios.Refresh592?.status === 'passed' : completeScenarios(result, steps), 'scenario-contract')
  result.status = only592 ? 'awaiting-owned-cleanup' : 'passed'
} catch (error) {
  result.status = 'failed'
  if (current) result.scenarios[current].status = 'failed'
  result.failure ??= only592 && (error.message === 'webview-browser-path' || /^refresh-592-[a-z0-9-]{1,48}$/.test(error.message)) ? error.message : failureCode(error.message)
  // Retain only file/line coordinates from our own witness, never native command arguments.
  const location = error.stack?.match(/native-smoke\/(host|run|clipboard|report|tab-refresh-592)\.mjs:(\d+):\d+/)
  const cdp=only592 && result.failure==='cdp-command' &&
    ['Browser.getVersion','Runtime.evaluate','Input.dispatchMouseEvent','Input.insertText','Input.dispatchKeyEvent'].includes(error.proofCdpMethod)
  steps.push({ step: 'failure', code: result.failure, file: location?.[1], line: Number(location?.[2]) || undefined,
    ...(cdp && {method:error.proofCdpMethod,phase:/^[a-z][a-z0-9-]{0,40}$/.test(host?.proofPhase??'')?host.proofPhase:'attach'}) })
  if (error.cleanupFailed === true) steps.push({ step: 'cleanup-failure' })
  process.exitCode = 1
  // Cleanup can itself hang or be interrupted. Keep the primary failure and location.
  record(result.failure)
} finally {
  try { const stopped=await host?.stop();if(only592 && stopped)result.desktopStop=stopped } catch {
    result.status = 'failed'
    result.failure ??= 'cleanup'
    steps.push({ step: 'cleanup-failure' })
    process.exitCode = 1
  }
  clearTimeout(deadline)
  if (!result.failure || steps.at(-1)?.step !== result.failure) record(result.failure ?? (only592?'awaiting-owned-cleanup':'complete'))
  console.log(result.status==='awaiting-owned-cleanup'?'Native route complete; owned teardown pending.':
    result.status === 'passed' ? 'Native smoke passed.' : 'Native smoke failed. See the diagnostics artifact.')
}
