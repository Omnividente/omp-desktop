import { archiveTrustHeader, archiveTrustVisible, beginScenario, checkedCopyHelp, completeScenarios, failureCode, identity, plainNewLayout, save, terminalProgram } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { cleanupFailed, launch, ps, requireThat, until, windows } from './host.mjs'
import { safeNativeFailure } from './transport-diagnostics.mjs'
import { clipboardMatches, codeBlock, matchesCode } from './clipboard.mjs'
import { readEvidence } from './evidence.mjs'
import { geometry, measuredScenes, prepareMarkdown } from './visual/regions.mjs'

const env = { ...process.env }
const local = process.argv[2] === '--local-linux'
if (local) {
  requireThat(!env.GITHUB_ACTIONS && process.platform === 'linux' && /^:\d+$/.test(env.DISPLAY) &&
    env.OMP_DEV_RUN_DIR && await realpath(env.OMP_DEV_RUN_DIR) === process.cwd(), 'local-sandbox')
  env.RUNNER_TEMP = process.cwd()
  env.RUNNER_OS = 'Linux'
  env.SCENARIO ??= 'all'
  requireThat(env.SCENARIO !== 'ArchiveTrust', 'hosted-only')
  env.SOURCE_SHA = execFileSync('git', ['-C', 'product', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  await mkdir('native-evidence')
  await mkdir('native-diagnostics')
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
const result = {
  ...identity(env, local), status: 'running', scenarios: {}, screenshots: [],
  terminalProgram: terminalProgram(env.SCENARIO), updater: 'out-of-scope',
}
const started = Date.now()
const steps = []
let current, host, settings, appEnv, sessionName, copyFixture, continuedBytes, shakeBytes, archiveFixture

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
  if (env.SCENARIO === 'ProviderSettings') {
    requireThat(!local && env.GITHUB_EVENT_NAME === 'workflow_dispatch', 'hosted-only')
    const { seedProviderSettings } = await import('./provider-settings.mjs')
    await seedProviderSettings(root)
    appEnv.NATIVE_PROVIDER_SETTINGS = '1'
    appEnv.NATIVE_FIXTURE_PARENT = temp
  }
  if (env.SCENARIO === 'TerminalMonitorSwap') {
    requireThat(!local && env.GITHUB_EVENT_NAME === 'workflow_dispatch', 'hosted-only')
    appEnv.NATIVE_MONITOR_SWAP = '1'
    appEnv.NATIVE_FIXTURE_PARENT = temp
  }
  const copyRoute = env.SCENARIO === 'SessionCopy'
  const continuedRoute = env.SCENARIO === 'ContinuedResponse'
  const shakeRoute = env.SCENARIO === 'ShakeHistory'
  const archiveRoute = env.SCENARIO === 'ArchiveTrust'
  if (continuedRoute || shakeRoute || archiveRoute) requireThat(!local && env.GITHUB_EVENT_NAME === 'workflow_dispatch', 'hosted-only')
  if (archiveRoute) {
    await mkdir(file('archive-skipped'), { mode: 0o700 })
    archiveFixture = { sources: new Map() }
  }
  // Reuse the receiver's pre-validation interactive entry counter in explicit routes only.
  if (env.SCENARIO === 'PlainNewSettings') {
    requireThat(!local && env.GITHUB_EVENT_NAME === 'workflow_dispatch', 'hosted-only')
    appEnv.NATIVE_PLAIN_NEW = '1'
    appEnv.NATIVE_COPY_WITNESS = '1'
    // recentWorkspaces below pins this synthetic directory in the Desktop catalog.
    await mkdir(file('workspace/.omp'))
    await writeFile(file('workspace/.omp/config.yml'),
      "modelRoles: {default: 'local-fixture/project:low'}\ndefaultThinkingLevel: 'off'\n", { flag: 'wx' })
  }
  if (env.SCENARIO === 'ArchiveEnter') {
    requireThat(!local, 'hosted-only')
    appEnv.NATIVE_COPY_WITNESS = '1'
  }
  if (copyRoute) {
    requireThat(!local, 'hosted-only')
    appEnv.NATIVE_COPY_WITNESS = '1'
    await mkdir(file('tmp/copy-target'))
    await mkdir(file('agent/blobs'))
    const blob = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg5eUEAAA2ABzommmPAAAAAElFTkSuQmCC', 'base64')
    const hash = createHash('sha256').update(blob).digest('hex')
    copyFixture = { blob, hash, ref: 'blob:sha256:' + hash, artifact: Buffer.from('adjacent fixture only\n'),
      workMarker: Buffer.from('working folder is not a history store\n'), sources: new Map() }
    await writeFile(file('agent/blobs/' + hash), blob, { flag: 'wx' })
    await writeFile(file('tmp/copy-target/keep.txt'), copyFixture.workMarker, { flag: 'wx' })
  }
  await writeFile(settings, JSON.stringify({ ompExecutable: receiver, sessionRoot: file('sessions'),
    lastWorkspace: workspace, recentWorkspaces: copyRoute ? [workspace, file('tmp/copy-target')] : archiveRoute ? [workspace, file('archive-skipped')] : [workspace], language: 'en', railMode: 'expanded',
    desktopTheme: 'dark', completedAnswersExpandFill: false, providerEnv: {},
    ...(env.SCENARIO === 'SettingsFonts' ? { appFontFamily: 'sans-serif', terminalFontFamily: 'monospace' } : {}) }), { flag: 'wx' })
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
    if (archiveRoute && name === sessionName) {
      rows[1].message.content = [{ type: 'text', text: 'Entry point cobalt. User mentions idle-compaction-marker.' }]
      const append = fields => {
        rows.push({ id: (0xa5460000 + rows.length).toString(16), parentId: rows.at(-1).id,
          timestamp: new Date(Date.parse(timestamp) + rows.length).toISOString(), ...fields })
      }
      append({ type: 'compaction', method: 'soft', firstKeptEntryId: rows[1].id,
        summary: 'Synthetic summary, not dialogue.', tokensBefore: 811, tokensAfter: 704 })
      archiveFixture.summaryTime = rows.at(-1).timestamp
      // Canonical durable v19.5.1 envelope, physically adjacent and parent-linked.
      append({ type: 'custom_message', customType: 'idle-compaction-marker', display: true,
        attribution: 'agent', excludeFromContext: true,
        content: 'Soft compacted [cold] · 811 → 704 tokens · fallback from Shake',
        details: { method: 'soft', trigger: 'cold-resume', tokensBefore: 811, tokensAfter: 704,
          tokensFreed: 107, fallbackFrom: 'shake' } })
      append({ type: 'message', message: { role: 'assistant', stopReason: 'stop', timestamp: Date.parse(timestamp) + rows.length,
        content: [{ type: 'text', text: 'Closing answer remains.' }] } })
    }
    if (shakeRoute && name === sessionName) {
      rows[1].message.content = [{ type: 'text', text: 'Entry point cobalt.' }]
      const append = fields => {
        const at = Date.parse(timestamp) + rows.length
        rows.push({ id: (0xa5460000 + rows.length).toString(16), parentId: rows.at(-1).id,
          timestamp: new Date(at).toISOString(), ...fields })
      }
      const carrier = (tag, marker) => append({ type: 'custom', customType: 'shake-delta-v1',
        data: { at: Date.parse(timestamp), ops: [{ kind: 'prune', entryId: rows[1].id,
          toolCallId: 'offline-call', notice: 'SHAKE_PRIVATE_OP_' + tag }],
          anchor: { entryId: 'SHAKE_PRIVATE_ANCHOR_' + tag, tokensRemoved: 2,
            contextSnapshot: { promptTokens: 7, nonMessageTokens: 1 } }, ...(marker && { marker }) } })
      // Two tall but distinct dialogue rows leave room to demonstrate an actual
      // scroll to the second divider. All six expected articles fit in the overscan.
      const reply = label => append({ type: 'message', message: { role: 'assistant', stopReason: 'stop',
        timestamp: Date.parse(timestamp) + rows.length, content: [{ type: 'text',
          text: Array.from({ length: 28 }, (_, i) => label + ' paragraph ' + (i + 1) + '.').join('\n\n') }] } })
      carrier('FIRST', { method: 'shake', trigger: 'shake', tokensBefore: 811, tokensAfter: 704 })
      append({ type: 'custom', customType: 'fixture-event', data: 'Ordinary extension note.' })
      reply('Middle reply')
      carrier('MISSING')
      carrier('MALFORMED', { method: 'shake', trigger: 'shake', tokensBefore: null })
      carrier('LAST', { method: 'spotlight', trigger: 'idle-timer', tokensBefore: 569, tokensAfter: 420 })
      reply('Closing reply')
    }
    if (continuedRoute && name === sessionName) {
      rows[1].message.content = [{ type: 'text', text: 'First question.' }]
      // Match the upstream durable mark: both error turns retain committed text
      // and the same error detail; only the resumed turn carries retryRecovery.
      const error = 'Synthetic transport interruption'
      const assistant = (text, stopReason, fields = {}) => ({ role: 'assistant',
        content: [{ type: 'text', text }], provider: 'openai-codex', api: 'openai-codex-responses',
        model: 'offline-fixture', stopReason, ...fields })
      for (const [index, message] of [
        assistant('Genuine failed reply.', 'error', { errorMessage: error }),
        { role: 'user', content: [{ type: 'text', text: 'Second question.' }] },
        assistant('Recovered partial reply.', 'error', { errorMessage: error,
          retryRecovery: { kind: 'auto-retry', status: 'continued', attempt: 1 } }),
        assistant('Final completed suffix.', 'stop'),
      ].entries()) {
        const at = Date.parse(timestamp) + index + 1
        rows.push({ type: 'message', id: 'a546000' + (index + 2), parentId: rows.at(-1).id,
          timestamp: new Date(at).toISOString(), message: { ...message, timestamp: at } })
      }
    }
    if (copyRoute && name === sessionName) {
      rows[1].message.content.push({ type: 'image', mimeType: 'image/png', data: copyFixture.ref })
      const adjacent = name.slice(0, -6)
      copyFixture.adjacent = adjacent
      copyFixture.id = id
      copyFixture.message = JSON.stringify(rows[1])
      await mkdir(file('sessions/' + adjacent + '/nested'), { recursive: true })
      await writeFile(file('sessions/' + adjacent + '/nested/kept.bin'), copyFixture.artifact, { flag: 'wx' })
    }
    const bytes = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    await writeFile(file(`sessions/${name}`), bytes, { flag: 'wx' })
    if (copyRoute) copyFixture.sources.set(name, bytes)
    if (continuedRoute && name === sessionName) continuedBytes = bytes
    if (shakeRoute && name === sessionName) shakeBytes = bytes
    if (archiveRoute) archiveFixture.sources.set(name, bytes)
  }
  if (archiveRoute) {
    const timestamp = new Date().toISOString(), id = randomUUID()
    const header = archiveTrustHeader({ type: 'session', version: 3, id, timestamp,
      cwd: file('archive-skipped'), title: 'Unsearched report', titleSource: 'user' })
    archiveFixture.headerBytes = Buffer.byteLength(header)
    requireThat(archiveFixture.headerBytes === 51200, 'archive-catalog')
    const message = { type: 'message', id: 'a5460001', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'Entry point cobalt.' }], timestamp: Date.parse(timestamp) } }
    const bytes = Buffer.from(header + '\n' + JSON.stringify(message) + '\n')
    const name = `${timestamp.replace(/[:.]/g, '-')}_${id}.jsonl`
    await writeFile(file('sessions/' + name), bytes, { flag: 'wx' })
    archiveFixture.sources.set(name, bytes)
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
  host = await launch(root, appEnv, exe)
  result.engine = host.engine
  result.version = host.version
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
  if (measuredScenes(env.SCENARIO).includes(name)) {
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

// Observe the native key on this input, without synthesizing events, cancelling it,
// or moving focus. Two paints let synchronous React UI changes settle for the no-op cases.
async function archiveEnter(value) {
  requireThat(await host.evaluate(`(() => {
    const input = ${query(search)}, root = document.documentElement
    if (!document.hasFocus() || !input || document.activeElement !== input ||
        input.value !== ${JSON.stringify(value)} || root.hasAttribute('data-native-archive-enter')) return false
    input.addEventListener('keydown', event => {
      if (event.isTrusted && event.target === input && event.key === 'Enter' && !event.repeat &&
          !event.isComposing && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey)
        requestAnimationFrame(() => requestAnimationFrame(() => root.setAttribute('data-native-archive-enter', 'seen')))
    }, { once: true, capture: true, passive: true })
    return true
  })()`), 'archive-key')
  await host.key('Enter')
  await wait('archive-key', "document.documentElement.getAttribute('data-native-archive-enter') === 'seen'")
  await host.evaluate("document.documentElement.removeAttribute('data-native-archive-enter')")
}

async function archiveControls() {
  const both = `${visible(target)} && ${visible(other)} && ${count('.session-select')} === 2`
  for (const value of ['', 'o', 'zzzz']) {
    if (value) await host.text(value) // 'o' matches both titles, 'zzzz' neither title nor source/ID
    const rows = value === 'zzzz' ? `${count('.session-select')} === 0` : both
    const unchanged = `document.activeElement === ${query(search)} && ${query(search)}.value === ${JSON.stringify(value)} &&
      ${rows} && !${query('.transcript-panel')} && !${query('.terminal-tab')}`
    await wait('archive-noop', unchanged)
    await archiveEnter(value)
    requireThat(await host.evaluate(unchanged), 'archive-noop')
    await missing(file('copy-actor'))
    if (value) { // the ordinary Clear action restores search focus
      await click('.project-sessions .search-box button')
      await wait('archive-noop', `${query(search)}.value === '' && document.activeElement === ${query(search)}`)
    }
  }
}

async function sessions() {
  const keyboard = env.SCENARIO === 'ArchiveEnter'
  await click(search)
  if (keyboard) await archiveControls()
  await host.text('cobalt')
  await wait('filtered-session', `${query(search)}.value === 'cobalt' && ${visible(target)} && !${query(other)} && ${count('.session-select')} === 1`)
  await capture('sessions-filtered')
  if (keyboard) {
    await archiveEnter('cobalt')
    record('archive-unique-enter') // distinguishes a missing handler from failed native input on RED
  } else await click('.session-item .session-transcript')
  await wait('opened-history', `${visible('.transcript-panel .transcript-entry')} && ${query('.transcript-entry')}.innerText.includes('Native report') && !${query('.terminal-tab')}`)
  if (keyboard) {
    await wait('archive-reader', `${count('.transcript-panel')} === 1 && ${query('#transcript-title')}?.textContent === 'Cobalt report' &&
      ${query('.transcript-header small')}?.getAttribute('title') === ${JSON.stringify(file('sessions/' + sessionName))}`)
    await missing(file('copy-actor'))
    record('archive-reader')
  }
  await capture('sessions-opened')
  return { selection: 'Cobalt report', results: 1, ...(keyboard ? { trustedEnters: 4, emptyNoOp: true, noMatchNoOp: true,
    ambiguousNoOp: true, exactReaderPath: true } : {}) }
}

// Check only a bounded, known synthetic tree; no recursive walk of arbitrary
// files, no dumping JSONL, paths or media. Parent directories must be real.
async function namesAt(path) {
  requireThat((await lstat(path)).isDirectory(), 'copy-disk')
  const names = await readdir(path)
  requireThat(names.length <= 8, 'copy-disk')
  return names.sort()
}
async function exactNames(path, expected) {
  requireThat(JSON.stringify(await namesAt(path)) === JSON.stringify([...expected].sort()), 'copy-disk')
}
function exactBytes(path, bytes) {
  requireThat(readEvidence(path, bytes.length)?.equals(bytes), 'copy-disk')
}
async function artifactAt(directory) {
  await exactNames(directory, ['nested'])
  await exactNames(join(directory, 'nested'), ['kept.bin'])
  exactBytes(join(directory, 'nested', 'kept.bin'), copyFixture.artifact)
}
async function checkCopyDisk(after) {
  const { sources, adjacent, hash, blob, workMarker, id, message } = copyFixture
  const root = file('sessions'), base = [...sources.keys(), adjacent]
  const names = await namesAt(root)
  const extra = names.filter(name => !base.includes(name))
  requireThat(base.every(name => names.includes(name)) && extra.length === Number(after), 'copy-disk')
  for (const [name, bytes] of sources) exactBytes(join(root, name), bytes)
  await artifactAt(join(root, adjacent))
  await exactNames(file('agent/blobs'), [hash])
  exactBytes(file('agent/blobs/' + hash), blob)
  await exactNames(file('tmp/copy-target'), ['keep.txt'])
  exactBytes(file('tmp/copy-target/keep.txt'), workMarker)
  if (!after) return
  // Target sits immediately below the app's TMP/TEMP/TMPDIR. Desktop uses
  // its home-relative encoding first if a runner's temp happens to be in HOME.
  const rel = relative(appEnv.USERPROFILE ?? appEnv.HOME, file('tmp/copy-target'))
  const inHome = !isAbsolute(rel) && rel !== '..' && !/^\.\.[\\/]/.test(rel)
  requireThat(extra[0] === (inHome ? '-' + rel.replace(/[\\/:]/g, '-') : '-tmp-copy-target'), 'copy-disk')
  const bucket = join(root, extra[0]), entries = await namesAt(bucket)
  const copies = entries.filter(name => /^imported-omp-[a-f0-9]{16}-copy-1\.jsonl$/.test(name))
  requireThat(copies.length === 1, 'copy-disk')
  const stem = copies[0].slice(0, -6)
  await exactNames(bucket, [copies[0], stem])
  await artifactAt(join(bucket, stem))
  const text = readEvidence(join(bucket, copies[0]), 16384)?.toString('utf8')
  requireThat(text && text.endsWith('\n') && !text.includes(blob.toString('base64')), 'copy-disk')
  const rows = text.trimEnd().split('\n'), headers = rows.map(row => JSON.parse(row)).filter(row => row.type === 'session')
  const h = headers[0]
  requireThat(headers.length === 1 && h.id === stem && h.id !== id && h.cwd === file('tmp/copy-target') &&
    h.importSource?.type === 'omp' && h.importSource.id === id && h.importSource.path === join(root, sessionName) &&
    rows.filter(row => row === message).length === 1, 'copy-disk')
}

async function sessionCopy() {
  const d = '[role="dialog"][aria-labelledby="session-copy-title"]', at = s => d + ' ' + s
  const helpField = at('.settings-scroll > p.field-help:first-child')
  const known = at('.session-copy-project-field select'), mode = at('.import-mode-field:not(.session-copy-project-field) select')
  const confirm = at('footer .button.primary'), targetPath = file('tmp/copy-target')
  const hasFocus = s => 'document.activeElement === ' + query(s)
  async function tabTo(selector) {
    await host.key('Tab')
    await wait('copy-select', hasFocus(selector))
  }
  await click(search)
  await host.text('cobalt')
  await wait('filtered-session', count('.session-select') + ' === 1 && ' + visible(target))
  await click(target) // selects the row; otherwise Copy has pointer-events:none
  await wait('copy-select', query(target) + '.getAttribute("aria-pressed") === "true"')
  await click('.session-item.is-selected .workspace-session-actions button[title="Copy session to another project"]')
  await wait('copy-help', hasFocus(d) + ' && ' + query(confirm) + '.disabled && ' + query(mode) + '.value === "skip"')
  await wait('copy-help', query(at('.settings-scroll > p:nth-of-type(2)')) + '.innerText === "Source session: Cobalt report" && ' +
    query(at('.settings-scroll > p:nth-of-type(3)')) + '.innerText === ' + JSON.stringify(file('sessions/' + sessionName)))
  const help = await host.evaluate(query(helpField) + '?.innerText')
  requireThat(help === checkedCopyHelp(env), 'copy-help')
  await wait('copy-help', '(() => { const p = ' + query(helpField) + ', r = p.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && [[r.left+1,r.top+1],[r.right-1,r.bottom-1],[r.x+r.width/2,r.y+r.height/2]].every(([x,y])=>p.contains(document.elementFromPoint(x,y))) })()')
  await capture('session-copy-warning')
  record('copy-warning')
  await tabTo(at('header button'))
  await tabTo(known)
  await wait('copy-select', 'JSON.stringify(Array.from(' + query(known) + '.options,o=>o.value)) === ' +
    JSON.stringify(JSON.stringify(['', file('workspace'), targetPath])))
  await host.key('End')
  await wait('copy-select', query(known) + '.value === ' + JSON.stringify(targetPath))
  await tabTo(at('.settings-scroll > button')) // traverse Choose folder; never activate it
  await tabTo(mode)
  await host.key('End')
  await wait('copy-select', query(mode) + '.value === "copy" && ' + query(confirm) + '.innerText === "Create copy" && !' +
    query(confirm) + '.disabled && !' + query('.terminal-tab'))
  await wait('copy-select', query(at('.settings-scroll > p:nth-of-type(4)')) + '.innerText.endsWith(' + JSON.stringify(': ' + targetPath) + ')')
  await checkCopyDisk(false)
  record('copy-before-confirm')
  await click(confirm) // once only; primary becomes Open new copy after commit
  await wait('copy-status', query(at('[role="status"]')) + '?.innerText === "Copies created" && !' +
    query(at('[role="alert"]')) + ' && ' + query(confirm) + '.innerText === "Open new copy" && !' + query('.terminal-tab'))
  await checkCopyDisk(true)
  record('copy-persisted')
  await host.stop()
  host = undefined
  await checkCopyDisk(true)
  await missing(file('copy-actor'))
  record('copy-no-actor')

  // A separate process and an explicit New Session in the source workspace,
  // never Open new copy. Validate the very same early actor marker positively.
  const baseline = JSON.parse(await readFile(settings, 'utf8'))
  save(settings, { ...baseline, lastWorkspace: file('workspace') })
  await open()
  const actor = await startTab(1)
  await send(actor, 'alpha', 'alpha')
  await exit(actor, 'alpha')
  await host.stop()
  host = undefined
  exactBytes(file('copy-actor'), Buffer.from('P'))
  record('copy-control')
  return { language: 'en', confirmClicks: 1, newCopies: 1, sourceIntact: true, artifactCopied: true,
    mediaReferenceRetained: true, sharedBlobIntact: true, workingDirectoryUnchanged: true,
    interactiveReceiverEntriesDuringCopy: 0, separateControlEntries: 1, help }
}

async function archiveTrust() {
  const panel = '.project-dialogue', input = panel + ' .project-dialogue-form input[type="search"]'
  const coverage = panel + ' .project-dialogue-results > p:first-child'
  const hit = panel + ' .project-dialogue-hit'
  const selectProject = name => '#project-rail-list button.project-item[aria-label^="' + name + ',"]'
  const activeProject = name => query(selectProject(name)) + '?.classList.contains("is-active")'
  const idle = `!${query('.terminal-tab')}`
  const closeSearch = async () => {
    await click(panel + ' header button[aria-label="Close"]')
    await wait('archive-hit', `!${query(panel)} && ${idle}`)
  }
  async function submit() {
    await click('.project-dialogue-trigger')
    await click(input)
    await host.text('cobalt')
    await wait('archive-catalog', `${query(input)}.value === 'cobalt' && document.activeElement === ${query(input)}`)
    await click(panel + ' .project-dialogue-form button[type="submit"]')
  }
  const skipped = '.session-select[aria-label="Unsearched report"]'
  await click(selectProject('archive-skipped'))
  await wait('archive-catalog', `${activeProject('archive-skipped')} && ${visible(skipped)} && ${count('.session-select')} === 1 && ${idle}`)
  record('archive-catalog')
  await submit()
  const unseen = 'Searched: 0. Partial: 0. Skipped: 1.'
  const notRead = 'No sessions in this batch could be searched.'
  const noMatches = 'No matches in the part of history searched.'
  const skippedProof = `${activeProject('archive-skipped')} && ${idle} && ${visible(skipped)} &&
    ${query(input)}.value === 'cobalt' && ${count(panel + ' .project-dialogue-results > p')} === 1 &&
    !${query(hit)} && !${query(panel + ' [role="alert"]')} &&
    !${query(panel)}.textContent.includes(${JSON.stringify(noMatches)}) &&
    ${archiveTrustVisible([[coverage, unseen + ' ' + notRead]], panel)}`
  await wait('archive-skipped', skippedProof)
  await capture('archive-unsearched')
  requireThat(await host.evaluate(skippedProof), 'archive-skipped')
  record('archive-skipped')
  await closeSearch()
  await click(selectProject('workspace'))
  await wait('archive-hit', `${activeProject('workspace')} && ${visible(target)} && ${visible(other)} && ${count('.session-select')} === 2 && ${idle}`)
  await submit()
  await wait('archive-hit', `${query(input)}.value === 'cobalt' && ${activeProject('workspace')} && ${idle} &&
    ${count(hit)} === 1 && ${visible(hit)} && ${query(hit + ' strong')}?.innerText === 'Cobalt report' &&
    ${query(hit + ' small')}?.innerText.includes('Entry point cobalt.') && !${query(panel + ' [role="alert"]')} &&
    !${query(panel)}.textContent.includes(${JSON.stringify(notRead)}) &&
    ${archiveTrustVisible([[coverage,'Searched: 2. Partial: 0. Skipped: 0.']], panel)}`)
  record('archive-hit')
  await closeSearch()

  // Use the ordinary archived reader, not the project-search anchored reader.
  await click(search)
  await host.text('cobalt')
  await wait('filtered-session', `${query(search)}.value === 'cobalt' && ${visible(target)} && ${count('.session-select')} === 1`)
  await click('.session-item .session-transcript')
  const reader = '.transcript-panel', scroll = reader + ' .transcript-scroll'
  const exact = `${count(reader)} === 1 && ${query('#transcript-title')}?.textContent === 'Cobalt report' &&
    ${query('.transcript-header small')}?.getAttribute('title') === ${JSON.stringify(file('sessions/' + sessionName))} && ${idle}`
  const group = '.transcript-filter[aria-label="History contents"]'
  const formatted = '.transcript-filter[aria-label="Message display"] button:first-child'
  async function mode(selector, label) {
    await wait('archive-dialogue', `${exact} && ${visible(selector)} && ${query(selector)}.textContent.trim() === ${JSON.stringify(label)}`)
    if (await host.evaluate(`${query(selector)}.getAttribute('aria-pressed') !== 'true'`)) await click(selector)
    await wait('archive-dialogue', `${query(selector)}.getAttribute('aria-pressed') === 'true'`)
  }
  const rows = reader + ' article.transcript-entry'
  const row = index => rows + '[data-virtual-index="' + index + '"]'
  const userText = 'Entry point cobalt. User mentions idle-compaction-marker.'
  const answerText = 'Closing answer remains.'
  const ordered = all => `${exact} && (() => {
    const rows = [...document.querySelectorAll(${JSON.stringify(rows)})]
    const kinds = rows.map(r => r.dataset.category + ':' + r.dataset.role).join(',')
    if (kinds !== (${all} ? 'dialogue:user,compaction:system,dialogue:assistant' : 'dialogue:user,dialogue:assistant') ||
        rows.some((r,i) => r.dataset.virtualIndex !== String(i))) return false
    const ordinary = rows.filter(r => r.dataset.category === 'dialogue')
    return ordinary[0].querySelector('.markdown-content')?.innerText.trim() === ${JSON.stringify(userText)} &&
      ordinary[1].querySelector('.markdown-content')?.innerText.trim() === ${JSON.stringify(answerText)} &&
      ordinary.every(r => r.querySelector('.markdown-copy-button'))
  })()`
  await mode(formatted, 'Formatted')
  await mode(group + ' button:first-child', 'Dialogue only')
  await wait('archive-dialogue', ordered(false))
  record('archive-dialogue')
  await mode(group + ' button:nth-child(2)', 'Dialogue + service')
  const divider = row(1), details = divider + ' .transcript-compaction-details span'
  const labels = ['Method: Text summary (soft)', 'On cold resume', 'Fallback from: Local trimming (shake)',
    'Tokens before: 811', 'Estimated tokens after: 704']
  const pairedProof = `${ordered(true)} && ${count(details)} === ${labels.length} &&
    ${query(divider + ' time')}?.dateTime === ${JSON.stringify(archiveFixture.summaryTime)} &&
    !${query(divider + ' .markdown-copy-button,' + divider + ' .markdown-content')} &&
    !${query(reader)}.textContent.includes('Soft compacted [cold]') &&
    !${query(reader)}.textContent.includes('Synthetic summary, not dialogue.') &&
    [...${query(reader)}.querySelectorAll('[title],[aria-label]')].every(el =>
      ['title','aria-label'].every(key => !el.getAttribute(key)?.includes('Soft compacted [cold]'))) &&
    ${archiveTrustVisible([[divider + ' .transcript-speaker strong', 'Context compacted'],
      ...labels.map((text, i) => [details + ':nth-of-type(' + (i + 1) + ')', text])], scroll)}`
  await wait('archive-pair', pairedProof)
  await capture('archive-idle-pair')
  requireThat(await host.evaluate(pairedProof), 'archive-pair')
  record('archive-pair')
  const find = '.transcript-search-field input', matches = '.transcript-find-navigation [role="status"]'
  async function findText(text, count) {
    await click(find)
    await host.text(text)
    await wait('archive-reader-search', `${exact} && ${query(find)}.value === ${JSON.stringify(text)} &&
      ${query(matches)}?.innerText.trim() === ${JSON.stringify(count)}`)
    await click('.transcript-search-field button')
    await wait('archive-reader-search', `${query(find)}.value === ''`)
  }
  await findText('Soft compacted [cold]', '0 / 0')
  await findText('idle-compaction-marker', '1 / 1')
  record('archive-reader-search')
  await click('.transcript-header-actions .icon-button[title="Close"]')
  await wait('history-closed', `!${query(reader)} && ${idle}`)
  await host.stop()
  host = undefined
  const names = (await readdir(file('sessions'))).filter(name => name.endsWith('.jsonl'))
  requireThat(archiveFixture.sources.size === 3 && names.length === 3 && names.every(name => archiveFixture.sources.has(name)) &&
    [...archiveFixture.sources].every(([name, bytes]) => readEvidence(file('sessions/' + name), bytes.length)?.equals(bytes)), 'archive-bytes')
  record('archive-bytes')
  return { headerBytes: archiveFixture.headerBytes, skippedCoverage: [0, 0, 1], unsearchedNotice: true,
    searchedCoverage: [2, 0, 0], ordinaryHits: 1, exactReaderPath: true, dialogueOnlyRows: 2,
    pairedDividers: 1, summaryTimeRetained: true, triggerAndFallbackVisible: true,
    markerCopyButtonsAbsent: true, rawMarkerSearchMatches: 0, ordinarySearchMatches: 1,
    sourceFilesUnchanged: archiveFixture.sources.size, terminalTabAbsent: true }
}

async function shakeHistory() {
  await click(search)
  await host.text('cobalt')
  await wait('filtered-session', `${query(search)}.value === 'cobalt' && ${visible(target)} && !${query(other)} && ${count('.session-select')} === 1`)
  await click('.session-item .session-transcript')
  const panel = '.transcript-panel'
  const exact = `${count(panel)} === 1 && ${query('#transcript-title')}?.textContent === 'Cobalt report' &&
    ${query('.transcript-header small')}?.getAttribute('title') === ${JSON.stringify(file('sessions/' + sessionName))} &&
    !${query('.terminal-tab')}`
  const group = '.transcript-filter[aria-label="History contents"]'
  const setMode = async (selector, label) => {
    await wait('shake-reader', `${exact} && ${visible(selector)} && ${query(selector)}.textContent.trim() === ${JSON.stringify(label)}`)
    if (await host.evaluate(`${query(selector)}.getAttribute('aria-pressed') !== 'true'`)) await click(selector)
    await wait('shake-reader', `${query(selector)}.getAttribute('aria-pressed') === 'true'`)
  }
  const jump = '.transcript-toolbar > button.button.secondary'
  const checkRows = all => `(() => {
    const panel = document.querySelector('.transcript-panel')
    const rows = [...panel.querySelectorAll('article.transcript-entry')]
    if (panel.textContent.includes('SHAKE_PRIVATE') ||
        [...panel.querySelectorAll('[title],[aria-label]')].some(el =>
          ['title','aria-label'].some(key => el.getAttribute(key)?.includes('SHAKE_PRIVATE')))) return false
    const kinds = rows.map(row => row.dataset.category + ':' + row.dataset.role).join(',')
    const expected = ${all} ? 'dialogue:user,compaction:system,service:event,dialogue:assistant,compaction:system,dialogue:assistant'
      : 'dialogue:user,dialogue:assistant,dialogue:assistant'
    if (kinds !== expected || rows.some((row, i) => row.dataset.virtualIndex !== String(i))) return false
    const bodies = rows.filter(row => row.dataset.category === 'dialogue').map(row => row.querySelector('.markdown-content')?.textContent.trim())
    if (bodies[0] !== 'Entry point cobalt.' || !bodies[1]?.includes('Middle reply paragraph 28.') ||
        !bodies[2]?.includes('Closing reply paragraph 28.')) return false
    if (!${all}) return !panel.querySelector('${jump}')
    const divider = (row, method, before, after) => row.querySelector('.transcript-speaker strong')?.textContent === 'Context compacted' &&
      !row.querySelector('.markdown-copy-button,.markdown-content') &&
      JSON.stringify([...row.querySelectorAll('.transcript-compaction-details span')].map(el => el.textContent.trim())) ===
        JSON.stringify(['Method: ' + method, 'Tokens before: ' + before, 'Estimated tokens after: ' + after])
    return rows[2].querySelector('.markdown-content')?.textContent.trim() === JSON.stringify('Ordinary extension note.') &&
      rows[2].querySelector('[title="fixture-event"]') && rows[2].querySelector('.markdown-copy-button') &&
      divider(rows[1], 'Local trimming (shake)', 811, 704) && divider(rows[4], 'Unknown', 569, 420) &&
      panel.querySelector('${jump}')?.textContent.trim() === 'Go to last compaction'
  })()`
  await setMode(group + ' button:first-child', 'Dialogue only')
  await setMode('.transcript-filter[aria-label="Message display"] button:first-child', 'Formatted')
  await wait('shake-dialogue', `${exact} && ${checkRows(false)}`)
  record('shake-dialogue')
  await setMode(group + ' button:nth-child(2)', 'Dialogue + service')
  await wait('shake-dividers', `${exact} && ${checkRows(true)}`)
  record('shake-dividers')

  const find = '.transcript-search-field input'
  const matches = ".transcript-find-navigation [role='status']"
  await click(find)
  await host.text('SHAKE_PRIVATE_OP')
  await wait('shake-search', `${query(find)}.value === 'SHAKE_PRIVATE_OP' && ${query(matches)}?.innerText.trim() === '0 / 0'`)
  await click('.transcript-search-field button')
  await wait('shake-search', `${query(find)}.value === ''`)
  await click(find)
  await host.text('Entry point cobalt.')
  const scroll = query('.transcript-scroll')
  const last = query("article[data-category='compaction'][data-virtual-index='4']")
  await wait('shake-search', `${query(matches)}?.innerText.trim() === '1 / 1' && ${query(find)}.value === 'Entry point cobalt.' &&
    ${last}.getBoundingClientRect().top > ${scroll}.getBoundingClientRect().bottom && ${scroll}.scrollTop < 50`)
  record('shake-search')
  await click(jump)
  await wait('shake-jump', `${exact} && ${checkRows(true)} && ${query(find)}.value === '' && ${scroll}.scrollTop > 100 &&
    Math.abs(${last}.getBoundingClientRect().top - ${scroll}.getBoundingClientRect().top) <= 3 &&
    ${last}.getBoundingClientRect().bottom <= ${scroll}.getBoundingClientRect().bottom`)
  record('shake-jump')
  await capture('shake-history')
  await click('.transcript-header-actions .icon-button[title="Close"]')
  await wait('history-closed', `!${query(panel)} && !${query('.terminal-tab')}`)
  requireThat(shakeBytes && readEvidence(file('sessions/' + sessionName), shakeBytes.length)?.equals(shakeBytes), 'shake-source')
  record('shake-source')
  return { exactReaderPath: true, dialogueOnlyRows: 3, orderedDividers: 2, ordinaryCustomRetained: true,
    markerCopyButtonsAbsent: true, rawSearchMatches: 0, latestDividerJump: true, sessionBytesUnchanged: true, terminalTabAbsent: true }
}

async function continuedResponse() {
  await click(search)
  await host.text('cobalt')
  await wait('filtered-session', `${query(search)}.value === 'cobalt' && ${visible(target)} && !${query(other)} && ${count('.session-select')} === 1`)
  await click('.session-item .session-transcript')
  const panel = '.transcript-panel'
  const exactReader = `${count(panel)} === 1 && ${query('#transcript-title')}?.textContent === 'Cobalt report' &&
    ${query('.transcript-header small')}?.getAttribute('title') === ${JSON.stringify(file('sessions/' + sessionName))} &&
    !${query('.terminal-tab')}`
  const dialogue = '.transcript-filter[aria-label="History contents"] button:first-child'
  const rendered = '.transcript-filter[aria-label="Message display"] button:first-child'
  await wait('continued-reader', `${exactReader} && ${visible(dialogue)} && ${visible(rendered)}`)
  for (const mode of [dialogue, rendered]) {
    if (await host.evaluate(`${query(mode)}.getAttribute('aria-pressed') === 'false'`)) await click(mode)
    await wait('continued-reader', `${query(mode)}.getAttribute('aria-pressed') === 'true'`)
  }
  // Inspect three distinct rendered assistant rows, not a joined transcript or
  // a generic lack of errors. The positive error control must pass first.
  const rowMatches = (text, hasError) => `(() => {
    const rows = [...document.querySelectorAll('.transcript-panel article.transcript-entry[data-role="assistant"]')]
      .filter(row => row.querySelector('.markdown-content')?.innerText.trim() === ${JSON.stringify(text)})
    if (rows.length !== 1 || rows[0].getClientRects().length === 0) return false
    const badges = [...rows[0].querySelectorAll('.saved-answer-outcome')]
    return ${hasError}
      ? badges.length === 1 && badges[0].getAttribute('role') === 'note' &&
        badges[0].getAttribute('aria-label') === 'Reply ended with an error' &&
        badges[0].innerText.trim() === 'Reply ended with an error' && badges[0].getClientRects().length > 0
      : badges.length === 0
  })()`
  const genuine = rowMatches('Genuine failed reply.', true)
  const partial = rowMatches('Recovered partial reply.', false)
  const suffix = rowMatches('Final completed suffix.', false)
  await wait('continued-control', `${exactReader} && ${genuine}`)
  record('continued-control')
  await wait('continued-partial', `${exactReader} && ${genuine} && ${partial}`)
  record('continued-partial')
  await wait('continued-final', `${exactReader} && ${genuine} && ${partial} && ${suffix}`)
  record('continued-final')
  await capture('continued-response')
  await click('.transcript-header-actions .icon-button[title="Close"]')
  await wait('history-closed', `!${query(panel)} && !${query('.terminal-tab')}`)
  requireThat(continuedBytes && readEvidence(file('sessions/' + sessionName), continuedBytes.length)?.equals(continuedBytes), 'continued-source')
  record('continued-source')
  return { exactReaderPath: true, genuineErrorOutcome: true, continuedPartialWithoutOutcome: true,
    finalSuffixWithoutOutcome: true, sessionBytesUnchanged: true, terminalTabAbsent: true }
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
  await wait('markdown-visibility', prepareMarkdown())
  await capture('markdown')
  let focusRetained
  if (env.SCENARIO === 'Markdown') {
    // The existing screenshot remains unchanged. Wait out the previous pointer
    // copy's feedback so only a new activation can produce a fresh Copied state.
    const status = query(copy + ' [role=status]')
    await wait('copy-focus', `${count(copy)} === 1 && ${status}?.textContent === 'Copy block' &&
      !${query(copy)}.matches(':disabled')`)
    requireThat(await host.evaluate(`(() => {
      const button = ${query(copy)}
      button.focus({preventScroll:true})
      return document.hasFocus() && document.activeElement === button
    })()`), 'copy-focus')
    await host.key('Enter')
    await wait('copy-confirmed', `${status}?.textContent === 'Copied'`)
    focusRetained = await wait('copy-focus', `document.hasFocus() && ${count(copy)} === 1 &&
      ${status}?.textContent === 'Copied' && document.activeElement === ${query(copy)}`)
    requireThat(clipboardMatches(), 'clipboard-code')
    record('markdown-focus-verified')
  }
  return { heading: true, fencedCode: true, table: true, clipboard: true,
    ...(focusRetained ? { focusRetained } : {}) }
}

// Only the explicitly selected Settings route exercises this handoff. Inspect the
// synthetic installation; never activate an extension action or an external catalog.
async function extensionJump() {
  const panel = '#settings-panel-extensions', tab = '#settings-tab-extensions'
  const search = '.workspace-settings .settings-jump [role="searchbox"]'
  const matches = '.workspace-settings .settings-jump-results button'
  const installed = panel + ' .ext-nav button:first-child'
  const before = await readFile(settings)
  const error = panel + ' .ext-feedback > [role="alert"] > div'
  await click(search)
  await host.text('mcp')
  await wait('extension-jump-search', `document.hasFocus() && document.activeElement === ${query(search)} &&
    ${query(search)}.value === 'mcp' && ${count(matches)} === 1 && ${query(matches + ' span')}?.textContent === 'Extensions'`)
  await host.key('Enter')
  // Accept the old wrapper for the pre-Tab observation so the baseline exercises
  // the same real Tab. Neither an unready/disabled fieldset nor body focus counts.
  const anchor = await wait('extension-jump-anchor', `(() => {
    const panel = ${query(panel)}, tab = ${query(tab)}, button = ${query(installed)}, active = document.activeElement
    return document.hasFocus() && panel?.getAttribute('role') === 'tabpanel' && tab?.getAttribute('aria-selected') === 'true' &&
      panel.getAttribute('aria-labelledby') === tab.id && tab.textContent === 'Extensions' &&
      (active === panel || active === ${query('#settings-extensions')}) &&
      ${query(search)}.value === '' && button?.innerText === 'Installed' && !button.matches(':disabled') && active.id
  })()`)
  // The offline receiver has no valid OMP config path: this is the list-error
  // branch, not successful inventory discovery. Do not mask an unexpected error.
  const inventoryError = await wait('extension-jump-list', `${count(error)} === 1 &&
    ${query(error)}.textContent === 'Source unavailable. Check your OMP settings.'`)
  await host.key('Tab')
  const forward = await wait('extension-jump-tab', `(() => {
    const active = document.activeElement, button = ${query(installed)}
    return document.hasFocus() && active === button && !button.matches(':disabled') &&
      button.getAttribute('aria-pressed') === 'true' && button.innerText
  })()`)
  requireThat(anchor === 'settings-panel-extensions' && forward === 'Installed', 'extension-jump-tab')
  requireThat((await readFile(settings)).equals(before), 'extension-jump-disk')
  await click('#settings-tab-general')
  await wait('extension-jump-anchor', `${query('#settings-tab-general')}.getAttribute('aria-selected') === 'true' &&
    !${query(panel)} && ${visible('#completed-answers-expand-fill')}`)
  record('extension-jump-verified')
  return { anchor, forward, inventoryError, settingsBytesUnchanged: true }
}

async function preferences(withFonts = false) {
  const toggle = '#completed-answers-expand-fill'
  const saveButton = '.workspace-settings-footer .settings-actions .primary'
  const fonts = [
    { name: 'app', tab: '#settings-tab-general', field: '#app-font-family', key: 'appFontFamily', canonical: 'sans-serif' },
    { name: 'terminal', tab: '#settings-tab-behavior', field: '#terminal-font-family', key: 'terminalFontFamily', canonical: 'monospace' },
  ]
  const fontProof = {}
  let saveClicks = 0, closedWithoutDiscard = false
  const canonicalFontsOnDisk = async () => {
    const actual = JSON.parse(await readFile(settings, 'utf8'))
    return fonts.every(({ key, canonical }) => actual[key] === canonical) &&
      Object.fromEntries(fonts.map(({ name, key }) => [name, actual[key]]))
  }
  const fontValue = (code, field, value, guard = 'true') =>
    wait(code, `${query(field)}?.value === ${JSON.stringify(value)} && (${guard}) && ${query(field)}.value`)
  const readCleanFonts = async (code, stage) => {
    for (const { name, tab, field, canonical } of fonts) {
      await click(tab)
      const observed = await wait(code, `(() => {
        const input = ${query(field)}
        const clean = ${query(saveButton)}?.disabled === true &&
          !${query('.settings-draft-review')} && !${query('.settings-save-error')}
        return input?.value === ${JSON.stringify(canonical)} && clean && { value: input.value, clean }
      })()`)
      fontProof[name][stage] = observed.value
      fontProof[name][stage === 'acknowledged' ? 'cleanAfterSave' : 'cleanAfterRestart'] = observed.clean
    }
  }
  await click('.topbar-settings')
  await click('#settings-tab-general')
  await wait('initial-option', `${visible(toggle)} && !${query(toggle)}.checked`)
  const jump = env.SCENARIO === 'Settings' ? await extensionJump() : null
  if (withFonts) {
    const baselineDisk = await until('initial-option', canonicalFontsOnDisk)
    await wait('initial-option', `${query(saveButton)}.disabled`)
    for (const { name, tab, field, canonical } of fonts) {
      await click(tab)
      const baseline = await fontValue('initial-option', field, canonical)
      await click(field)
      const focusedEnd = await wait('input-focused', `(() => {
        const input = ${query(field)}
        return document.hasFocus() && document.activeElement === input &&
          input.selectionStart === input.value.length && input.selectionEnd === input.value.length
      })()`)
      await host.text(' ')
      await fontValue('option-changed', field, canonical + ' ',
        `document.activeElement === ${query(field)} && !${query(saveButton)}.disabled`)
      fontProof[name] = { baseline, baselineDisk: baselineDisk[name], focusedEnd }
    }
    await click('#settings-tab-general')
  }
  await click(toggle)
  await wait('option-changed', `${query(toggle)}.checked`)
  if (withFonts) {
    // Revisit both fields after blur and before the original, single Save.
    for (const { name, tab, field, canonical } of [...fonts].reverse()) {
      await click(tab)
      fontProof[name].raw = await fontValue('option-changed', field, canonical + ' ')
    }
  }
  await click(saveButton)
  ++saveClicks
  await wait('save-acknowledged', `!${query('.settings-save-error')} && ${query('.settings-save-status')}?.textContent.includes('were saved')`)
  await until('option-persisted', async () => JSON.parse(await readFile(settings, 'utf8')).completedAnswersExpandFill === true)
  if (withFonts) {
    await readCleanFonts('save-acknowledged', 'acknowledged')
    const persisted = await until('option-persisted', canonicalFontsOnDisk)
    for (const { name } of fonts) fontProof[name].persisted = persisted[name]
    await click('.workspace-settings .settings-header .icon-button')
    closedWithoutDiscard = await wait('settings-closed', `!${query('.workspace-settings')} && !${query('#settings-discard-title')}`)
  }
  record('saved-on-disk')
  const previous = host.pid
  await host.stop()
  host = undefined
  await open()
  requireThat(host.pid !== previous, 'process-reused')
  await click('.topbar-settings')
  await click('#settings-tab-general')
  await wait('option-after-restart', `${visible(toggle)} && ${query(toggle)}.checked`)
  if (withFonts) {
    await readCleanFonts('option-after-restart', 'restarted')
    await click('#settings-tab-general')
    await wait('option-after-restart', `${visible(toggle)} && ${query(toggle)}.checked`)
  }
  await host.evaluate(`${query(toggle)}.scrollIntoView({block:'center',behavior:'instant'})`)
  await capture('settings-restarted')
  await host.key('Escape')
  await wait('settings-closed', `!${query('.workspace-settings')}`)
  return { restarted: true, completedAnswersExpandFill: true, ...(jump ? { extensionJump: jump } : {}),
    ...(withFonts ? { saveClicks, closedWithoutDiscard, fonts: fontProof } : {}) }
}

async function resume() {
  const keyboard = env.SCENARIO === 'ArchiveEnter'
  if (keyboard) {
    requireThat(await host.evaluate(`${query(search)}.value === 'cobalt' && ${count('.session-select')} === 1 &&
      ${visible(target)} && !${query('.terminal-tab')} && !${query('.transcript-panel')}`), 'archive-return')
    await missing(file('copy-actor'))
    record('archive-before-resume')
  }
  const name = await startTab(1, '.session-item .session-play[title="Resume session"]')
  requireThat(await readFile(file(`resumed-${name}`), 'utf8') === sessionName, 'resume-target')
  await send(name, 'alpha', 'alpha')
  await exit(name, 'alpha')
  if (keyboard) {
    await host.stop()
    host = undefined
    requireThat(readEvidence(file('copy-actor'), 1)?.equals(Buffer.from('P')), 'archive-actor')
    record('archive-resume-control')
  }
  return { selection: 'Cobalt report', exactResumePath: true, ...(keyboard ? { queryPreserved: true,
    interactiveEntriesBeforeResume: 0, interactiveEntriesAfterResume: 1 } : {}) }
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

async function plainNewSettings() {
  const button = '.workspace-heading .workspace-new'
  const selector = 'offline-fixture/primary-model-with-a-long-literal-name-for-compact-preview-and-an-explicit-suffix-not-an-active-model:high,@backup:low'
  await host.resize(1040, 710)
  // Probe rendered, separate sources. Never pass a parsed/effective model to the receiver.
  await wait('plain-sources', `(() => {
    const one = (scope, css) => { const matches = scope.querySelectorAll(css); return matches.length === 1 && matches[0] }
    const header = one(document, '.workspace-heading'), b = header && one(header, '.workspace-new')
    const s = header && one(header, '.workspace-launch-settings'), p = header && one(header, '.workspace-launch-declaration')
    if (!b || b.disabled || b.textContent.trim() !== 'New session' || !s || !p || s === p ||
        !s.id || !p.id || s.id === p.id || (b.getAttribute('aria-describedby') || '').trim().split(/\\s+/).join(' ') !== s.id + ' ' + p.id ||
        ![s,p].every(el => document.querySelectorAll('#' + CSS.escape(el.id)).length === 1)) return false
    const text = el => Array.from(el.children, child => child.textContent.trim())
    const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
    return same(text(s), ['Last read from OMP settings','Model selector: ' + ${JSON.stringify(selector)},'Default reasoning level: medium']) &&
      same(text(p), ['Read from .omp/config.yml','Model selector: local-fixture/project:low',
        'Default reasoning level: off','OMP selects the active settings at startup.'])
  })()`)
  record('plain-sources')
  // Range fragments show the configured selector itself wrapped, not just another label.
  const layout = plainNewLayout(selector)
  await wait('plain-wrap', layout)
  record('plain-wrap')
  await capture('plain-new-compact')
  requireThat(await host.evaluate(layout), 'plain-wrap')
  const entries = async () => (await readdir(root)).filter(n => /^(?:plain-|resumed-)?terminal-/.test(n)).sort()
  requireThat(!(await entries()).length && await host.evaluate(`!${query('.terminal-tab')} && !${query('.terminal-pane')}`), 'plain-actor')
  await missing(file('copy-actor'))
  // Listen only; host.click uses the native transport. Count duplicates and reject synthetic/keyboard clicks.
  requireThat(await host.evaluate(`(() => {
    const b = ${query(button)}; if (!b || window.__nativePlainNew) return false
    let clicks = 0, invalid = false
    const observe = e => { clicks++; if (!b.contains(e.target) || !e.isTrusted || e.button !== 0 || !e.detail) invalid = true }
    window.addEventListener('click', observe, {capture:true, passive:true})
    window.__nativePlainNew = () => { window.removeEventListener('click', observe, true); delete window.__nativePlainNew; return clicks === 1 && !invalid }
    return true
  })()`), 'plain-click')
  record('plain-actor')
  const name = await startTab(1, button)
  requireThat(await host.evaluate('window.__nativePlainNew?.() === true') &&
    readEvidence(file('plain-' + name), 6)?.equals(Buffer.from('plain\n')), 'plain-click')
  record('plain-click')
  await send(name, 'exit', 'exit')
  await wait('successful-exit', visible('.terminal-tab.is-active.is-exited > button[aria-label*="Process completed successfully"]'))
  await host.stop()
  host = undefined
  requireThat(JSON.stringify(await entries()) === JSON.stringify(['plain-' + name, name]) &&
    readEvidence(file('copy-actor'), 1)?.equals(Buffer.from('P')) &&
    readEvidence(file(name), 11)?.equals(Buffer.from('ready\nexit\n')), 'plain-exit')
  record('plain-exit')
  return { distinctSources: 2, orderedDescriptions: true, literalSelectorWrapped: true, compactNoOverflow: true,
    interactiveEntriesBefore: 0, trustedNewClicks: 1, interactiveEntriesAfter: 1, ptyReady: 1, ptyExit: 1, explicitLaunchFlags: 0 }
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
  record('launch')
  await open()
  // Match the final English viewport of layout() for a targeted Markdown capture.
  if (['Markdown', 'ContinuedResponse', 'ShakeHistory', 'ArchiveTrust'].includes(env.SCENARIO)) await host.resize(1400, 880)
  if (selected('Interface')) await run('Interface', layout)
  if (selected('Sessions') || selected('Markdown') || env.SCENARIO === 'ArchiveEnter') {
    await run('Sessions', sessions)
    if (selected('Markdown')) await run('Markdown', markdown)
    await click('.transcript-header-actions .icon-button[title="Close"]')
    await wait('history-closed', `!${query('.transcript-panel')}`)
    if (selected('Sessions') || env.SCENARIO === 'ArchiveEnter') {
      await run('Resume', resume)
      if (selected('Settings')) {
        await host.stop()
        host = undefined
        await open()
      }
    }
  }
  if (selected('Settings')) await run('Settings', preferences)
  if (env.SCENARIO === 'PlainNewSettings') await run('PlainNewSettings', plainNewSettings)
  if (env.SCENARIO === 'ArchiveTrust') await run('ArchiveTrust', archiveTrust)
  if (env.SCENARIO === 'ShakeHistory') await run('ShakeHistory', shakeHistory)
  if (env.SCENARIO === 'ContinuedResponse') await run('ContinuedResponse', continuedResponse)
  if (env.SCENARIO === 'SessionCopy') await run('SessionCopy', sessionCopy)
  if (env.SCENARIO === 'SettingsFonts') await run('SettingsFonts', () => preferences(true))
  if (env.SCENARIO === 'ProviderSettings') await run('ProviderSettings', async () => {
    const { exerciseProviderSettings } = await import('./provider-settings.mjs')
    return exerciseProviderSettings({ root, settings, click, wait, until, record, capture,
      evaluate: expression => host.evaluate(expression),
      stop: async () => { await host.stop(); host = undefined },
      restart: async () => { const before = host.pid; await host.stop(); host = undefined; await open()
        requireThat(host.pid !== before, 'process-reused') } })
  })
  if (env.SCENARIO === 'TerminalMonitorSwap') await run('TerminalMonitorSwap', async () => {
    const { exerciseSwap } = await import('./monitor-swap.mjs')
    return exerciseSwap({ file, root, host, startTab, click, wait, record, focused, capture, stop: async () => { await host.stop(); host = undefined } })
  })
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
  requireThat(completeScenarios(result, steps), 'scenario-contract')
  result.status = 'passed'
} catch (error) {
  result.status = 'failed'
  if (current) result.scenarios[current].status = 'failed'
  const code = failureCode(error?.message)
  result.failure ??= code
  // Retain only file/line coordinates from our own witness, never native command arguments.
  const location = typeof error?.stack === 'string' ? error.stack.match(/native-smoke\/(host|run|clipboard|report)\.mjs:(\d+):\d+/) : undefined
  const nativeFailure = safeNativeFailure(code, error?.nativeFailure)
  steps.push({ step: 'failure', code, ...(nativeFailure ? { nativeFailure } : {}), file: location?.[1], line: Number(location?.[2]) || undefined })
  if (cleanupFailed(error)) steps.push({ step: 'cleanup-failure' })
  process.exitCode = 1
  // Cleanup can itself hang or be interrupted. Keep the primary failure and location.
  record(result.failure)
} finally {
  try { await host?.stop() } catch {
    result.status = 'failed'
    result.failure ??= 'cleanup'
    steps.push({ step: 'cleanup-failure' })
    process.exitCode = 1
  }
  clearTimeout(deadline)
  if (!result.failure || steps.at(-1)?.step !== result.failure) record(result.failure ?? 'complete')
  console.log(result.status === 'passed' ? 'Native smoke passed.' : 'Native smoke failed. See the diagnostics artifact.')
}
