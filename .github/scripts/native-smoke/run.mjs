import { identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './host.mjs'
import { failurePhase } from './folder-receipt.mjs'
import { exercise,mark,makeFixture } from './folder.mjs'
import { dirname,normalize } from 'node:path'
const env=process.env,tree='afdec30d042d93c382639bd940afa3406ebdbaaa',source='40e7f7251df7e5ef6777c737370420bc6e1e802c',branch='dot/proof-terminal-folder-scope-r3-linux-native'
const samePath=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
requireThat(!windows&&process.argv.length===3&&process.argv[2]==='--folder-scope'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&
 env.RUNNER_ARCH==='X64'&&env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_RUN_ATTEMPT==='1'&&
 env.GITHUB_REF==='refs/heads/'+branch&&/^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')&&/^[a-f0-9]{40}$/.test(source)&&env.SOURCE_SHA===source&&
 env.SOURCE_BRANCH===branch&&env.SCENARIO==='TerminalFolderScope'&&(windows?env.RUNNER_OS==='Windows'&&env.NATIVE_593_WV2:process.platform==='linux'&&env.RUNNER_OS==='Linux'&&/^:\d+$/.test(env.DISPLAY)),'folder-admission')
const git=ref=>execFileSync('git',['-C','product','rev-parse',ref],{encoding:'utf8'}).trim()
requireThat(git('HEAD')===source&&git('HEAD^{tree}')===tree,'folder-product')
const temp=await realpath(env.RUNNER_TEMP)
requireThat(samePath(env.RUNNER_TEMP,temp),'folder-temp')
const root=await mkdtemp(join(temp,'native-'))
requireThat(samePath(await realpath(root),root)&&samePath(dirname(root),temp),'folder-root')
const file=n=>join(root,n),exe=await realpath(join('product/src-tauri/target/debug',windows?'omp-desktop.exe':'omp-desktop'))
const receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'))
requireThat(samePath(receiver,join(temp,windows?'receiver.exe':'receiver')),'folder-receiver-path')
const expected=windows?await realpath(env.NATIVE_593_WV2):undefined
if(windows)requireThat(samePath(expected,env.NATIVE_593_WV2),'folder-browser-path')
const result={...identity(env),sourceTree:tree,status:'running',cases:[],officialCliExecuted:false,pty:false,installer:false}
const started=Date.now(),steps=[];let host,settings,appEnv
function record(step){steps.push({step,elapsedMs:Date.now()-started});save(join(temp,'native-diagnostics/steps.json'),steps);save(join(temp,'native-evidence/result.json'),result)}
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
  requireThat(samePath(await realpath(config),config),'folder-config-path')
  for(const d of ['workspace','sessions','agent','home','tmp','config'])requireThat(samePath(await realpath(file(d)),file(d)),'folder-root')
  const folder = join(config, 'com.ompdesk.desktop')
  await mkdir(folder, { mode: 0o700 })
  requireThat(samePath(await realpath(folder),folder),'folder-settings-path')
  settings = join(folder, 'settings.json')
  const workspace = file('workspace')
  const paths=[join(workspace,'alpha','App'),join(workspace,'alpha','App','child'),join(workspace,'beta','App')]
  for(const d of [join(workspace,'alpha'),paths[0],paths[1],join(workspace,'beta'),paths[2]])await mkdir(d,{mode:0o700})
  await writeFile(settings, JSON.stringify({ ompExecutable: receiver, sessionRoot: file('sessions'),
    lastWorkspace: paths[0], recentWorkspaces: paths, favoriteWorkspaces: paths, language: 'en', railMode: 'expanded',
    desktopTheme: 'dark', completedAnswersExpandFill: false, providerEnv: {} }), { flag: 'wx' })
  for(const d of paths){await mkdir(join(d,'.omp'));await mkdir(join(d,'.omp','agents'))}
  await writeFile(file('agent/config.yml'),mark,{flag:'wx'});await writeFile(file('receipt.log'),'',{flag:'wx'})
  for(const d of ['workspace','sessions','agent','home','tmp','config'])requireThat(samePath(await realpath(file(d)),file(d)),'folder-root')
  requireThat(samePath(await realpath(folder),folder)&&samePath(await realpath(settings),settings),'folder-settings-path')

}



try{
 record('seed');await seed();await writeFile(file('fixture-version'),'19.8.14',{flag:'wx'})
 const fixture=await makeFixture(root,settings)
 await fixture.verify(false);record('launch');host=await launch(root,appEnv,exe,expected)
 requireThat(host.engine===(windows?'WebView2':'WebKitGTK')&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(host.version),'folder-engine')
 result.engine=host.engine;result.engineVersion=host.version;record('host-attached')
 result.cases.push(await exercise(host,exe,fixture,record));await host.stop();host=undefined
 await fixture.verify(true);result.status='passed';record('complete')
}catch(e){
 result.status='failed';result.failurePhase=failurePhase(e?.message);record('failed');process.exitCode=1
}finally{try{await host?.stop()}catch{result.status='failed';result.failurePhase='cleanup';process.exitCode=1;record('cleanup-failed')}}
