// Actual unmodified Desktop reader witness. No CLI, IPC interceptor, file
// picker, terminal, clipboard, settings edit or action besides Read, branch,
// ordinary and Close. Page functions only observe, frame and count real clicks.
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {mkdir,mkdtemp,readFile,realpath,rename,writeFile,rm} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {launch,until,windows} from './host.mjs'
import {actorProof,beforeAbsent} from './actors.mjs'
import {profile,plainDir,plainFile,absent} from './profile.mjs'
import {H,T,F,HOST,admitEnv,admit,fixture,need,sha,png,warning,branchHelp,runtimeHint,modeLabels,ordinary,saved,steps,verifyPassed} from './contract.mjs'
const e=process.env,here=dirname(fileURLToPath(import.meta.url))
need(admitEnv(e,windows),'hosted-only')
const binding=JSON.parse(await readFile(join(here,'binding.json'),'utf8'))
const event=JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8'))
need(admit(e,event,binding,windows),'event-admission')
const temp=await realpath(e.RUNNER_TEMP),product=await realpath(join(process.cwd(),'product'))
const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','ignore']}).trim()
async function sourceCheck(){
 need(git(product,'rev-parse','HEAD')===H&&git(product,'rev-parse','HEAD^{tree}')===T&&git(product,'status','--porcelain','--untracked-files=all')==='','source-binding')
 for(const [path,pin] of Object.entries(binding.productPins)){
  const file=join(product,path)
  await plainFile(file)
  need(git(product,'rev-parse','HEAD:'+path)===pin.blob&&sha(await readFile(file))===pin.sha256,'source-file')
 }
 need(sha(await readFile(join(here,'host.mjs')))===HOST,'host-binding')
}
async function hashFile(path){
 await plainFile(path)
 const h=createHash('sha256');for await(const chunk of createReadStream(path))h.update(chunk)
 return h.digest('hex')
}
await sourceCheck()
const exe=join(product,'src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')
await plainFile(exe)
const browser=windows?await plainFile(e.NATIVE_READER_WV2):null
const names=windows?JSON.parse(e.NATIVE_READER_WV2_NAMES):null
const root=await mkdtemp(join(temp,'legacy-reader-')),out=join(temp,'legacy-reader-evidence'),p=n=>join(root,n)
await plainDir(root);await absent(out);await mkdir(out,{mode:0o700});await plainDir(out)
const receipt=join(out,'result.json')
const result={schema:1,scope:'native-synthetic-legacy-reader',source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,status:'failed',failure:'interrupted',stage:'profile',engine:null,engineVersion:null,productBinary:await hashFile(exe),hostHash:HOST,fixture:null,profile:null,beforeActorsAbsent:false,clicks:[],trustedEvents:null,stages:[],images:[],closed:false,cleanup:null}
async function checkpoint(){
 const stage=receipt+'.'+randomUUID()
 await writeFile(stage,JSON.stringify(result),{flag:'wx',mode:0o600});await rename(stage,receipt)
}
await absent(receipt);await checkpoint()
const missing=p(windows?'runtime-does-not-exist.exe':'runtime-does-not-exist'),journal=join(p('sessions'),'fixture','legacy.jsonl'),canary=join(p('workspace'),'synthetic-canary.txt')
const sourceFile=join(product,'src-tauri/src/saved_branch.rs')
let host,config,actors,attempted=false,stopped=false,cleaned=false
const actions={
 read:'.workspace-continuation-actions > button:first-child[aria-label]',
 branch:'.transcript-mode-row [aria-label="History contents"] > button:nth-child(3)',
 return:'.transcript-mode-row [aria-label="History contents"] > button:nth-child(2)',
 close:'.transcript-header button[title="Close"]'
}
const observer='__ompLegacyReaderWitness'
const page=(fn,...args)=>host.evaluate('('+fn.toString()+')('+args.map(a=>JSON.stringify(a)).join(',')+')')
const waitPage=(code,fn,...args)=>until(code,()=>page(fn,...args))
function pageSurface(win){
 return document.title==='OMP Desktop'&&window===window.top&&
  (win?location.protocol==='http:'&&location.hostname==='tauri.localhost':location.protocol==='tauri:'&&location.hostname==='localhost')&&
  !document.querySelector('.terminal-tab,.xterm')
}
function pageHome(hint){
 const q=s=>document.querySelector(s),count=s=>document.querySelectorAll(s).length
 return count('.workspace-continuation')===1&&count('.session-list .session-select')===1&&q('.workspace-continuation p')?.textContent.trim()==='shared'&&
  q('.workspace-runtime-note')?.textContent.trim()===hint&&q('.runtime-pill.is-error')?.getClientRects().length>0&&
  q('.workspace-continuation .workspace-resume')?.disabled===true&&innerWidth>=1000&&innerHeight>=600&&!q('.terminal-tab,.xterm')
}
function pageObserve(name,selectors){
 if(Object.hasOwn(window,name))return false
 const records=[]
 Object.defineProperty(window,name,{value:records})
 document.addEventListener('click',e=>{
   const target=e.target instanceof Element?Object.entries(selectors).find(([,s])=>e.target.closest(s))?.[0]:null
   if(records.length<16)records.push({trusted:e.isTrusted,target:target??null})
 },{capture:true,passive:true})
 return true
}
function pageEvents(name){return window[name]}
function pageButton(s,label,aria,frame){
 const a=document.querySelectorAll(s),b=a[0]
 if(a.length!==1||!b.getClientRects().length||b.disabled||(label!==null&&b.textContent.trim()!==label)||(aria!==null&&b.getAttribute('aria-label')!==aria))return false
 if(frame){b.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});return true}
 const r=b.getBoundingClientRect()
 return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
}
function pageReader(file,branch,warning,help){
 const panels=document.querySelectorAll('.transcript-panel');if(panels.length!==1)return null
 const panel=panels[0],header=panel.querySelector('.transcript-header small[title]'),title=panel.querySelector('#transcript-title')
 const group=panel.querySelector('.transcript-mode-row [aria-label="History contents"]')
 if(!group||!header||!title)return null
 const buttons=Array.from(group.children),labels=buttons.map(b=>b.textContent.trim()),pressed=buttons.filter(b=>b.getAttribute('aria-pressed')==='true')
 const rows=Array.from(panel.querySelectorAll('article.transcript-entry')).map(a=>({
   index:a.getAttribute('data-virtual-index'),role:a.getAttribute('data-role'),category:a.getAttribute('data-category'),
   text:a.querySelector('.markdown-content')?.textContent.trim(),copy:Array.from(a.querySelectorAll('button.markdown-copy-button[aria-label="Copy text"]')).filter(b=>!b.disabled).length,
   rendered:a.getClientRects().length>0
 }))
 if(rows.some(r=>!/^\d+$/.test(r.index)||!r.rendered||r.category!=='dialogue'))return null
 rows.sort((a,b)=>Number(a.index)-Number(b.index))
 const warned=Array.from(panel.querySelectorAll('.transcript-truncated[role="status"] span')).filter(s=>s.textContent.trim()===warning).length
 const forbidden=panel.querySelectorAll('.transcript-bookmark-button,.transcript-reference-pin,.next-step-trigger,[aria-label="Use text as project draft"]').length
 const reread=Array.from(panel.querySelectorAll('.transcript-reread-button')),bulk=Array.from(panel.querySelectorAll('.transcript-copy-action'))
 const rendered=b=>b.getClientRects().length>0&&getComputedStyle(b).visibility==='visible'
 const controls={reread:reread.length,rereadRenderedDisabled:reread.filter(b=>rendered(b)&&b.disabled===true).length,
   resumeModel:panel.querySelectorAll('.transcript-resume-model').length,bulk:bulk.length,bulkRendered:bulk.filter(rendered).length}
 return {path:header.title===file&&header.textContent.trim()===file,title:title.textContent.trim()==='shared',
   labels,mode:pressed.length===1?pressed[0].textContent.trim():null,rows:rows.map(r=>[r.role,r.text]),indices:rows.map(r=>Number(r.index)),
   warned,warningTotal:panel.querySelectorAll('.transcript-truncated[role="status"]').length,
   footer:panel.querySelector('.transcript-footer > span:first-child')?.textContent.trim(),copyEach:rows.filter(r=>r.copy===1).length,
   forbiddenAbsent:forbidden===0,controls,noTerminal:!document.querySelector('.terminal-tab,.xterm'),
   rawCompactionAbsent:!panel.textContent.includes('110 tokens truncated')&&!panel.textContent.includes('enc_v2'),
   help:panel.querySelector('.transcript-mode-hint')?.textContent.trim()===help}
}
async function owner(){
 await actors.capture(host.pid)
 if(!windows){
   const window=execFileSync('/usr/bin/xdotool',['search','--all','--onlyvisible','--pid',String(host.pid),'--name','^OMP Desktop$'],{encoding:'utf8',timeout:3000}).trim()
   need(/^[1-9]\d*$/.test(window)&&execFileSync('/usr/bin/xdotool',['getwindowpid',window],{encoding:'utf8',timeout:3000}).trim()===String(host.pid)&&execFileSync('/usr/bin/xdotool',['getwindowfocus'],{encoding:'utf8',timeout:3000}).trim()===window,'foreground')
 }
 need(await page(pageSurface,windows),'reader-surface')
}
async function click(step,label,aria){
 await owner()
 const s=actions[step]
 await waitPage('click-frame',pageButton,s,label,aria,true)
 await waitPage('click-hit',pageButton,s,label,aria,false)
 const before=await page(pageEvents,observer)
 need(JSON.stringify(before)===JSON.stringify(result.clicks.map(target=>({trusted:true,target}))),'click-ledger')
 await owner()
 need(await page(pageButton,s,label,aria,false),'click-target-changed')
 await host.click(s)
 await until('trusted-click',async()=>{
   const observed=await page(pageEvents,observer)
   if(!Array.isArray(observed)||observed.length<before.length+1)return false
   need(observed.length===before.length+1&&JSON.stringify(observed.slice(0,before.length))===JSON.stringify(before)&&observed.at(-1).trusted===true&&observed.at(-1).target===step,'click-ledger')
   return true
 })
 result.clicks.push(step);await checkpoint()
}
async function immutable(){
 await config.verify()
 const f=await hashFile(journal),w=await hashFile(canary),settings=await hashFile(config.settings)
 need(f===result.fixture.seed&&w===result.fixture.workspace&&settings===result.profile.baseline,'immutable-reader')
 return {settings,fixture:f,workspace:w}
}
async function reader(stage,mode,expected,branch){
 await owner()
 const actual=await until('reader-'+stage,async()=>{
   const r=await page(pageReader,journal,branch,warning,branchHelp)
   if(!r)return false
   if(r.mode!==mode||JSON.stringify(r.rows)!==JSON.stringify(expected)||r.footer!=='Shown: '+expected.length+' / '+expected.length)return false
   need(r.path===true&&r.title===true&&JSON.stringify(r.labels)===JSON.stringify(modeLabels)&&
      JSON.stringify(r.indices)===JSON.stringify(expected.map((_,i)=>i))&&r.warned===1&&r.warningTotal===1&&
      r.copyEach===expected.length&&r.forbiddenAbsent===true&&r.controls.reread===(branch?0:1)&&r.controls.rereadRenderedDisabled===(branch?0:1)&&
      r.controls.resumeModel===0&&r.controls.bulk===(branch?0:1)&&r.controls.bulkRendered===(branch?0:1)&&r.noTerminal===true&&
      r.rawCompactionAbsent===true&&r.help===branch,'reader-invariants')
   return r
 })
 const stable=await immutable()
 await owner()
 const image=await host.screenshot(),name=stage+'.png',meta=png(image)
 await writeFile(join(out,name),image,{flag:'wx',mode:0o600})
 result.images.push({name,...meta})
 result.stages.push({stage,rows:actual.rows,mode:actual.mode,warning:actual.warned,path:actual.path,title:actual.title,copyEach:actual.copyEach,
   forbiddenAbsent:actual.forbiddenAbsent,controls:actual.controls,noTerminal:actual.noTerminal,rawCompactionAbsent:actual.rawCompactionAbsent,help:actual.help,...stable})
 await checkpoint()
}
async function closeOwned(){
 if(host&&!stopped){
   stopped=true
   await host.stop()
   host=undefined
 }
 need(attempted&&actors,'cleanup-actor')
 const proof=await actors.absent()
 result.cleanup={...proof,binaryUnchanged:await hashFile(exe)===result.productBinary,sourceUnchanged:false,rootRemoved:false}
 const stable=await immutable()
 result.fixture.final=stable.fixture;result.fixture.workspaceFinal=stable.workspace;result.profile.final=stable.settings
 await sourceCheck()
 result.cleanup.sourceUnchanged=true
 need(result.cleanup.binaryUnchanged,'binary-changed')
 await plainDir(root)
 await rm(root,{recursive:true})
 await absent(root)
 result.cleanup.rootRemoved=true
 cleaned=true
}
try{
 actors=actorProof(exe,browser,names)
 result.beforeActorsAbsent=await beforeAbsent(exe,browser)
 need(result.beforeActorsAbsent,'preexisting-binary')
 config=await profile(root,here,missing,browser)
 await mkdir(dirname(journal),{mode:0o700});await plainDir(dirname(journal))
 await absent(journal);await absent(canary);await absent(config.settings)
 const cwd=await realpath(p('workspace')),bound=fixture(await readFile(sourceFile,'utf8'),cwd,windows)
 await writeFile(journal,bound.data,{flag:'wx',mode:0o600})
 await writeFile(canary,'Synthetic isolated workspace canary\n',{flag:'wx',mode:0o600})
 const seed=JSON.stringify({ompExecutable:missing,sessionRoot:p('sessions'),lastWorkspace:cwd,recentWorkspaces:[cwd],
   favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},primaryProviderPins:[],
   proxyProviders:[],providerEnvKeys:[],providerEnv:{},railMode:'expanded',desktopTheme:'dark',desktopUpdatePrereleases:false,
   completedAnswersExpandFill:false,language:'en',appFontSize:16,terminalFontSize:14})
 await writeFile(config.settings,seed,{flag:'wx',mode:0o600})
 await config.verify()
 result.fixture={source:F,seed:bound.hash,final:null,bytes:bound.bytes,workspace:await hashFile(canary),workspaceFinal:null,filePathHash:sha(journal)}
 result.profile={seed:sha(seed),baseline:null,final:null,knownFolders:true,ordinaryPathsAbsent:true,missingRuntime:true}
 result.stage='launch';await checkpoint()
 attempted=true;host=await launch(root,config.appEnv,exe)
 result.engine=host.engine;result.engineVersion=host.version
 need(result.engine===(windows?'WebView2':'WebKitGTK')&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(result.engineVersion),'native-engine')
 await actors.capture(host.pid)
 await host.resize(1400,850)
 await waitPage('home-ready',pageHome,runtimeHint)
 await owner()
 result.profile.baseline=await hashFile(config.settings)
 await immutable()
 need(await page(pageObserve,observer,actions),'click-observer')
 result.stage='ordinary';await checkpoint()
 await click('read','Read','Read history: shared')
 // WorkspaceHome supplies a path, so the hook's first route starts in Dialogue only.
 await reader('ordinary','Dialogue only',ordinary,false)
 result.stage='saved';await checkpoint()
 await click('branch','Saved branch',null)
 await reader('saved','Saved branch',saved,true)
 result.stage='returned';await checkpoint()
 await click('return','Dialogue + service',null)
 await reader('returned','Dialogue + service',ordinary,false)
 result.stage='close';await checkpoint()
 await click('close',null,null)
 await waitPage('reader-closed',()=>!document.querySelector('.transcript-panel,.terminal-tab,.xterm'))
 await owner();await immutable()
 const finalEvents=await page(pageEvents,observer)
 need(JSON.stringify(finalEvents)===JSON.stringify(steps.map(target=>({trusted:true,target}))),'click-ledger-final')
 result.trustedEvents=finalEvents;result.closed=true
 result.stage='cleanup';await checkpoint()
 await closeOwned()
 result.stage='complete';result.status='passed';result.failure=null
 verifyPassed(result,e)
}catch(error){
 result.status='failed';result.failure=typeof error?.message==='string'&&/^[a-z][a-z0-9-]{0,79}$/.test(error.message)?error.message:'operation'
}finally{
 if(!cleaned&&host&&!stopped){try{await closeOwned()}catch{result.cleanupFailure="cleanup-unverified"}}
 await checkpoint()
 if(result.status!=='passed')process.exitCode=1
 console.log(result.status==='passed'?'Native reader witness passed.':'Native reader witness failed; see closed stage receipt.')
}
