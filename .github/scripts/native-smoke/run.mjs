import { failureCode, identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './host.mjs'
import { bash615, product615, tree615, witness615, seed615, homeSurface615 } from './bash-history.mjs'

const env = { ...process.env }
const local = process.argv[2] === '--local-linux'
const only615 = process.argv.length===3 && process.argv[2] === '--bash-history-615'
const hostedOs = windows ? env.RUNNER_OS === 'Windows' : process.platform === 'linux' &&
  env.RUNNER_OS === 'Linux' && /^:\d+$/.test(env.DISPLAY)
{
  requireThat(only615 && !local && !windows && process.platform==='linux', 'refresh-592-admission')
  requireThat(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.RUNNER_ARCH === 'X64' && env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' &&
    env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REF === `refs/heads/${witness615}` && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') &&
    env.SOURCE_BRANCH==='refs/pull/615/head' && env.SOURCE_SHA === product615 && env.SCENARIO === 'BashHistory615' && hostedOs && (!windows || (env.NATIVE_592_WV2 &&
    typeof env.NATIVE_592_CONTROL==='string' && dirname(env.NATIVE_592_CONTROL).toLowerCase()===env.RUNNER_TEMP?.toLowerCase() &&
    /^job592-[0-9a-f]{32}$/.test(basename(env.NATIVE_592_CONTROL)))), 'refresh-592-admission')
  const git = ref => execFileSync('git', ['-C', 'product', 'rev-parse', ref], { encoding: 'utf8' }).trim()
  requireThat(git('HEAD') === product615 && git('HEAD^{tree}') === tree615, 'refresh-592-product')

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
const expectedWebView2 = only615 && windows ? await realpath(env.NATIVE_592_WV2) : undefined
if (expectedWebView2 !== undefined) requireThat(expectedWebView2.toLowerCase() === env.NATIVE_592_WV2.toLowerCase(), 'refresh-592-webview-pin')
const result = {
  ...identity(env, local), status: 'running', scenarios: {}, screenshots: [],
  terminalProgram: 'synthetic read-only metadata; no PTY', updater: 'out-of-scope',
  ...(only615 && { sourceTree: tree615 }),
}
const started = Date.now()
const steps = []
let current, host, settings, appEnv, sessionName, fixture

// Two barriers outside the measurement. Only the supervisor can attest actual Job
// membership and stable process creation times; no PID is used to terminate a process.
async function bindOwned(stage) {
  if(!windows)return
  const d=env.NATIVE_592_CONTROL,req=join(d,'request-'+stage)
  requireThat([1,2].includes(stage)&&Number.isInteger(host.proofPort),'bash-615-job-bind')
  await writeFile(req+'.tmp',JSON.stringify({node:process.pid,desktop:host.pid,port:host.proofPort,receivers:[]}),{flag:'wx'})
  await rename(req+'.tmp',req)
  await until('bash-615-job-bind',async()=>{try{return await readFile(join(d,'ack-'+stage),'utf8')==='bound'}catch(e){if(e.code==='ENOENT')return false;throw e}},20000)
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
  if (only615) appEnv.NATIVE_BASH_615 = '1'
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
  fixture = await seed615(root,settings,receiver)
}

const query = selector => `document.querySelector(${JSON.stringify(selector)})`
const wait=(code,expr)=>until(code,()=>host.evaluate(expr))
const visible=sel=>`${query(sel)}?.getClientRects().length > 0`
async function open() {
  host = await launch(root, appEnv, exe, expectedWebView2)
  result.engine = host.engine
  if (expectedWebView2 !== undefined) result.webview2ExecutableBoundToEffectiveRule = true
  result.version = host.version
  requireThat(host.engine==='WebKitGTK'&&host.version==='2.52.6-0ubuntu0.24.04.2','bash-615-engine-version')
  if (only615) {
    host.proofPhase = 'surface'
    let last
    try{await until('bash-615-home-surface',async()=>{last=await host.evaluate(`(${homeSurface615})(${JSON.stringify({windows,row:fixture.row})})`);return last?.ok===true})}
    catch(e){record('home-refused-'+(/^[a-z-]{1,60}$/.test(last?.reason??'')?last.reason:'unknown'));throw e}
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
  record('launch')
  await open()
  if (only615) {
    current = 'BashHistory615'
    result.scenarios.BashHistory615 = { status: 'running' }
    result.isolation = windows ? 'synthetic receiver and fresh hosted profile; verified per-program outbound block' :
      'synthetic receiver and fresh hosted profile; loopback-only network namespace'
    result.scenarios.BashHistory615 = await bash615({ host, root, settings, exe, receiver, record, fixture, bindOwned })
  }
  requireThat(!result.failure, 'smoke-timeout')
  requireThat(result.scenarios.BashHistory615?.status === 'passed', 'scenario-contract')
  result.status = only615 && windows ? 'awaiting-owned-cleanup' : 'passed'
} catch (error) {
  result.status = 'failed'
  if (current) result.scenarios[current].status = 'failed'
  result.failure ??= only615 && (error.message === 'webview-browser-path' || /^(?:refresh-592|bash-615)-[a-z0-9-]{1,96}$/.test(error.message)) ? error.message : failureCode(error.message)
  // Retain only file/line coordinates from our own witness, never native command arguments.
  const location = error.stack?.match(/native-smoke\/(host|run|clipboard|report|bash-history)\.mjs:(\d+):\d+/)
  const cdp=only615 && result.failure==='cdp-command' &&
    ['Browser.getVersion','Runtime.evaluate','Input.dispatchMouseEvent','Input.insertText','Input.dispatchKeyEvent'].includes(error.proofCdpMethod)
  steps.push({ step: 'failure', code: result.failure, file: location?.[1], line: Number(location?.[2]) || undefined,
    ...(cdp && {method:error.proofCdpMethod,phase:/^[a-z][a-z0-9-]{0,40}$/.test(host?.proofPhase??'')?host.proofPhase:'attach'}) })
  if (error.cleanupFailed === true) steps.push({ step: 'cleanup-failure' })
  process.exitCode = 1
  // Cleanup can itself hang or be interrupted. Keep the primary failure and location.
  record(result.failure)
} finally {
  try { const stopped=await host?.stop();if(only615 && stopped)result.desktopStop=stopped
    if(!result.failure&&result.scenarios.BashHistory615?.status==='passed'){const after=await fixture.verify();requireThat(JSON.stringify(after.counts)===JSON.stringify(result.scenarios.BashHistory615.metadataReads),'bash-615-post-stop-audit');result.postStopRawFilesUnchanged=true}
 } catch {
    result.status = 'failed'
    result.failure ??= 'cleanup'
    steps.push({ step: 'cleanup-failure' })
    process.exitCode = 1
  }
  clearTimeout(deadline)
  if (!result.failure || steps.at(-1)?.step !== result.failure) record(result.failure ?? (only615&&windows?'awaiting-owned-cleanup':'complete'))
  console.log(result.status==='awaiting-owned-cleanup'?'Native route complete; owned teardown pending.':
    result.status === 'passed' ? 'Native smoke passed.' : 'Native smoke failed. See the diagnostics artifact.')
}
