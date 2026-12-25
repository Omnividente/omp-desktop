import { beginScenario, completeScenarios, failureCode, identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './proof-host.mjs'
import { clipboardMatches, codeBlock, matchesCode } from './clipboard.mjs'
import { geometry } from './visual/regions.mjs'

const env = { ...process.env }
const local = false
requireThat(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' && env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' && env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/dot/proof-01111-native' && env.SCENARIO === 'focused' && /^[a-f0-9]{40}$/.test(env.SOURCE_SHA), 'hosted-only')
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
  terminalProgram: 'synthetic offline PTY receiver', updater: 'out-of-scope',
}
const started = Date.now()
const steps = []
let current, host, settings, appEnv, sessionName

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
  for (const dir of ['workspace', 'second', 'sessions', 'agent', 'home', 'tmp', 'config']) {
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
  for (let i=0; i<505; i++) await writeFile(file('sessions/bad-'+i+'.jsonl'), '{}\n',{flag:'wx'})
  const folder = join(config, 'com.ompdesk.desktop')
  await mkdir(folder, { mode: 0o700 })
  settings = join(folder, 'settings.json')
  const workspace = file('workspace')
  await writeFile(settings, JSON.stringify({ ompExecutable: receiver, sessionRoot: file('sessions'),
    lastWorkspace: workspace, recentWorkspaces: [workspace, file('second')], language: 'en', railMode: 'expanded',
    desktopTheme: 'dark', completedAnswersExpandFill: false, providerEnv: {} }), { flag: 'wx' })
  for (const [title, text] of [
    ['Cobalt report', '## Native report\n\n```js\n' + codeBlock + '```\n\n| Name | Count |\n| --- | --- |\n| Pear | 42 |'],
    ['Amber notes', 'Unrelated saved text'], ['Twin report','First'], ['Twin report','Second'],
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


let phase='seed'
const mark=s=>{phase=s;record(s)}
try {
 await seed(); await open(); await host.resize(1400,880)
 mark('warnings')
 const toggle='.app-warning-toggle', entries='.app-session-warnings li'
 await wait('collapsed',query(toggle)+"?.getAttribute('aria-expanded')==='false' && "+query(toggle)+".textContent.includes('505') && "+count(entries)+"===0")
 await click(toggle)
 await wait('expand',count(entries)+'===505 && '+count(entries+' button')+'===505 && '+query(entries+' strong')+".textContent.endsWith('.jsonl')")
 await capture('warnings');await host.key('Enter');await wait('collapse',count(entries)+'===0')
 result.scenarios.warnings=505

 mark('pin-message');await host.resize(1040,710)
 const historyOf=title=>'.session-item:has(.session-select[aria-label="'+title+'"]) .session-transcript'
 await click(historyOf('Cobalt report'));await click('.transcript-reference-pin')
 await wait('pinned',count('.transcript-reference-bar select option')+'===2')
 await host.key('Escape');await wait('history-closed',count('.transcript-panel')+'===0')
 mark('pins-other');await click(historyOf('Amber notes'))
 const all='.transcript-reference-bar button:last-of-type', remove='.transcript-reference-bar [aria-label="Remove selected pin"]', choose='.transcript-reference-bar select'
 await wait('all-pins',query(all)+"?.textContent.includes('All pins') && "+count(choose)+'===0')
 await click(all);await wait('pins-focus','document.activeElement==='+query(choose)+' && '+count(choose+' option')+'===2')
 await capture('pins');await click(all);await wait('focus-back','document.activeElement==='+query(all)+' && '+count(choose)+'===0')
 await host.key('Enter');await wait('management-reopened','document.activeElement==='+query(choose));await host.key('ArrowDown');await host.key('Enter')
 await click(remove);await wait('removed-other',count('.transcript-reference-bar')+'===0');await host.key('Escape');await wait('history-closed',count('.transcript-panel')+'===0')
 await click(historyOf('Cobalt report'));await wait('original-unpinned',visible('.transcript-reference-pin')+' && '+count('.transcript-reference-bar')+'===0')
 await host.key('Escape');await wait('history-closed',count('.transcript-panel')+'===0');result.scenarios.pins='persisted-cancelled-and-removed';await host.resize(1400,880)
 mark('twins')
 await click(search);await host.text('twin');await wait('filtered',count('.session-select')+'===2')
 const play='.session-item:not(.is-open) .session-play[title="Resume session"]'
 const names=[]
 for (let i=1;i<=2;i++) {
  mark('resume-'+i)
  await wait('available',count(play)+'==='+ (3-i)+' && !'+query(play)+'.disabled')
  await host.click(play)
  await wait('resumed',count('.terminal-tab')+'==='+i+' && '+focused)
  const name=await until('resumed-pty',async()=>{const files=(await readdir(root)).filter(n=>n.startsWith('resumed-terminal-'));return files.length===i && files.find(n=>!names.includes(n))})
  names.push(name)
  await send(name.slice(8),i===1?'alpha':'beta',i===1?'alpha':'beta')
 }
 const files=await Promise.all(names.map(n=>readFile(file(n),'utf8')))
 requireThat(new Set(files).size===2,'distinct-resume')
 mark('save'); await click('.workspace-overview-button');await click('.saved-work-tabs-actions button:first-child')
 const rows='.saved-work-tabs-resume'
 await wait('saved',count(rows)+'===2 && '+count(rows+' bdi')+'===2')
 const labels=await host.evaluate('Array.from(document.querySelectorAll(".saved-work-tabs-resume"),e=>e.getAttribute("aria-label"))')
 requireThat(new Set(labels).size===2 && files.every(f=>labels.some(l=>l.includes(f))),'distinct-labels')
 await host.evaluate(query(rows)+".scrollIntoView({block:'center',behavior:'instant'})");await capture('twins')
 await click('.saved-work-tabs-list li:first-child .saved-work-tabs-remove');await wait('removed',count(rows)+'===1 && '+count(rows+' bdi')+'===0')
 result.scenarios.saved='distinct-resumed-and-removed'
 mark('second-project');await click('button.project-item[title^="second"]');await wait('second-selected',visible('button.project-item.is-active[title^="second"]'))
 const third=await startTab(3,'.new-session-button');await send(third,'alpha','alpha')
 mark('picker');await host.key('Control+Shift+F6');const trigger='.terminal-tab-picker-trigger[aria-keyshortcuts="Control+Shift+F6"]'
 await wait('shortcut','document.activeElement==='+query(trigger));await host.key('Enter')
 const sel='.terminal-tab-picker-folder select', hits='.terminal-tab-picker-result'
 await wait('folder-options',count(sel+' option')+'===3 && '+count(hits)+'===3 && document.activeElement.matches(".terminal-tab-picker input")')
 await host.key('Tab');await wait('folder-focus','document.activeElement==='+query(sel))
 mark('choose');await host.key('ArrowDown');await host.key('Enter')
 await wait('scoped',query(sel)+'.selectedIndex===1 && '+count(hits)+'===('+query(sel)+'.selectedOptions[0].textContent.endsWith("second")?1:2)')
 await capture('folders');result.scenarios.folders='filtered';result.status='passed';record('complete')
} catch(err){result.status='failed';result.failure=phase;console.log(phase, /^[a-z-]+$/.test(err.message)?err.message:'transport');record('failed');process.exitCode=1; if(host)await capture('diagnostic').catch(()=>{})}finally{await host?.stop()}
