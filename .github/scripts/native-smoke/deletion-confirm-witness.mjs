import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launch, ps, requireThat as must, until, windows } from './host.mjs'

const env=process.env, TREE='c4fbde0d5cc6c9f18430dc93131c8482be4512f1', BASE='f807f2c212c5dd182e9ccf68d4ffc62dfc3e1fa4', SOURCE='7bf7b20b8737feb1d1d9880ae44e5ff2c5c5acb5'
const BASE_TREE='f9dbb2fcbce8bef2120b893862a07be657c45753'
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
must(env.GITHUB_ACTIONS==='true' && env.GITHUB_REPOSITORY==='Omnividente/omp-desktop' && env.GITHUB_EVENT_NAME==='push' &&
 env.GITHUB_REF==='refs/heads/dot/proof-deletion-confirm-d2-once' && env.GITHUB_RUN_ATTEMPT==='1' &&
 env.RUNNER_ARCH==='X64' && env.RUNNER_ENVIRONMENT==='github-hosted' && env.SOURCE_SHA===SOURCE &&
 git('rev-parse','HEAD')===env.GITHUB_SHA && git('show','-s','--format=%P','HEAD')===SOURCE &&
 git('-C','product','rev-parse','HEAD')===env.SOURCE_SHA && git('-C','product','rev-parse','HEAD^{tree}')===TREE &&
 git('-C','product','show','-s','--format=%P','HEAD')===BASE &&
 git('-C','product','rev-parse',BASE+'^{tree}')===BASE_TREE &&
 !git('-C','product','status','--porcelain','--untracked-files=no') &&
 (windows?env.RUNNER_OS==='Windows':env.RUNNER_OS==='Linux'&&/^:\d+$/.test(env.DISPLAY)), 'admission')
const temp=await realpath(env.RUNNER_TEMP), root=await mkdtemp(join(temp,'native-')), file=n=>join(root,n)
const exe=await realpath(join('product/src-tauri/target/debug',windows?'omp-desktop.exe':'omp-desktop'))
const receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'))
const helper=await realpath('.github/scripts/native-smoke/deletion-dialog-native.py')
const evidence=join(temp,'native-evidence')
const report={schema:1,source:env.SOURCE_SHA,tree:TREE,base:BASE,baseTree:BASE_TREE,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
 platform:env.RUNNER_OS,status:'not-passed',visualReviewRequired:true,dialogs:[],checks:[]}
const digest=async p=>{const h=createHash('sha256');for await(const chunk of createReadStream(p))h.update(chunk);return h.digest('hex')}
const hash=s=>createHash('sha256').update(s).digest('hex')
const missing=async p=>{try{await lstat(p)}catch(e){if(e.code==='ENOENT')return;throw e}throw Error('occupied')}
const write=(name,body)=>writeFile(file(name),body,{flag:'wx',mode:0o600})
const q=s=>'document.querySelector('+JSON.stringify(s)+')', n=s=>'document.querySelectorAll('+JSON.stringify(s)+').length'
let stage='seed', host, isolated
const wait=(tag,e)=>until(tag,()=>host.evaluate(e),9000)
const check=s=>report.checks.push(s)

async function inventory(dir,depth=0){
  must(depth<=3,'fixture-depth')
  const rows=[]
  for(const name of (await readdir(dir)).sort()){
    const path=join(dir,name), st=await lstat(path,{bigint:true})
    must(!st.isSymbolicLink(),'fixture-link')
    if(st.isDirectory())rows.push([name,'directory',String(st.ino),await inventory(path,depth+1)])
    else{
      must(st.isFile()&&st.size<16384n,'fixture-file')
      rows.push([name,'file',String(st.ino),String(st.size),String(st.mtimeNs),await digest(path)])
    }
  }
  return rows
}

function nativeProbe(request){
  // Python is from the hosted toolchain on Windows, system AT-SPI Python on Linux.
  const allowed=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','USERNAME','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR','USER','LOGNAME','LANG']
  const childEnv={...Object.fromEntries(allowed.filter(k=>env[k]).map(k=>[k,env[k]])),
    GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_TEMP:temp,
    HOME:file('home'),TMP:file('tmp'),TEMP:file('tmp'),TMPDIR:file('tmp'),PYTHONUTF8:'1'}
  // Invoke by verified absolute interpreter path; do not pass runner credentials.
  const python=windows?execFileSync('where.exe',['python.exe'],{encoding:'utf8'}).split(/\r?\n/)[0].trim():'/usr/bin/python3'
  must(windows?/^[A-Za-z]:\\.+\\python\.exe$/i.test(python):python==='/usr/bin/python3','python-path')
  childEnv.PATH=windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin'
  const child=spawn(python,[helper],{env:childEnv,stdio:['pipe','pipe','ignore'],windowsHide:true})
  let raw='', timer
  const stop=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill()}
  const result=new Promise((resolve,reject)=>{
    child.stdout.on('data',b=>{raw+=b.toString();if(raw.length>4096){stop();reject(Error('native-receipt-bound'))}})
    child.on('error',()=>reject(Error('native-probe-start')))
    child.stdin.on('error',()=>reject(Error('native-probe-input')))
    child.on('close',code=>{
      try{
        const r=JSON.parse(raw)
        if(code!==0){const reason=/^[a-z0-9-]{1,79}$/.test(r.failure)?r.failure:'native-api';reject(Error(reason));return}
        must(r.exactText===true && r.messageSha256===hash(request.message) && /^[a-f0-9]{64}$/.test(r.sha256),'native-receipt')
        must(r.visualReviewRequired===true && Array.isArray(r.captureBounds) && r.captureBounds.length===4 && Array.isArray(r.size) && r.size.length===2 && r.size[0]===r.captureBounds[2]-r.captureBounds[0] && r.size[1]===r.captureBounds[3]-r.captureBounds[1],'native-capture-geometry')
        must(windows?r.backend==='Windows UIA / Win32'&&r.cancel==='IDCANCEL'&&r.capture==='win32-printwindow-owned-dib'&&
          ['win32-static/full-text/actual-font-fit','uia-text/full-visible-range'].includes(r.geometry):
          r.backend==='AT-SPI2 / X11'&&r.cancel==='Cancel'&&r.capture==='x11-composite-owned-pixmap'&&r.geometry==='full-label/per-character-extents','native-cancel')
        resolve(r)
      }catch{reject(Error('native-receipt-invalid'))}
    })
    timer=setTimeout(()=>{stop();reject(Error('native-probe-timeout'))},25000)
    child.stdin.end(JSON.stringify(request))
  }).finally(()=>{clearTimeout(timer);stop()})
  return result
}
try{
  report.binarySha256=await digest(exe);report.receiverSha256=await digest(receiver)
  for(const d of ['workspace','sessions','agent','home','tmp','config'])await mkdir(file(d),{mode:0o700})
  const archive=file('sessions/known-history-from-more-than-one-project-and-longer-path-for-ordinary-daily-use')
  await mkdir(archive,{mode:0o700})
  const folder=file('workspace'), title='Twin descriptive history witness: '+('recorded notes from several work periods. '.repeat(30))
  const created='2026-12-01T08:30:00Z'
  const cases=[
    {name:'regular',stem:'copy',file:join(archive,'copy.jsonl')},
    {name:'escaped',stem:'copy\u200b',file:join(archive,'copy\u200b.jsonl')},
  ]
  must(cases.every(c=>c.file.length>=95&&c.file.length<=240)&&folder.length<=150,'typical-path')
  // Independently construct the expected English fixture string; do not import
  // or call the product's formatter in the witness.
  for(const [i,c] of cases.entries()){
    const id=randomUUID(), rows=[
      {type:'session',version:3,id,timestamp:created,cwd:folder,title,titleSource:'user'},
      {type:'message',id:'ok000001',parentId:null,timestamp:created,message:{role:'user',content:[{type:'text',text:'Synthetic saved dialogue only.'}],timestamp:Date.parse(created)}},
    ]
    await writeFile(c.file,rows.map(r=>JSON.stringify(r)).join('\n')+'\n',{flag:'wx'})
    const at=new Date(Date.now()-(2-i)*60000);await utimes(c.file,at,at)
    const artifact=join(archive,c.stem);await mkdir(artifact,{mode:0o700})
    await writeFile(join(artifact,'synthetic-preservation.marker'),'Never deleted.\n',{flag:'wx'})
    const path=c.name==='regular'?'History file: '+c.file:
      'History file (escaped): "'+c.file.replaceAll('\\','\\\\').replaceAll('"','\\"').replace('\u200b','\\u{200b}')+'"'
    c.message=[path,'','Delete session “'+title.slice(0,95)+'…”? Its JSONL file and related artifacts will be permanently removed.','',
      'Recorded project folder: '+folder,'Recorded creation timestamp: '+created].join('\n')
  }
  const original=JSON.stringify(await inventory(file('sessions')))
  report.fixtureInventorySha256=hash(original);check('seeded-two-identical-title-histories')
  const allow=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','USER','LOGNAME']
  isolated=Object.fromEntries(allow.filter(k=>env[k]).map(k=>[k,env[k]]))
  const deny='http://127.0.0.1:1'
  Object.assign(isolated,{PATH:windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin',
   HOME:file('home'),TEMP:file('tmp'),TMP:file('tmp'),TMPDIR:file('tmp'),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:file('agent'),
   CODEX_HOME:file('codex'),HTTP_PROXY:deny,HTTPS_PROXY:deny,ALL_PROXY:deny,NO_PROXY:'127.0.0.1,localhost',OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1'})
  let config=file('config')
  if(windows){
   const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress"))
   must(f.Home===env.USERPROFILE&&f.Local===env.LOCALAPPDATA&&f.Roaming===env.APPDATA,'known-folders')
   for(const p of [join(f.Local,'com.ompdesk.desktop'),join(f.Home,'.omp'),join(f.Home,'.codex')])await missing(p)
   config=f.Roaming
  }else Object.assign(isolated,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:file('data'),XDG_CACHE_HOME:file('cache'),XDG_RUNTIME_DIR:file('tmp'),
    GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',NO_AT_BRIDGE:'0',GTK_MODULES:'atk-bridge',LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'})
  const cfg=join(config,'com.ompdesk.desktop')
  await mkdir(cfg,{mode:0o700})
  await writeFile(join(cfg,'settings.json'),JSON.stringify({ompExecutable:receiver,sessionRoot:file('sessions'),lastWorkspace:folder,
    recentWorkspaces:[folder],language:'en',desktopTheme:'dark',railMode:'expanded',providerEnv:{}}),{flag:'wx'})
  stage='native-launch';host=await launch(root,isolated,exe);report.engine=host.engine;report.version=host.version
  const origin=windows?'http://tauri.localhost/':'tauri://localhost/'
  await wait('target','location.href.startsWith('+JSON.stringify(origin)+')&&document.title==="OMP Desktop"&&'+q('.runtime-pill.is-ready')+'&&'+n('.terminal-tab')+'===0')
  await host.resize(1200,820)
  const rowCheck='('+n('.session-list .session-item')+'===2 && '+n('.session-delete')+'===2 && [...document.querySelectorAll(".session-select")].every(e=>e.getAttribute("aria-label")==='+JSON.stringify(title)+') && '+n('.terminal-tab')+'===0)'
  await wait('duplicate-histories',rowCheck)
  check('native-home-no-terminal')
  // The actual catalog sorts by mtime: explicitly give the escaped second
  // fixture the later timestamp, and exercise both real rows without a retry.
  for(const [index,c] of [...cases].reverse().entries()){
    stage='dialog-'+c.name
    const selector='.session-list > div:nth-child('+(index+2)+') .session-delete'
    await wait('delete-button',n(selector)+'===1 && '+q(selector)+'?.getClientRects().length && !'+q(selector)+'.disabled')
    const native=nativeProbe({pid:host.pid,executable:exe,evidence,message:c.message,name:c.name})
    const [receipt]=await Promise.all([native,host.click(selector)])
    must(await digest(join(evidence,'deletion-dialog-'+c.name+'.png'))===receipt.sha256,'screenshot-sha')
    await wait('both-histories-remain',rowCheck)
    await delay(250)
    must(JSON.stringify(await inventory(file('sessions')))===original,'fixture-changed')
    must(!(await readdir(root)).some(name=>name.startsWith('terminal-')),'unexpected-pty')
    report.dialogs.push({kind:c.name,...receipt,originalFilesUnchanged:true})
  }
  check('cancelled-both')
  must(JSON.stringify(await inventory(file('sessions')))===original,'fixture-changed')
  check('identical-artifacts-and-history')
} catch(error){
  report.failedStage=stage
  report.failure=/^[a-z0-9-]{1,79}$/.test(error.message)?error.message:'native-operation'
  process.exitCode=1
} finally{
  try{if(host)await host.stop();check('cleanup')}catch{report.failedStage??='cleanup';process.exitCode=1}
  if(!report.failedStage&&report.dialogs.length===2&&report.checks.length===5)report.status='native-evidence-ready';else process.exitCode=1
  await writeFile(join(evidence,'deletion-confirmation-result.json'),JSON.stringify(report)+'\n',{flag:'wx',mode:0o600})
  console.log(report.status+' ('+(report.failedStage??'complete')+')')
}
