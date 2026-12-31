// Real stock WebView Desktop, synthetic 47-history fixture, no CLI or bridge interception.
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {mkdir,mkdtemp,readFile,realpath,rename,writeFile,rm,utimes,lstat,readdir} from 'node:fs/promises'
import {dirname,join,basename,relative,isAbsolute,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {launch,until,windows,cleanupFailed,ps} from './host.mjs'
import {actorProof,beforeAbsent} from './actors.mjs'
import {profile,plainDir,plainFile,absent} from './profile.mjs'
import {safeNativeFailure} from '../transport-diagnostics.mjs'
import {BASE,BR,DATE,QUERY,SCOPE,PROJECTS,INDICES,HIT_ORDER,IMAGES,ACTIONS,RETAINED_BATCHES,FAILURES,admitEnv,admitEvent,spec,need,eq,sha,png,cleanPng,verifyPassed} from './contract.mjs'
const e=process.env,here=dirname(fileURLToPath(import.meta.url))
need(admitEnv(e,windows),'hosted-only')
need(admitEvent(e,JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8')),windows),'event-admission')
const temp=await realpath(e.RUNNER_TEMP),product=await realpath(join(process.cwd(),'product'))
const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','ignore']}).trim()
const sourceCheck=()=>{
 need(git(product,'rev-parse','HEAD')===e.SOURCE_SHA&&git(product,'rev-parse','HEAD^{tree}')===e.SOURCE_TREE&&
  git(product,'show','-s','--format=%P','HEAD')===BASE&&git(product,'status','--porcelain','--untracked-files=all')==='','source-binding')
}
const out=join(temp,'project-search-evidence')
await absent(out);await mkdir(out,{mode:0o700});await plainDir(out)
const receipt=join(out,'result.json')
const result={schema:1,scope:'native-project-message-search',status:'failed',failure:'interrupted',detail:null,stage:'preflight',phase:'admission',
 source:e.SOURCE_SHA,tree:e.SOURCE_TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,engine:null,engineVersion:null,
 productBinary:null,beforeActorsAbsent:false,fixture:null,profile:null,actions:[],batches:[],reads:[],backs:[],closeFocus:false,fresh:false,quick:false,
 ledger:null,images:[],cleanup:null}
async function checkpoint(){
 const n=receipt+'.'+randomUUID()
 await writeFile(n,JSON.stringify(result),{flag:'wx',mode:0o600});await rename(n,receipt)
}
const mark=async(stage,phase='probe')=>{result.stage=stage;result.phase=phase;await checkpoint()}
const phase=async v=>{result.phase=v;await checkpoint()}
await checkpoint()
const exe=join(product,'src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')
let root,browser,runtime,names,config,actors,host,attempted=false,stopped=false,cleaned=false
let missing,dirs,fixtures,canaries
const q=selector=>'document.querySelector('+JSON.stringify(selector)+')'
const observer='__ompProjectSearchWitness'
const selectors={trigger:'.project-dialogue-trigger',query:'.project-dialogue input[type=search]',date:'.project-dialogue input[type=date]',
  scope:'.project-dialogue select',submit:'.project-dialogue button[type=submit]',more:'.project-dialogue-results > button.button.secondary',
  results:'.project-dialogue-hit',back:'.transcript-back-to-search',readerClose:'.transcript-header button[title="Close"]',nav:'.desktop-navigation input',
  searchClose:'.project-dialogue header button[aria-label="Close"]'}
const page=(fn,...args)=>host.evaluate('('+fn.toString()+')('+args.map(a=>JSON.stringify(a)).join(',')+')')
const waitPage=(code,fn,...args)=>until(code,()=>page(fn,...args))
const pathKey=p=>windows?p.replaceAll('\\','/').replace(/^\/\/\?\//,'').toLowerCase():p
const within=(a,b)=>{const r=relative(a,b);return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)}
const hashFile=async path=>{const h=createHash('sha256');for await(const chunk of createReadStream(path))h.update(chunk);return h.digest('hex')}
async function fixtureFile(path){
 const m=await lstat(path)
 need(m.isFile()&&!m.isSymbolicLink()&&pathKey(await realpath(path))===pathKey(path)&&within(root,path),'fixture-inventory')
 return m
}
async function checkTreeLinks(){
 if(windows)need(ps('$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("'+Buffer.from(root).toString('base64')+'"));if(@(Get-ChildItem -LiteralPath $p -Force -Recurse -Attributes ReparsePoint).Count){ "link" }else{"plain"}')==='plain','fixture-inventory')
}
async function inventory(){
 const sessionDir=join(root,'sessions')
 need(eq((await readdir(sessionDir)).sort(),fixtures.map(f=>f.name).sort()),'fixture-inventory')
 const rows=[]
 for(const f of fixtures){
   const path=join(sessionDir,f.name),m=await fixtureFile(path),hash=await hashFile(path)
   need(hash===sha(f.data)&&m.size===f.data.length&&m.mtimeMs===f.mtime,'immutable')
   rows.push({i:f.i,project:f.project,id:f.id,bytes:m.size,hash,pathHash:sha(path),mtime:m.mtimeMs})
 }
 return rows
}
async function canaryDigest(){
 const values=[]
 for(let j=0;j<canaries.length;j++){
   const p=canaries[j],m=await fixtureFile(p);need(m.size===Buffer.byteLength('Synthetic project '+j+'\n'),'immutable')
   const h=await hashFile(p);need(h===sha('Synthetic project '+j+'\n'),'immutable');values.push(h)
 }
 return sha(JSON.stringify(values))
}
function surface(win){
 const exact=win?['http://tauri.localhost/','http://tauri.localhost/index.html']:['tauri://localhost','tauri://localhost/','tauri://localhost/index.html']
 return window===window.top&&document.title==='OMP Desktop'&&document.contentType==='text/html'&&exact.includes(location.href)&&
   !document.querySelector('.terminal-tab,.terminal-pane,.xterm')
}
function home(a){
 const q=s=>document.querySelector(s)
 return document.querySelectorAll('.project-dialogue-trigger').length===1&&q('.topbar-context')?.textContent.includes(a)&&
  q('.runtime-pill.is-error')?.getClientRects().length>0&&q('.workspace-runtime-note')?.textContent.trim()==='Cannot start a session. Check the OMP executable path in Settings.'&&
  !document.querySelector('.terminal-tab,.terminal-pane,.xterm')&&innerWidth>=1000&&innerHeight>=600
}
function observe(name,s){
 if(Object.hasOwn(window,name))return false
 const records=[],state={records,overflow:false}
 Object.defineProperty(window,name,{value:state})
 function record(kind,event){
   if(records.length>=512){state.overflow=true;return}
   const target=event.target instanceof Element?Object.entries(s).find(([,sel])=>event.target.closest(sel))?.[0]:null
   let key=null
   if(kind==='key'){
     key=event.ctrlKey&&event.shiftKey&&event.code==='KeyP'?'CtrlShiftP':
       event.shiftKey&&event.key==='Tab'?'ShiftTab':event.key
     if(!['CtrlShiftP','ShiftTab','Tab','Enter','Escape','End','ArrowDown','ArrowUp'].includes(key))return
   }
   if((kind==='input'||kind==='change')&&!['query','date','scope','nav'].includes(target))return
   records.push({kind,target:target??null,key,trusted:event.isTrusted===true})
 }
 for(const kind of ['click','keydown','input','change'])document.addEventListener(kind,event=>record(kind==='keydown'?'key':kind,event),{capture:true,passive:true})
 return true
}
function events(name){return window[name]}
function focused(sel){return document.querySelectorAll(sel).length===1&&document.activeElement===document.querySelector(sel)&&document.hasFocus()}
function button(sel,label,frame){
 const a=document.querySelectorAll(sel),b=a[0]
 if(a.length!==1||b.disabled||!b.getClientRects().length||(label!==null&&b.textContent.trim()!==label))return false
 if(frame){b.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});return true}
 const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2
 return r.width>0&&r.height>0&&b.contains(document.elementFromPoint(x,y))
}
function dialogSnapshot(s){
 const q=x=>document.querySelector(x),d=q('.project-dialogue'),scope=q(s.scope)
 if(!d||!scope||document.querySelectorAll('[aria-modal="true"]').length!==1||document.querySelector('.transcript-panel,.desktop-navigation'))return null
 const hs=Array.from(d.querySelectorAll(s.results)).map(b=>{
   const title=b.querySelector('strong')?.textContent.trim(),small=Array.from(b.querySelectorAll('small'))
   const m=small.at(-1)?.textContent.match(/checksum result (20|11|4)$/)
   return {i:m?Number(m[1]):-1,title,project:small[0]?.textContent.trim(),projectPath:small[0]?.title??null,focus:document.activeElement===b}
 })
 const text=q('.project-dialogue-results')?.textContent??''
 return {query:q(s.query)?.value,date:q(s.date)?.value,scope:scope.value,scopeOptions:Array.from(scope.options).map(x=>({value:x.value,text:x.textContent})),
  text,hits:hs,more:q(s.more)?.textContent.trim()??null,busy:q(s.submit)?.disabled===true,context:q('.topbar-context')?.textContent??'',
  modal:document.querySelectorAll('[aria-modal="true"]').length,queryFocus:document.activeElement===q(s.query)}
}
function readerView(s,f,project,query,win){
 const panel=document.querySelector('.transcript-panel'),q=x=>panel?.querySelector(x)
 if(!panel||document.querySelectorAll('.transcript-panel').length!==1||document.querySelector('.project-dialogue,.desktop-navigation')||
   document.querySelectorAll('[aria-modal="true"]').length!==1)return null
 const header=q('.transcript-header small[title]'),title=q('#transcript-title'),values=Array.from(panel.querySelectorAll('article.transcript-entry')).map(a=>a.querySelector('.markdown-content')?.textContent.trim())
 const p=x=>win?x.replaceAll('\\','/').replace(/^\/\/\?\//,'').toLowerCase():x
 const match=header?.title&&header?.textContent.trim()
 return {path:Boolean(match&&p(header.title)===p(f.path)&&p(header.textContent.trim())===p(f.path)),
  title:title?.textContent.trim()===f.title,marker:values.length===1&&values[0]===f.text,query:q('.transcript-search-field input')?.value===query,
  back:document.querySelectorAll(s.back).length===1&&q(s.back)?.textContent.trim()==='Back to search results'&&q(s.back)?.getClientRects().length>0,
  noTerminal:!document.querySelector('.terminal-tab,.terminal-pane,.xterm'),readOnly:!q('.transcript-reread-button,.next-step-trigger,.transcript-bookmark-button,.transcript-reference-pin'),
  context:document.querySelector('.topbar-context')?.textContent.includes(project)}
}
function rectProbe(sel){
 const a=document.querySelectorAll(sel),b=a[0]
 if(a.length!==1||!b.getClientRects().length)return null
 const r=b.getBoundingClientRect()
 return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,x:r.x,y:r.y,w:r.width,h:r.height}
}
async function owner(full=false){
 await host.guard()
 need(await page(surface,windows),'surface')
 if(full)await actors.capture(host.pid)
}
let retained=[],ranges=[]
async function ledger(){
 const actual=await page(events,observer)
 need(actual&&!actual.overflow&&Array.isArray(actual.records)&&actual.records.length<=512&&actual.records.every(x=>x.trusted===true)&&
  eq(actual.records.slice(0,retained.length),retained),'trusted-ledger')
 return actual.records
}
async function action(label,fn,seen){
 need(ACTIONS[result.actions.length]===label,'action-target')
 await phase('ownership');await owner()
 await phase('input');const before=await ledger();await fn()
 await phase('observe')
 const after=await until('trusted-event',async()=>{const v=await ledger();need(eq(v.slice(0,before.length),before),'trusted-ledger');return seen(v.slice(before.length))?v:false})
 ranges.push({label,from:before.length,to:after.length});retained=after;result.actions.push(label);await checkpoint();await phase('probe')
}
const saw=(kind,target,key=null)=>v=>v.some(x=>x.kind===kind&&x.target===target&&x.key===key&&x.trusted)
const sawField=target=>v=>v.some(x=>['input','change'].includes(x.kind)&&x.target===target&&x.trusted)
async function clickAction(label,target,sel,text=null){
 await phase('target');await waitPage('action-target',button,sel,text,true);await waitPage('action-target',button,sel,text,false)
 await action(label,async()=>{need(await page(button,sel,text,false),'action-target');await host.click(sel)},saw('click',target))
}
let tabs=0
async function tabTo(sel){
 await phase('focus')
 for(let n=0;n<32;n++){
   if(await page(focused,sel))return
   await owner();const before=await ledger();await host.key('Tab')
   const after=await until('trusted-event',async()=>{const v=await ledger();need(eq(v.slice(0,before.length),before),'trusted-ledger');return v.slice(before.length).some(x=>x.kind==='key'&&x.key==='Tab')?v:false})
   retained=after;need(++tabs<=120,'action-focus')
 }
 throw Error('action-focus')
}
async function keyAction(label,key,target,sel){
 need(await page(focused,sel),'action-focus')
 await action(label,async()=>{need(await page(focused,sel),'action-focus');await host.key(key)},saw('key',target,key))
}
async function snapshot(index,expectedFocus=null){
 const b=RETAINED_BATCHES[index]
 const snap=await until('batch-state',async()=>{
   const r=await page(dialogSnapshot,selectors);if(!r)return false
   if(r.query!==QUERY||r.date!==DATE||r.scope!==SCOPE||r.busy||!r.text.includes('Sessions submitted so far: '+b.attempted+'. Results below are for the latest batch.')||
     !r.text.includes('Searched: '+b.scanned+'. Partial: 0. Skipped: 0.')||!eq(r.hits.map(x=>x.i),b.hits)||
     r.more!==(b.more?'Search more ('+b.more+')':null))return false
   need(r.context.includes(PROJECTS[0])&&r.modal===1&&r.scopeOptions.length===3&&
    r.scopeOptions.filter(x=>x.value!==SCOPE).every(x=>x.text.includes(PROJECTS[0])||x.text.includes(PROJECTS[1]))&&
    !r.text.includes('checksum excluded date')&&!r.text.includes('checksum hidden project')&&
    r.hits.every(h=>{const f=fixtures.find(x=>x.i===h.i);return h.title===f.title&&h.project===PROJECTS[f.project]&&typeof h.projectPath==='string'&&pathKey(h.projectPath)===pathKey(dirs[f.project])})&&
    (expectedFocus===null||r.hits.filter(h=>h.focus).length===1&&r.hits.find(h=>h.focus)?.i===expectedFocus),'batch-state')
   return r
 })
 const stable={query:snap.query,date:snap.date,scope:snap.scope,text:snap.text,hits:snap.hits.map(({focus,...x})=>x),more:snap.more,context:snap.context}
 return {stable,b}
}
async function reader(i,pngName){
 const f=fixtures.find(r=>r.i===i),path=join(root,'sessions',f.name)
 await until('reader-state',async()=>{const r=await page(readerView,selectors,{path,title:f.title,text:f.text},PROJECTS[0],'checksum',windows);return r&&Object.values(r).every(Boolean)})
 result.reads.push({i,pathHash:sha(path),scopeProject:f.project,readOnly:true,query:'checksum',marker:f.text,noTerminal:true});await checkpoint()
 if(pngName)await capture(pngName,'.transcript-panel')
}
async function capture(name,sel){
 await phase('capture');await owner(true)
 need(await page(name=>{const state=window[name];if(!state)return false;state.paint=false;requestAnimationFrame(()=>requestAnimationFrame(()=>{state.paint=true}));return true},observer),'geometry')
 await waitPage('geometry',name=>window[name]?.paint===true,observer)
 const before=await waitPage('geometry',rectProbe,sel)
 const b=cleanPng(await host.screenshot()),after=await page(rectProbe,sel),m=png(b)
 need(eq(before,after)&&before.dpr===1&&before.width===m.width&&before.height===m.height,'geometry')
 need(IMAGES[result.images.length]===name,'receipt-image')
 await writeFile(join(out,name),b,{flag:'wx',mode:0o600});result.images.push({name,...m});await checkpoint();await phase('probe')
}
function focusHit(i){return page((s,i)=>Array.from(document.querySelectorAll(s)).some(b=>document.activeElement===b&&b.textContent.includes('checksum result '+i)),selectors.results,i)}
async function hitKey(label,key,i){
 need(await focusHit(i),'action-focus')
 await action(label,()=>host.key(key),saw('key','results',key))
}
async function fromQuery(label,key){
 await tabTo(selectors.query);await keyAction(label,key,'query',selectors.query)
}
async function fresh(expectFocus=true){
 return waitPage('fresh-state',(s,expectFocus)=>{
   const q=x=>document.querySelector(x),scope=q(s.scope)
   return q(s.query)?.value===''&&q(s.date)?.value===''&&scope&&scope.value!=='__all-visible-projects__'&&scope.options[scope.selectedIndex]?.textContent.includes('Fixture Alpha')&&scope.options.length===3&&
    q('.project-dialogue-results')?.textContent.trim()===''&&!q(s.results)&&!q(s.more)&&
    document.querySelectorAll('[aria-modal="true"]').length===1&&!q('.transcript-panel,.desktop-navigation,.terminal-tab,.xterm')&&
    (!expectFocus||document.activeElement===q(s.query))
 },selectors,expectFocus)
}
async function immutable(){
 await config.verify()
 const rows=await inventory(),f=sha(JSON.stringify(rows)),c=await canaryDigest(),p=await hashFile(config.settings)
 need(f===result.fixture.seed&&c===result.fixture.canaries&&p===result.profile.baseline,'immutable')
 return {f,c,p}
}
async function closeOwned(){
 if(host&&!stopped){stopped=true;await host.stop();host=undefined}
 need(attempted&&actors,'cleanup-unverified')
 const proof=await actors.absent()
 const after=await immutable();sourceCheck()
 need(await hashFile(exe)===result.productBinary,'binary-changed')
 result.fixture.final=after.f;result.fixture.canariesFinal=after.c;result.profile.final=after.p
 result.cleanup={...proof,binaryUnchanged:true,sourceUnchanged:true,rootRemoved:false,runtimeRemoved:false,ordinaryPathsAbsent:true}
 await plainDir(root);await rm(root,{recursive:true});await absent(root);result.cleanup.rootRemoved=true
 if(windows){await plainDir(runtime);await rm(runtime,{recursive:true});await absent(runtime)}
 result.cleanup.runtimeRemoved=true;cleaned=true
}
try{
 sourceCheck();await plainFile(exe);result.productBinary=await hashFile(exe)
 if(windows){
   browser=await plainFile(e.NATIVE_SEARCH_WV2);runtime=dirname(browser)
   need(pathKey(dirname(runtime))===pathKey(temp)&&/^omp-project-search-wv2-[0-9a-f]{32}$/.test(basename(runtime))&&basename(browser).toLowerCase()==='msedgewebview2.exe','fixture-scope')
   names=JSON.parse(e.NATIVE_SEARCH_WV2_NAMES);need(Array.isArray(names)&&names.length>=1&&names.length<=128&&names.includes('msedgewebview2.exe'),'fixture-scope')
 }else{
   const interfaces=(await readFile('/proc/net/dev','utf8')).split('\n').filter(l=>l.includes(':')).map(l=>l.split(':',1)[0].trim())
   const auth=await lstat(e.XAUTHORITY)
   need(eq(interfaces,['lo'])&&/^:[1-9]\d{0,4}$/.test(e.DISPLAY??'')&&auth.isFile()&&!auth.isSymbolicLink()&&auth.uid===process.getuid()&&(auth.mode&0o077)===0,'private-network')
 }
 await phase('absence');actors=actorProof(exe,browser,names);result.beforeActorsAbsent=await beforeAbsent(exe,browser);need(result.beforeActorsAbsent,'preexisting-binary')
 await mark('profile','create');root=await mkdtemp(join(temp,'project-search-'));await plainDir(root)
 missing=join(root,windows?'runtime-does-not-exist.exe':'runtime-does-not-exist')
 config=await profile(root,here,missing,browser)
 for(const d of config.appEnv.PATH.split(windows?';':':'))for(const n of windows?['codex.exe','codex.cmd','codex.bat','codex']:['codex'])await absent(join(d,n))
 await mark('seed','create')
 dirs=PROJECTS.map(n=>join(root,'workspace',n))
 for(const d of dirs){await mkdir(d,{mode:0o700});await plainDir(d)}
 canaries=dirs.map(d=>join(d,'canary.txt'))
 for(let i=0;i<canaries.length;i++)await writeFile(canaries[i],'Synthetic project '+i+'\n',{flag:'wx',mode:0o600})
 fixtures=INDICES.map(i=>spec(i,dirs))
 for(const f of fixtures){const path=join(root,'sessions',f.name);await writeFile(path,f.data,{flag:'wx',mode:0o600});await utimes(path,new Date(f.mtime),new Date(f.mtime))}
 const seed=JSON.stringify({ompExecutable:missing,sessionRoot:join(root,'sessions'),lastWorkspace:dirs[0],recentWorkspaces:dirs.slice(0,2),
  favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[dirs[2]],sessionTitlePins:{},primaryProviderPins:[],
  proxyProviders:[],providerEnvKeys:[],providerEnv:{},railMode:'expanded',desktopTheme:'dark',desktopUpdatePrereleases:false,
  completedAnswersExpandFill:false,language:'en',appFontSize:16,terminalFontSize:14})
 await writeFile(config.settings,seed,{flag:'wx',mode:0o600});await config.verify();await checkTreeLinks()
 const rows=await inventory()
 result.fixture={rows,seed:sha(JSON.stringify(rows)),final:null,canaries:await canaryDigest(),canariesFinal:null}
 result.profile={seed:sha(seed),baseline:null,final:null,knownFolders:true,ordinaryPathsAbsent:true,missingRuntime:true}
 await mark('launch','attach');attempted=true;host=await launch(root,config.appEnv,exe,browser)
 result.engine=host.engine;result.engineVersion=host.version
 need(result.engine===(windows?'WebView2':'WebKitGTK')&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(result.engineVersion),'native-engine')
 await mark('home','owners');await actors.capture(host.pid);await host.resize(1400,850);await waitPage('home-ready',home,PROJECTS[0]);await owner()
 result.profile.baseline=await hashFile(config.settings);await immutable()
 await mark('observer');need(await page(observe,observer,selectors),'observer')
 await mark('open');await clickAction('open-click','trigger',selectors.trigger);await fresh()
 await mark('scope');await tabTo(selectors.scope);await keyAction('scope-end','End','scope',selectors.scope)
 await waitPage('scope-value',s=>document.querySelector(s)?.value==='__all-visible-projects__',selectors.scope)
 await mark('date');await tabTo(selectors.date);await action('date-input',()=>host.date(),sawField('date'))
 await waitPage('date-input',(s,d)=>document.querySelector(s)?.value===d,selectors.date,DATE)
 await mark('query');await tabTo(selectors.query);await action('query-input',()=>host.text(QUERY),sawField('query'))
 await waitPage('query-value',(s,v)=>document.querySelector(s)?.value===v&&!document.querySelector('.project-dialogue-results button'),selectors.query,QUERY)
 await mark('batch20');await keyAction('search-enter','Enter','query',selectors.query);const first=await snapshot(0);result.batches.push(first.b);await checkpoint()
 await mark('batch40');await clickAction('more20-click','more',selectors.more,'Search more (20)');const batch40=await snapshot(1);result.batches.push(batch40.b);await checkpoint();await capture('batch40.png','.project-dialogue')
 await mark('reader20');await fromQuery('results-down','ArrowDown');need(await focusHit(20),'action-focus')
 await hitKey('results-down-second','ArrowDown',20);need(await focusHit(11),'action-focus')
 await hitKey('results-up','ArrowUp',11);need(await focusHit(20),'action-focus')
 await hitKey('read20-enter','Enter',20);await reader(20,'reader20.png')
 await mark('back20');await clickAction('back20-click','back',selectors.back,'Back to search results')
 const back20=await snapshot(1,20);need(eq(back20.stable,batch40.stable),'back-state');result.backs.push({i:20,snapshot:true,focus:true,oneModal:true});await checkpoint();await capture('back20.png','.project-dialogue')
 await mark('reader11');await hitKey('to11-down','ArrowDown',20);need(await focusHit(11),'action-focus')
 await hitKey('read11-enter','Enter',11);await reader(11,'reader11.png')
 await mark('back11');await tabTo(selectors.back);await keyAction('back11-enter','Enter','back',selectors.back)
 const back11=await snapshot(1,11);need(eq(back11.stable,batch40.stable),'back-state');result.backs.push({i:11,snapshot:true,focus:true,oneModal:true});await checkpoint()
 await mark('batch45');await clickAction('more5-click','more',selectors.more,'Search more (5)');const batch45=await snapshot(2);result.batches.push(batch45.b);await checkpoint();await capture('batch45.png','.project-dialogue')
 await mark('reader4');await fromQuery('read4-down','ArrowDown');need(await focusHit(4),'action-focus');await hitKey('read4-enter','Enter',4);await reader(4,null)
 await mark('close');await tabTo(selectors.readerClose);await keyAction('close-escape','Escape','readerClose',selectors.readerClose)
 await waitPage('close-focus',s=>!document.querySelector('.transcript-panel,.project-dialogue,[aria-modal="true"]')&&document.activeElement===document.querySelector(s),selectors.trigger);result.closeFocus=true
 await mark('fresh');await clickAction('fresh-click','trigger',selectors.trigger);await fresh();result.fresh=true;await checkpoint();await capture('fresh.png','.project-dialogue')
 await mark('fresh-close');await keyAction('fresh-escape','Escape','query',selectors.query)
 await waitPage('close-focus',s=>!document.querySelector('.project-dialogue,[aria-modal="true"]')&&document.activeElement===document.querySelector(s),selectors.trigger)
 await mark('quick-nav');await keyAction('quick-open','CtrlShiftP','trigger',selectors.trigger)
 await waitPage('quick-state',focused,selectors.nav)
 await mark('quick-query');await action('quick-query',()=>host.text('conversation'),sawField('nav'))
 await waitPage('quick-state',()=>{const a=document.querySelectorAll('.desktop-navigation [role=option]');return a.length===1&&a[0].id.endsWith('-dialogue')&&a[0].getAttribute('aria-selected')==='true'})
 await mark('quick-select');await keyAction('quick-enter','Enter','nav',selectors.nav);await fresh()
 await mark('quick-escape');await keyAction('quick-escape','Escape','query',selectors.query)
 await waitPage('close-focus',s=>!document.querySelector('.project-dialogue,.desktop-navigation,[aria-modal="true"],.terminal-tab,.xterm')&&document.activeElement===document.querySelector(s),selectors.trigger)
 result.quick=true;await owner(true)
 const final=await ledger();need(eq(final,retained),'trusted-ledger')
 result.ledger={trusted:true,bounded:true,clicks:final.filter(x=>x.kind==='click').length,keys:final.filter(x=>x.kind==='key').length,
  inputs:final.filter(x=>x.kind==='input'||x.kind==='change').length,tabs,events:final,ranges}
 await immutable();await mark('cleanup','actors');await closeOwned()
 result.status='passed';result.failure=null;result.detail=null;result.stage='complete';result.phase='complete';verifyPassed(result,e)
}catch(error){
 result.status='failed';result.failure=FAILURES.has(error?.message)?error.message:'operation'
 result.detail=safeNativeFailure(result.failure,error?.nativeFailure)??null
 if(cleanupFailed(error))result.cleanupFailure='cleanup-unverified'
}finally{
 if(!cleaned&&host&&!stopped){try{await closeOwned()}catch{result.cleanupFailure='cleanup-unverified'}}
 await checkpoint()
 if(result.status!=='passed')process.exitCode=1
 console.log(result.status==='passed'?'Native project message-search witness passed.':'Native project message-search witness failed; see bounded receipt.')
}
