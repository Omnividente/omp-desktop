import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launch, ps, requireThat as must, until, windows } from './host.mjs'
import { exchangeHandoff, targetExpression, validTarget, sameTarget, targetEvidence, ROW_MARKERS, cleanFailure, fitEvidence } from './deletion-dialog-handoff.mjs'

const env=process.env, TREE='a5ed771f86025167e17109f2a323f24d2e185591', BASE='749f991ad72db2b4e3685d15da06c53847dd749c', SOURCE='4d9729a08b0abc77810c650c5262ccc43dfc6885'
const BASE_TREE='8be4dbe82d4e8e56c985b2c2749e95bbe612e461', PREVIOUS_SOURCE='7bf7b20b8737feb1d1d9880ae44e5ff2c5c5acb5', PREVIOUS_TREE='c4fbde0d5cc6c9f18430dc93131c8482be4512f1'
const PREVIOUS_BASE='f807f2c212c5dd182e9ccf68d4ffc62dfc3e1fa4', PREVIOUS_BASE_TREE='f9dbb2fcbce8bef2120b893862a07be657c45753'
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
must(env.GITHUB_ACTIONS==='true' && env.GITHUB_REPOSITORY==='Omnividente/omp-desktop' && env.GITHUB_EVENT_NAME==='push' &&
 env.GITHUB_REF==='refs/heads/dot/proof-deletion-confirm-d2-wd7-win-once' && env.GITHUB_RUN_ATTEMPT==='1' &&
 env.RUNNER_ARCH==='X64' && env.RUNNER_ENVIRONMENT==='github-hosted' && env.SOURCE_SHA===SOURCE &&
 git('rev-parse','HEAD')===env.GITHUB_SHA && git('show','-s','--format=%P','HEAD')===SOURCE &&
 git('-C','product','rev-parse','HEAD')===env.SOURCE_SHA && git('-C','product','rev-parse','HEAD^{tree}')===TREE &&
 git('-C','product','show','-s','--format=%P','HEAD')===PREVIOUS_SOURCE+' '+BASE &&
 git('-C','product','rev-parse',PREVIOUS_SOURCE+'^{tree}')===PREVIOUS_TREE &&
 git('-C','product','show','-s','--format=%P',PREVIOUS_SOURCE)===PREVIOUS_BASE &&
 git('-C','product','rev-parse',BASE+'^{tree}')===BASE_TREE &&
 git('-C','product','show','-s','--format=%P',BASE)===PREVIOUS_BASE &&
 git('-C','product','rev-parse',PREVIOUS_BASE+'^{tree}')===PREVIOUS_BASE_TREE &&
 git('-C','product','merge-base',PREVIOUS_SOURCE,BASE)===PREVIOUS_BASE &&
 git('-C','product','merge-tree','--write-tree',PREVIOUS_SOURCE,BASE)===TREE &&
 !git('-C','product','status','--porcelain','--untracked-files=no') &&
 windows&&env.RUNNER_OS==='Windows', 'admission')
const temp=await realpath(env.RUNNER_TEMP), root=await mkdtemp(join(temp,'native-')), file=n=>join(root,n)
const exe=await realpath(join('product/src-tauri/target/debug',windows?'omp-desktop.exe':'omp-desktop'))
const receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'))
const helper=await realpath('.github/scripts/native-smoke/deletion-dialog-native.py')
const evidence=join(temp,'native-evidence')
const report={schema:3,source:env.SOURCE_SHA,tree:TREE,base:BASE,baseTree:BASE_TREE,
 previousSource:PREVIOUS_SOURCE,previousTree:PREVIOUS_TREE,previousBase:PREVIOUS_BASE,previousBaseTree:PREVIOUS_BASE_TREE,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
 platform:env.RUNNER_OS,status:'not-passed',visualReviewRequired:true,dialogs:[],checks:[],handoffs:[],
 // Historical independently authenticated *synthetic* proof, not a result of this product run.
 acceptedSyntheticPreflight:{run:'52131815049',job:'161200218780',head:'69f0cc39cb0a0198c9040b84bdd66ea23ae5383c',
  artifact:'17985095953',receiptSha256:'bebadd8b2b42405b506da68fd358efbfb8290dce98b6eac9707d1fe9a8dd06c7',
  sourceSha256:'c21d7b115727db00858020208d4889ccb6c02262f22119e197bf9897799d0888'}}
const digest=async p=>{const h=createHash('sha256');for await(const chunk of createReadStream(p))h.update(chunk);return h.digest('hex')}
const hash=s=>createHash('sha256').update(s).digest('hex')
const missing=async p=>{try{await lstat(p)}catch(e){if(e.code==='ENOENT')return;throw e}throw Error('occupied')}
const write=(name,body)=>writeFile(file(name),body,{flag:'wx',mode:0o600})
const q=s=>'document.querySelector('+JSON.stringify(s)+')', n=s=>'document.querySelectorAll('+JSON.stringify(s)+').length'
let stage='seed', host, isolated, original=null, modalUncertain=false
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

async function markerEvidence(){
  const names=await readdir(root)
  return !names.some(name=>name.startsWith('terminal-')||name.startsWith('resumed-terminal-'))
}

function nativeInvocation(){
  // Python is from the hosted toolchain on Windows, system AT-SPI Python on Linux.
  const allowed=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','USERNAME','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR','USER','LOGNAME','LANG']
  const childEnv={...Object.fromEntries(allowed.filter(k=>env[k]).map(k=>[k,env[k]])),
    GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_TEMP:temp,
    HOME:file('home'),TMP:file('tmp'),TEMP:file('tmp'),TMPDIR:file('tmp'),PYTHONUTF8:'1'}
  // Invoke by verified absolute interpreter path; do not pass runner credentials.
  const python=windows?execFileSync('where.exe',['python.exe'],{encoding:'utf8'}).split(/\r?\n/)[0].trim():'/usr/bin/python3'
  must(windows?/^[A-Za-z]:\\.+\\python\.exe$/i.test(python):python==='/usr/bin/python3','python-path')
  childEnv.PATH=windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin'
  return {python,childEnv}
}
async function fitNativeWindow(){
  const viewport=await host.evaluate('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})')
  const {python,childEnv}=nativeInvocation()
  const input=JSON.stringify({pid:host.pid,executable:exe,viewport})+'\n'
  must(Buffer.byteLength(input)<=16384,'window-fit')
  const reply=spawnSync(python,[helper,'--fit-window'],{env:childEnv,input,encoding:'utf8',
    stdio:['pipe','pipe','ignore'],windowsHide:true,timeout:12000,maxBuffer:16384})
  must(!reply.error&&[0,1].includes(reply.status),'window-fit')
  let parsed
  try{parsed=JSON.parse(reply.stdout)}catch{throw Error('native-geometry')}
  const result=fitEvidence(parsed,reply.status)
  must(result,'native-geometry')
  report.windowFit=result
  must(result.ok,'window-fit')
  // Only actual post-fit DOM coordinates may be used. The bootstrap's JS
  // dimensions are diagnostic, not a stale coordinate source.
  const fitted=result.after.webviewClient.slice(2)
  await until('native-geometry',async()=>{
    const v=await host.evaluate('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})')
    const bounded=Number.isSafeInteger(v?.w)&&v.w>=400&&v.w<=3000&&Number.isSafeInteger(v?.h)&&v.h>=300&&v.h<=2500&&v.dpr===1
    const matched=bounded&&v.w===fitted[0]&&v.h===fitted[1]
    report.postFitViewport={observed:bounded?[v.w,v.h]:null,dprOne:v?.dpr===1,matched}
    return matched
  },5000)
  return fitted
}
async function nativeProbe(request,revalidate){
  const {python,childEnv}=nativeInvocation()
  const child=spawn(python,[helper],{env:childEnv,stdio:['pipe','pipe','ignore'],windowsHide:true})
  const state=await exchangeHandoff(child,request,{revalidate,requireGeometry:windows})
  // Store bounded structured booleans only; don't expose raw helper/DOM error.
  const {receipt,...diagnostic}=state
  report.handoffs.push({kind:request.name,...diagnostic})
  modalUncertain=state.goSent && (!state.diagnostics?.flags.cancelClosed)
  if(state.failure)throw Error(state.failure)
  must(state.helperClosed&&state.helperExitCodeZero&&state.ready&&state.goSent&&state.postReadyTargetVerified,'native-receipt-invalid')
  const keys=['backend','geometry','size','cancel','exactText','labelBounds','capture','captureBounds','visualReviewRequired','sha256','messageSha256']
  if(windows)keys.push('cancelMethod','cancelDispatchCount')
  must(receipt&&Object.keys(receipt).length===keys.length&&keys.every(k=>Object.hasOwn(receipt,k))&&
    receipt.exactText===true && receipt.messageSha256===hash(request.message) && /^[a-f0-9]{64}$/.test(receipt.sha256),'native-receipt')
  must(receipt.visualReviewRequired===true && Array.isArray(receipt.captureBounds) && receipt.captureBounds.length===4 &&
    receipt.captureBounds.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=10000) &&
    Array.isArray(receipt.labelBounds)&&receipt.labelBounds.length===4&&receipt.labelBounds.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=10000)&&
    receipt.labelBounds[0]>=receipt.captureBounds[0]&&receipt.labelBounds[1]>=receipt.captureBounds[1]&&
    receipt.labelBounds[2]<=receipt.captureBounds[2]&&receipt.labelBounds[3]<=receipt.captureBounds[3]&&
    receipt.labelBounds[2]>receipt.labelBounds[0]&&receipt.labelBounds[3]>receipt.labelBounds[1]&&
    Array.isArray(receipt.size) && receipt.size.length===2 && receipt.size[0]>=120&&receipt.size[0]<=2500&&receipt.size[1]>=80&&receipt.size[1]<=2000&&
    receipt.size[0]===receipt.captureBounds[2]-receipt.captureBounds[0] && receipt.size[1]===receipt.captureBounds[3]-receipt.captureBounds[1],'native-capture-geometry')
  must(windows?receipt.backend==='Windows UIA / Win32'&&receipt.cancel==='IDCANCEL'&&receipt.cancelMethod==='win32-tdm-click-button'&&receipt.cancelDispatchCount===1&&receipt.capture==='win32-printwindow-owned-dib'&&
    state.diagnostics.flags.dialogClassMatched&&['win32-static/full-text/actual-font-fit','uia-text/full-visible-range'].includes(receipt.geometry):
    receipt.backend==='AT-SPI2 / X11'&&receipt.cancel==='Cancel'&&receipt.capture==='x11-composite-owned-pixmap'&&
    state.diagnostics.flags.dialogModalAccessible&&receipt.geometry==='full-label/per-character-extents','native-cancel')
  return receipt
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
    // Distinct, stable visible relative mtimes (same recorded title/creation date).
    const at=new Date(Date.now()-(i?2:4)*86400000);await utimes(c.file,at,at)
    const artifact=join(archive,c.stem);await mkdir(artifact,{mode:0o700})
    await writeFile(join(artifact,'synthetic-preservation.marker'),'Never deleted.\n',{flag:'wx'})
    const path=c.name==='regular'?'History file: '+c.file:
      'History file (escaped): "'+c.file.replaceAll('\\','\\\\').replaceAll('"','\\"').replace('\u200b','\\u{200b}')+'"'
    c.message=[path,'','Delete session “'+title.slice(0,95)+'…”? Its JSONL file and related artifacts will be permanently removed.','',
      'Recorded project folder: '+folder,'Recorded creation timestamp: '+created].join('\n')
  }
  original=JSON.stringify(await inventory(file('sessions')))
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
  stage='window-fit'
  const fittedViewport=windows?await fitNativeWindow():null
  if(!windows)await host.resize(1200,820)
  const rowCheck='('+n('.session-list .session-item')+'===2 && '+n('.session-delete')+'===2 && [...document.querySelectorAll(".session-list .session-item")].every((r,i)=>r.querySelector(".session-select")?.getAttribute("aria-label")==='+JSON.stringify(title)+' && r.querySelector(".session-copy > small > span")?.textContent==='+JSON.stringify(ROW_MARKERS)+'[i]) && '+n('.terminal-tab')+'===0)'
  await wait('duplicate-histories',rowCheck)
  check('native-home-no-terminal')
  // Catalog identity proven by stable visible fixture mtimes, identical
  // recorded titles, two rows, and exact independent path in the dialog.
  // Never reach a modal through WebDriver element click.
  for(const [index,c] of [...cases].reverse().entries()){
    stage='target-'+c.name
    const expression=targetExpression(index,title)
    const pre=await until('target-readiness',async()=>{
      const snapshot=await host.evaluate(expression)
      // No DOM text/HTML, only boolean readiness selectors and fixed index.
      const fitted=!windows||snapshot?.point?.w===fittedViewport[0]&&snapshot?.point?.h===fittedViewport[1]
      report.targetReadiness={kind:c.name,ready:validTarget(snapshot)&&fitted,booleans:targetEvidence(snapshot),fittedViewportMatched:fitted}
      return validTarget(snapshot)&&fitted?snapshot:false
    },9000)
    stage='handoff-'+c.name
    const receipt=await nativeProbe({pid:host.pid,executable:exe,evidence,message:c.message,name:c.name,point:pre.point},async()=>{
      const after=await host.evaluate(expression)
      return sameTarget(pre,after)
    })
    // Helper has independently confirmed exact Cancel closure. All subsequent
    // renderer observations are outside that modal.
    stage='post-cancel-'+c.name
    must(await digest(join(evidence,'deletion-dialog-'+c.name+'.png'))===receipt.sha256,'screenshot-sha')
    await wait('both-histories-remain',rowCheck)
    await delay(250)
    must(JSON.stringify(await inventory(file('sessions')))===original,'fixture-changed')
    must(await markerEvidence(),'unexpected-pty')
    report.dialogs.push({kind:c.name,...receipt,originalFilesUnchanged:true,noTerminalAfterCancel:true})
  }
  check('cancelled-both')
  must(JSON.stringify(await inventory(file('sessions')))===original,'fixture-changed')
  check('identical-artifacts-and-history')
} catch(error){
  report.failedStage=stage
  report.failure=report.handoffs.at(-1)?.failure??report.windowFit?.failure??cleanFailure(error)
  process.exitCode=1
} finally{
  const aftermath={shutdownConfirmed:false,skippedDriverDisconnect:modalUncertain,inventoryChecked:false,inventoryMatches:false,ptyMarkersChecked:false,ptyMarkersAbsent:false}
  try{
    if(host){await host.stop({skipDisconnect:modalUncertain});aftermath.shutdownConfirmed=true}
    check('cleanup')
  }catch{report.failedStage??='cleanup';process.exitCode=1}
  // Even a failed/uncertain dialog gets a bounded read-only fixture inventory
  // check after owned-process shutdown. No claim of DOM no-PTY after failure.
  try{
    if(original!==null){
      aftermath.inventoryMatches=JSON.stringify(await inventory(file('sessions')))===original
      aftermath.inventoryChecked=true
    }
    aftermath.ptyMarkersAbsent=await markerEvidence();aftermath.ptyMarkersChecked=true
  }catch{report.failedStage??='cleanup-inventory';process.exitCode=1}
  report.aftermath=aftermath
  const expected=['seeded-two-identical-title-histories','native-home-no-terminal','cancelled-both','identical-artifacts-and-history','cleanup']
  if(!report.failedStage&&report.dialogs.length===2&&JSON.stringify(report.checks)===JSON.stringify(expected)&&
    aftermath.shutdownConfirmed&&aftermath.inventoryChecked&&aftermath.inventoryMatches&&aftermath.ptyMarkersChecked&&aftermath.ptyMarkersAbsent)
    report.status='native-evidence-ready'
  else{report.failedStage??='cleanup-inventory';process.exitCode=1}
  let serialized=JSON.stringify(report)+'\n'
  if(Buffer.byteLength(serialized)>32768){
    report.failedStage??='receipt-bound';report.status='not-passed';report.handoffs=[];delete report.targetReadiness;process.exitCode=1
    serialized=JSON.stringify(report)+'\n'
  }
  await writeFile(join(evidence,'deletion-confirmation-result.json'),serialized,{flag:'wx',mode:0o600})
  console.log(report.status+' ('+(report.failedStage??'complete')+')')
}
