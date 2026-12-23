import { failureCode, identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './host.mjs'
import { one,mark,readStamp } from './steering.mjs'
import { dirname,normalize } from 'node:path'
const env=process.env,tree='0976392e37560099a6d5b5dbb98cce6c560289d3',source='a94b88f5c17ca21b2e0f7e38d4e6151795e6e8c6',branch='dot/proof-steering-setting-native-r2'
const samePath=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
requireThat(process.argv.length===3&&process.argv[2]==='--steering'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&
 env.RUNNER_ARCH==='X64'&&env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_RUN_ATTEMPT==='1'&&
 env.GITHUB_REF==='refs/heads/'+branch&&/^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')&&/^[a-f0-9]{40}$/.test(source)&&env.SOURCE_SHA===source&&
 env.SOURCE_BRANCH==='refs/pull/597/head'&&env.SCENARIO==='Steering'&&(windows?env.RUNNER_OS==='Windows'&&env.NATIVE_593_WV2:
 process.platform==='linux'&&env.RUNNER_OS==='Linux'&&/^:\d+$/.test(env.DISPLAY)),'steering-admission')
const git=ref=>execFileSync('git',['-C','product','rev-parse',ref],{encoding:'utf8'}).trim()
requireThat(git('HEAD')===source&&git('HEAD^{tree}')===tree,'steering-product')
const temp=await realpath(env.RUNNER_TEMP)
requireThat(samePath(env.RUNNER_TEMP,temp),'steering-temp')
const root=await mkdtemp(join(temp,'native-'))
requireThat(samePath(await realpath(root),root)&&samePath(dirname(root),temp),'steering-root')
const file=n=>join(root,n),exe=await realpath(join('product/src-tauri/target/debug',windows?'omp-desktop.exe':'omp-desktop'))
const receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'))
requireThat(samePath(receiver,join(temp,windows?'receiver.exe':'receiver')),'steering-receiver-path')
const expected=windows?await realpath(env.NATIVE_593_WV2):undefined
if(windows)requireThat(samePath(expected,env.NATIVE_593_WV2),'steering-browser-path')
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
  requireThat(samePath(await realpath(config),config),'steering-config-path')
  for(const d of ['workspace','sessions','agent','home','tmp','config'])requireThat(samePath(await realpath(file(d)),file(d)),'steering-root')
  const folder = join(config, 'com.ompdesk.desktop')
  await mkdir(folder, { mode: 0o700 })
  requireThat(samePath(await realpath(folder),folder),'steering-settings-path')
  settings = join(folder, 'settings.json')
  const workspace = file('workspace')
  await writeFile(settings, JSON.stringify({ ompExecutable: receiver, sessionRoot: file('sessions'),
    lastWorkspace: workspace, recentWorkspaces: [workspace], language: 'en', railMode: 'expanded',
    desktopTheme: 'dark', completedAnswersExpandFill: false, providerEnv: {} }), { flag: 'wx' })
  await mkdir(join(workspace,'.omp')); await mkdir(join(workspace,'.omp','agents'))
  await writeFile(file('agent/config.yml'),mark,{flag:'wx'});await writeFile(file('receipt.log'),'',{flag:'wx'})
  for(const d of ['workspace','sessions','agent','home','tmp','config'])requireThat(samePath(await realpath(file(d)),file(d)),'steering-root')
  requireThat(samePath(await realpath(folder),folder)&&samePath(await realpath(settings),settings),'steering-settings-path')
  for (const [title, text] of [
    ['Cobalt report', '## Native report\n\n```js\n' + 'const fixture = true;\n' + '```\n\n| Name | Count |\n| --- | --- |\n| Pear | 42 |'],
    ['Amber notes', 'Unrelated saved text'],
  ]) {
    const timestamp = new Date().toISOString(), id = randomUUID()
    const rows = [
      { type: 'session', version: 3, id, timestamp, cwd: workspace, title, titleSource: 'user' },
      { type: 'message', id: 'a5460001', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.parse(timestamp) } },
    ]
    const name = `${timestamp.replace(/[:.]/g, '-')}_${id}.jsonl`

    await writeFile(file(`sessions/${name}`),
      rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' })
  }
}


const history=async()=>Promise.all((await readdir(file('sessions'))).sort().map(async n=>{
 const p=file('sessions/'+n),s=await lstat(p,{bigint:true})
 requireThat(s.isFile()&&n.endsWith('.jsonl')&&samePath(await realpath(p),p),'steering-history')
 return [n,String(s.size),String(s.ino),String(s.mtimeNs),String(s.ctimeNs),createHash('sha256').update(await readFile(p)).digest('hex')]
}))
const get=args=>execFileSync(receiver,args,{cwd:root,env:appEnv,windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:3000,maxBuffer:16384,encoding:'utf8'}).trim()
try{
 record('seed');await seed();const empty=await history();requireThat(empty.length===2,'steering-history')
 let last=0
 for(const version of ['19.8.11','19.8.12']){
  await writeFile(file('fixture-version'),version,{flag:last?'w':'wx'})
  const baseline={settings:await readFile(settings),stamp:await readStamp(settings),configStamp:await readStamp(file('agent/config.yml')),receipts:await readFile(file('receipt.log'),'utf8')}
  requireThat(get(['--version'])===version&&samePath(await realpath(get(['config','path'])),await realpath(file('agent'))),'steering-metadata')
  record('surface-'+version);host=await launch(root,appEnv,exe,expected)
  const pid=host.pid;requireThat(pid>0&&pid!==last,'steering-new-process')
  result.engine=host.engine;result.engineVersion=host.version
  const p={host,root,exe,version,settings,baseline,record,get}
  await until('steering-home',()=>host.evaluate("!!document.querySelector('.workspace-continuation-actions button') && !!document.querySelector('.runtime-pill.is-ready')"))
  result.cases.push(await one(p));await host.stop();host=undefined;last=pid
  requireThat(JSON.stringify(await history())===JSON.stringify(empty)&&!(await readdir(file('workspace/.omp/agents'))).length,'steering-history')
  const s=JSON.parse(await readFile(settings,'utf8'))
  requireThat(s.ompExecutable===receiver&&s.language==='en'&&s.sessionRoot===file('sessions')&&s.lastWorkspace===file('workspace')&&
    Object.keys(s.providerEnv??{}).length===0,'steering-settings-integrity')
 }
 const all=(await readFile(file('receipt.log'),'utf8')).trim().split('\n')
 requireThat(!all.includes('unexpected')&&all.filter(x=>x.startsWith('set ')).length===2&&all.filter(x=>x.startsWith('reset ')).length===2,'steering-receipts')
 result.status='passed';record('complete')
}catch(e){
 result.status='failed';result.failure=/^steering-[a-z-]+$/.test(e?.message)?e.message:failureCode(e?.message);record('failed');process.exitCode=1
}finally{try{await host?.stop()}catch{result.status='failed';process.exitCode=1;record('cleanup-failed')}}
