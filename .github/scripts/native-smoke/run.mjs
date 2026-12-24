import { failureCode, identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './host.mjs'
import { refresh592, refresh592Metadata, product592, tree592, witness592, seedRefresh592 } from './saved-restore-collision.mjs'

const env = { ...process.env }
const local = process.argv[2] === '--local-linux'
const only592 = process.argv.length===3 && process.argv[2] === '--saved-restore-collision'
const hostedOs = windows ? env.RUNNER_OS === 'Windows' : process.platform === 'linux' &&
  env.RUNNER_OS === 'Linux' && /^:\d+$/.test(env.DISPLAY)
{
  requireThat(only592 && !local, 'refresh-592-admission')
  requireThat(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.RUNNER_ARCH === 'X64' && env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' &&
    env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REF === `refs/heads/${witness592}` && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') &&
    env.SOURCE_BRANCH==='refs/pull/613/head' && env.SOURCE_SHA === product592 && env.SCENARIO === 'SavedRestoreCollision' && hostedOs && (!windows || (env.NATIVE_592_WV2 &&
    typeof env.NATIVE_592_CONTROL==='string' && dirname(env.NATIVE_592_CONTROL).toLowerCase()===env.RUNNER_TEMP?.toLowerCase() &&
    /^job592-[0-9a-f]{32}$/.test(basename(env.NATIVE_592_CONTROL)))), 'refresh-592-admission')
  const git = ref => execFileSync('git', ['-C', 'product', 'rev-parse', ref], { encoding: 'utf8' }).trim()
  requireThat(git('HEAD') === product592 && git('HEAD^{tree}') === tree592, 'refresh-592-product')

}

const temp = await realpath(env.RUNNER_TEMP)
const root = await mkdtemp(join(temp, 'native-'))
requireThat((windows?root.toLowerCase():root)===(windows?(await realpath(root)).toLowerCase():await realpath(root)) && dirname(root)===temp,'refresh-592-root')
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
let linuxOwners=null
async function bindOwned(stage,owners) {
  if(!windows){
    requireThat([1,2].includes(stage) && (stage===1?!linuxOwners:!!linuxOwners),'waiting-595-linux-bind');const now=await Promise.all(Object.values(owners).map(async pid=>{
      requireThat(Number.isSafeInteger(pid) && pid>1 && await realpath('/proc/'+pid+'/exe')===receiver,'waiting-595-linux-owner')
      const raw=await readFile('/proc/'+pid+'/stat','utf8'),born=raw.slice(raw.lastIndexOf(')')+2).split(' ')[19];requireThat(/^\d+$/.test(born),'waiting-595-linux-start');return [pid,born]
    }));requireThat(now.length===1 && (stage===1||JSON.stringify(linuxOwners)===JSON.stringify(now)),'waiting-595-linux-count');linuxOwners=now;return
  }
  const d=env.NATIVE_592_CONTROL,req=join(d,'request-'+stage),rx=['b1'].map(key=>owners[key])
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
    OMP_EXECUTABLE: receiver, NATIVE_FIXTURE: root, NATIVE_FIXTURE_PARENT: temp, PI_CODING_AGENT_DIR: file('agent'), CODEX_HOME: file('codex'),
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
  for(const d of ['workspace','sessions','agent','home','tmp','config'])requireThat((await lstat(file(d))).isDirectory() && await realpath(file(d))===file(d),'refresh-592-fixture-path')
  fixture = await seedRefresh592(workspace,file('sessions'),settings,receiver)
}

const query = selector => `document.querySelector(${JSON.stringify(selector)})`
const wait=(code,expr)=>until(code,()=>host.evaluate(expr))
const visible=sel=>`${query(sel)}?.getClientRects().length > 0`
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
}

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
    current = 'SavedRestoreCollision'
    result.scenarios.SavedRestoreCollision = { status: 'running' }
    result.isolation = windows ? 'synthetic receiver and fresh hosted profile; verified per-program outbound block' :
      'synthetic receiver and fresh hosted profile; loopback-only network namespace'
    result.scenarios.SavedRestoreCollision = await refresh592({ host, root, settings, exe, receiver, record, fixture, bindOwned })
  }
  requireThat(!result.failure, 'smoke-timeout')
  requireThat(result.scenarios.SavedRestoreCollision?.status === 'passed', 'scenario-contract')
  result.status = only592 && windows ? 'awaiting-owned-cleanup' : 'passed'
} catch (error) {
  result.status = 'failed'
  if (current) result.scenarios[current].status = 'failed'
  result.failure ??= only592 && (error.message === 'webview-browser-path' || /^(?:refresh-592|waiting-595)-[a-z0-9-]{1,48}$/.test(error.message)) ? error.message : failureCode(error.message)
  // Retain only file/line coordinates from our own witness, never native command arguments.
  const location = error.stack?.match(/native-smoke\/(host|run|clipboard|report|saved-restore-collision)\.mjs:(\d+):\d+/)
  const cdp=only592 && result.failure==='cdp-command' &&
    ['Browser.getVersion','Runtime.evaluate','Input.dispatchMouseEvent','Input.insertText','Input.dispatchKeyEvent'].includes(error.proofCdpMethod)
  steps.push({ step: 'failure', code: result.failure, file: location?.[1], line: Number(location?.[2]) || undefined,
    ...(cdp && {method:error.proofCdpMethod,phase:/^[a-z][a-z0-9-]{0,40}$/.test(host?.proofPhase??'')?host.proofPhase:'attach'}) })
  if (error.cleanupFailed === true) steps.push({ step: 'cleanup-failure' })
  process.exitCode = 1
  // Cleanup can itself hang or be interrupted. Keep the primary failure and location.
  record(result.failure)
} finally {
  try { const stopped=await host?.stop();if(only592 && stopped)result.desktopStop=stopped
    if(!windows && linuxOwners)await until('waiting-595-linux-receivers-still-live',async()=>{
      const statuses=await Promise.all(linuxOwners.map(async([pid,born])=>{try{const raw=await readFile('/proc/'+pid+'/stat','utf8'),v=raw.slice(raw.lastIndexOf(')')+2).split(' ');return v[0]==='Z'||v[19]!==born}catch(e){if(e.code==='ENOENT')return true;throw e}}));return statuses.every(Boolean)
    });if(!windows && !result.failure){requireThat(linuxOwners?.length===1,'waiting-595-linux-missing');result.receiverInactiveAfterTeardown=true} } catch {
    result.status = 'failed'
    result.failure ??= 'cleanup'
    steps.push({ step: 'cleanup-failure' })
    process.exitCode = 1
  }
  clearTimeout(deadline)
  if (!result.failure || steps.at(-1)?.step !== result.failure) record(result.failure ?? (only592&&windows?'awaiting-owned-cleanup':'complete'))
  console.log(result.status==='awaiting-owned-cleanup'?'Native route complete; owned teardown pending.':
    result.status === 'passed' ? 'Native smoke passed.' : 'Native smoke failed. See the diagnostics artifact.')
}
