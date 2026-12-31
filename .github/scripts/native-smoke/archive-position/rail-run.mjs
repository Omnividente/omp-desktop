// One actual owned archive route; no CLI, page scroll mutation or retry input.
import {createHash,randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,writeFile,rename,rm,utimes} from 'node:fs/promises'
import {join,dirname,basename} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {launch,windows,ps,until,cleanupFailed} from './host.mjs'
import {profile,plainFile,plainDir,absent} from './profile.mjs'
import {actorProof,beforeAbsent} from './actors.mjs'
import {sha,FAILURES,cleanPng,png} from './contract.mjs'
import {readEvidence} from '../evidence.mjs'
import {safeNativeFailure} from '../transport-diagnostics.mjs'
import {HEAD,TREE,BASE,ACTIONS,EVENTS,STAGES,IMAGES,admission,need,eq,geometry,restored,positions,verifyPassed} from './rail-contract.mjs'
const e=process.env,here=dirname(fileURLToPath(import.meta.url))
need(admission(e,JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8'))),'hosted-only')
const temp=await realpath(e.RUNNER_TEMP),product=await plainDir(join(process.cwd(),'product')),out=join(temp,'archive-position-raw')
await mkdir(out,{mode:0o700});await plainDir(out)
const exe=join(product,'src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')
const git=(...args)=>execFileSync('git',['-C',product,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:10000}).trim()
function sourceCheck(){need(git('rev-parse','HEAD')===HEAD&&git('rev-parse','HEAD^{tree}')===TREE&&git('show','-s','--format=%P','HEAD')===BASE&&
 git('status','--porcelain','--untracked-files=all')==='','source-binding')}
const result={schema:1,scope:'native-archive-reading-position',status:'running',stage:'preflight',failure:null,detail:null,source:HEAD,tree:TREE,
 witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,engine:null,engineVersion:null,productBinary:null,
 fixture:null,profile:null,positions:{},motion:{},actions:[],events:[],hidden:[],cleanup:null,images:[]}
const checkpoint=async()=>{const p=join(out,'checkpoint.tmp');await writeFile(p,JSON.stringify(result)+'\n',{flag:'wx',mode:0o600});await rename(p,join(out,'result.json'))}
const mark=async stage=>{need(STAGES.includes(stage),'stage');result.stage=stage;await checkpoint()}
const failures=new Set([...FAILURES,'stage','archive-surface','archive-geometry','archive-mid','archive-bottom','archive-restore','hidden-state','refresh-state','receipt-images','unsafe-evidence'])
const key=p=>windows?p.replaceAll('\\','/').replace(/^\/\/\?\//,'').toLowerCase():p
const fileHash=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex')}
const observer='__ompRail'+randomUUID().replaceAll('-','')
const sel={list:'.session-list',rail:'#project-rail',project:'.project-item.is-active',search:'.project-sessions .search-box input',
 model:'.session-model-filter:not(.session-date-filter) select',date:'.session-date-filter select',
 refresh:'.topbar button[title="Refresh list"]'}
let browser,runtime,names,root,config,actors,host,attempted=false,stopped=false,cleaned=false,workspace,missing,fixtures,inserted=false
const PROJECT='Fixture Archive',CANARY='Synthetic archive canary\n'
function spec(i){
 const timestamp=new Date(Date.UTC(2026,1,1)+i*60000).toISOString(),id='00000000-0000-4000-8000-'+String(i).padStart(12,'0')
 const title='Archive '+String(i).padStart(3,'0')
 const rows=[{type:'session',version:3,id,timestamp,cwd:workspace,title,titleSource:'user'},
 {type:'message',id:'a5460001',parentId:null,timestamp,message:{role:'user',content:[{type:'text',text:'Synthetic history '+i}],timestamp:Date.parse(timestamp)}}]
 return {i,name:timestamp.replace(/[:.]/g,'-')+'_'+id+'.jsonl',mtime:Date.UTC(2026,1,2)+i*1000,data:Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n')}
}
async function seedRow(f){const p=join(root,'sessions',f.name);await writeFile(p,f.data,{flag:'wx',mode:0o600});await utimes(p,new Date(f.mtime),new Date(f.mtime))}
async function checkedRead(p,limit){
 const m=await lstat(p);need(m.isFile()&&!m.isSymbolicLink()&&m.nlink===1&&key(await realpath(p))===key(p),'fixture-inventory')
 const b=readEvidence(p,limit);need(b&&b.length===m.size,'fixture-inventory');return {b,m}
}
async function inventory(n){
 const d=join(root,'sessions'),subset=fixtures.slice(0,n)
 await plainDir(d);need(eq((await readdir(d)).sort(),subset.map(f=>f.name).sort()),'fixture-inventory')
 const rows=[]
 for(const f of subset){
  const {b,m}=await checkedRead(join(d,f.name),2048)
  need(b.equals(f.data)&&m.mtimeMs===f.mtime,'immutable')
  rows.push([f.i,m.size,m.mtimeMs,sha(b)])
 }
 return rows
}
async function canary(){
 const {b}=await checkedRead(join(workspace,'canary.txt'),256);need(b.toString()===CANARY,'immutable')
 need(eq(await readdir(workspace),['canary.txt']),'fixture-inventory');return sha(b)
}
async function links(){
 if(windows)need(ps('$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("'+Buffer.from(root).toString('base64')+'"));if(@(Get-ChildItem -LiteralPath $p -Force -Recurse -Attributes ReparsePoint).Count){"link"}else{"plain"}')==='plain','fixture-inventory')
}
const page=(fn,...args)=>host.evaluate('('+fn.toString()+')('+args.map(a=>JSON.stringify(a)).join(',')+')')
const waitPage=(code,fn,...args)=>until(code,()=>page(fn,...args))
function surface(win){
 const exact=win?['http://tauri.localhost/','http://tauri.localhost/index.html']:['tauri://localhost','tauri://localhost/','tauri://localhost/index.html']
 return window===window.top&&document.title==='OMP Desktop'&&document.contentType==='text/html'&&exact.includes(location.href)&&
 document.hasFocus()&&!document.querySelector('.terminal-tab,.terminal-pane,.xterm,.transcript-panel,[aria-modal="true"]')
}
async function owner(full=false){await host.guard();need(await page(surface,windows),'archive-surface');if(full)await actors.capture(host.pid)}
function railState(s,project,path,count,open,win){
 const all=q=>[...document.querySelectorAll(q)],rails=all(s.rail),ps=all(s.project),ls=all(s.list)
 if(rails.length!==1||ps.length!==1)return false
 const p=ps[0],r=rails[0],norm=x=>win?x.replaceAll('\\','/').replace(/^\/\/\?\//,'').toLowerCase():x
 const lines=(p.title??'').split('\n')
 if(p.getAttribute('aria-label')!==project+', '+count+' sess.'||lines[0]!==project||norm(lines[1]??'')!==norm(path)||
 !r.classList.contains('is-auto-hide')||p.getAttribute('aria-expanded')!==String(open))return false
 if(!open)return ls.length===0&&document.querySelectorAll('.project-sessions').length===0&&r.classList.contains('is-compact')&&!r.classList.contains('is-revealed')
 return ls.length===1&&r.classList.contains('is-revealed')&&!r.classList.contains('is-compact')&&
 document.querySelectorAll('.session-footer').length===1&&document.querySelector('.session-footer').textContent.trim()==='Total sessions: '+count&&
 !document.querySelector('.session-item.is-selected,.session-group-toggle')&&document.querySelector(s.search)?.value===''&&
 document.querySelector(s.model)?.value==='all'&&document.querySelector(s.date)?.value==='all'
}
const rail=(n,open)=>waitPage(open?'archive-surface':'hidden-state',railState,sel,PROJECT,workspace,n,open,windows)
function installObserver(name,s){
 if(Object.hasOwn(window,name))return false
 const data={events:[],scrolls:0,overflow:false}
 Object.defineProperty(window,name,{value:data})
 const is=(t,q)=>t instanceof Element&&t.closest(q)===document.querySelector(q)
 const note=v=>{if(data.events.length>=32)data.overflow=true;else data.events.push(v)}
 document.addEventListener('keydown',v=>{
  if(v.isTrusted&&!v.repeat&&!v.isComposing&&v.key==='Control'&&!v.altKey&&!v.shiftKey&&!v.metaKey)return
  let kind='invalid'
  if(v.isTrusted&&!v.repeat&&!v.isComposing&&!v.altKey&&!v.shiftKey&&!v.metaKey){
   if(v.ctrlKey&&v.code==='KeyB'&&!v.target.closest?.('input,textarea,select,[contenteditable="true"]'))kind='ctrl-b'
   else if(!v.ctrlKey&&v.key==='Tab')kind=is(v.target,s.search)?'model-tab':is(v.target,s.model)?'date-tab':is(v.target,s.date)?'row-tab':'invalid'
   else if(!v.ctrlKey&&v.target.closest?.('.session-select'))kind=v.key==='PageDown'?'page-down':v.key==='End'?'end':'invalid'
  }
  note(kind)
 },{capture:true,passive:true})
 document.addEventListener('click',v=>note(v.isTrusted?(is(v.target,s.search)?'search-click':is(v.target,s.refresh)?'refresh-click':'invalid'):'invalid'),{capture:true,passive:true})
 document.addEventListener('scroll',v=>{if(v.target===document.querySelector(s.list)){if(!v.isTrusted||++data.scrolls>2048)data.overflow=true}},{capture:true,passive:true})
 return true
}
function getLedger(name){return window[name]}
async function ledger(){
 const v=await page(getLedger,observer)
 need(v&&!v.overflow&&Array.isArray(v.events)&&v.events.length<=EVENTS.length&&v.events.every((x,i)=>x===EVENTS[i])&&
 eq(v.events.slice(0,result.events.length),result.events),'trusted-ledger')
 return v
}
async function action(label,fn){
 await mark(label);await owner()
 const n=result.actions.length;need(ACTIONS[n]===label&&(await ledger()).events.length===n,'trusted-ledger')
 await fn()
 const after=await until('trusted-event',async()=>{const v=await ledger();need(v.events.length<=n+1,'trusted-ledger');return v.events.length===n+1&&v})
 result.events=after.events;result.actions.push(label);await checkpoint()
}
function focused(selector,title){
 const nodes=[...document.querySelectorAll(selector)].filter(el=>title===null||el.getAttribute('aria-label')===title)
 return nodes.length===1&&document.activeElement===nodes[0]&&nodes[0].getClientRects().length>0
}
function target(selector){
 const a=[...document.querySelectorAll(selector)],el=a[0]
 if(a.length!==1||el.disabled||!el.getClientRects().length)return false
 const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2
 return x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&el.contains(document.elementFromPoint(x,y))
}
async function click(label,s){await action(label,async()=>{await waitPage('action-target',target,s);await host.click(s)})}
async function toggle(label){await action(label,async()=>{need(await host.evaluate('!document.activeElement?.closest("input,textarea,select,[contenteditable=true]")'),'action-focus');await host.key('CtrlB')})}
async function focusList(title){
 await click('search',sel.search);await waitPage('action-focus',focused,sel.search,null)
 for(const [label,s,t] of [['tab-model',sel.model,null],['tab-date',sel.date,null],['tab-row','.session-select',title]]){
  await action(label,()=>host.key('Tab'));await waitPage('action-focus',focused,s,t)
 }
}
function measure(s){
 const a=document.querySelectorAll(s.list),l=a[0]
 if(a.length!==1||!l.getClientRects().length||document.querySelector('.session-item.is-selected,.session-group-toggle'))return null
 const r=l.getBoundingClientRect(),css=getComputedStyle(l),v=r.top+l.clientTop
 if(r.left<0||r.right>innerWidth+1||r.top<0||r.bottom>innerHeight+1||r.width<80)return null
 const rows=[...l.children].filter(x=>x.querySelector(':scope > .session-item > .session-select'))
 if(!rows.length||rows.length===l.children.length)return null
 const values=rows.map(x=>{const t=x.querySelector(':scope > .session-item > .session-select').getAttribute('aria-label'),box=x.getBoundingClientRect()
 return {title:/^Archive \d{3}$/.test(t??'')?Number(t.slice(-3)):null,top:box.top-v,bottom:box.bottom-v,h:box.height}})
 if(values.some((x,i)=>x.title===null||Math.abs(x.h-57)>0.01||(i>0&&x.title!==values[i-1].title-1)))return null
 const first=values.find(x=>x.bottom>0&&x.top<=0)
 if(!first)return null
 return {title:first.title,top:l.scrollTop,offset:-first.top,rowTop:first.top,client:l.clientHeight,height:l.scrollHeight,
  padTop:parseFloat(css.paddingTop),padBottom:parseFloat(css.paddingBottom),rendered:rows.length,viewW:innerWidth,viewH:innerHeight}
}
async function settledTop(){
 let last=null,count=0
 return until('archive-geometry',async()=>{const v=await host.evaluate('document.querySelector(".session-list")?.scrollTop')
  need(Number.isFinite(v)&&v>=0&&v<=20000,'archive-geometry');count=v===last?count+1:1;last=v;return count>=3&&{v}
 },8000)
}
async function stable(n,accept,code){
 let last='',count=0
 return until(code,async()=>{const g=await page(measure,sel)
  if(!geometry(g,n)||!accept(g)){last='';count=0;return false}
  const k=JSON.stringify(g);count=k===last?count+1:1;last=k
  return count>=3&&g
 },12000)
}
async function capture(name,g){
 await owner(true);const before=await page(measure,sel);need(eq(before,g),'archive-geometry')
 const b=cleanPng(await host.screenshot()),m=png(b)
 await owner();need(eq(await page(measure,sel),g),'archive-geometry')
 await writeFile(join(out,name),b,{flag:'wx',mode:0o600});result.images.push({name,...m});await checkpoint()
}
async function closeOwned(){
 if(host&&!stopped){stopped=true;await host.stop();host=undefined}
 need(attempted&&actors,'cleanup-unverified')
 const proof=await actors.absent()
 await config.verify();await links()
 const n=inserted?321:320,rows=await inventory(n),c=await canary(),p=await fileHash(config.settings)
 need(sha(JSON.stringify(rows.slice(0,320)))===result.fixture.seed&&c===result.fixture.canary&&p===result.profile.baseline,'immutable')
 result.fixture.originalsFinal=sha(JSON.stringify(rows.slice(0,320)));result.fixture.finalCount=n;result.fixture.final=sha(JSON.stringify(rows));result.fixture.canaryFinal=c;result.profile.final=p
 sourceCheck();need(await fileHash(exe)===result.productBinary,'binary-changed')
 result.cleanup={...proof,binaryUnchanged:true,sourceUnchanged:true,rootRemoved:false,runtimeRemoved:false,ordinaryPathsAbsent:true}
 await plainDir(root);await rm(root,{recursive:true});await absent(root);result.cleanup.rootRemoved=true
 if(windows){await plainDir(runtime);await rm(runtime,{recursive:true});await absent(runtime)}
 result.cleanup.runtimeRemoved=true;cleaned=true
}
await checkpoint()
try{
 sourceCheck();await plainFile(exe);result.productBinary=await fileHash(exe)
 if(windows){
  browser=await plainFile(e.NATIVE_SEARCH_WV2);runtime=dirname(browser)
  need(key(dirname(runtime))===key(temp)&&/^omp-archive-wv2-[0-9a-f]{32}$/.test(basename(runtime))&&basename(browser).toLowerCase()==='msedgewebview2.exe','fixture-scope')
  names=JSON.parse(e.NATIVE_SEARCH_WV2_NAMES);need(Array.isArray(names)&&names.length>=1&&names.length<=128&&names.includes('msedgewebview2.exe'),'fixture-scope')
 }else{
  const interfaces=(await readFile('/proc/net/dev','utf8')).split('\n').filter(l=>l.includes(':')).map(l=>l.split(':',1)[0].trim())
  const auth=await lstat(e.XAUTHORITY)
  need(eq(interfaces,['lo'])&&/^:[1-9]\d{0,4}$/.test(e.DISPLAY??'')&&auth.isFile()&&!auth.isSymbolicLink()&&auth.uid===process.getuid()&&(auth.mode&0o077)===0,'private-network')
 }
 actors=actorProof(exe,browser,names);need(await beforeAbsent(exe,browser),'preexisting-binary')
 await mark('profile');root=await mkdtemp(join(temp,'archive-position-'));missing=join(root,windows?'runtime-does-not-exist.exe':'runtime-does-not-exist')
 config=await profile(root,here,missing,browser)
 for(const d of config.appEnv.PATH.split(windows?';':':'))for(const n of windows?['codex.exe','codex.cmd','codex.bat','codex']:['codex'])await absent(join(d,n))
 await mark('seed');workspace=join(root,'workspace',PROJECT);await mkdir(workspace,{mode:0o700})
 await writeFile(join(workspace,'canary.txt'),CANARY,{flag:'wx',mode:0o600})
 fixtures=Array.from({length:321},(_,i)=>spec(i));for(const f of fixtures.slice(0,320))await seedRow(f)
 await writeFile(config.settings,JSON.stringify({ompExecutable:missing,sessionRoot:join(root,'sessions'),lastWorkspace:workspace,recentWorkspaces:[workspace],
  favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},primaryProviderPins:[],
  proxyProviders:[],providerEnvKeys:[],providerEnv:{},railMode:'autoHide',desktopTheme:'dark',desktopUpdatePrereleases:false,language:'en',appFontSize:16}),{flag:'wx',mode:0o600})
 await config.verify();await links()
 result.fixture={count:320,finalCount:null,seed:sha(JSON.stringify(await inventory(320))),originalsFinal:null,inserted:null,final:null,canary:await canary(),canaryFinal:null}
 result.profile={baseline:null,final:null,private:true,missingRuntime:true,beforeActorsAbsent:true}
 await mark('launch');attempted=true;host=await launch(root,config.appEnv,exe,browser)
 result.engine=host.engine;result.engineVersion=host.version
 need(result.engine===(windows?'WebView2':'WebKitGTK')&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(result.engineVersion),'native-engine')
 await mark('home');await actors.capture(host.pid);await host.resize(1400,850);await waitPage('archive-surface',surface,windows);await rail(320,false);await owner(true);result.hidden.push(320)
 result.profile.baseline=await fileHash(config.settings)
 await mark('observer');need(await page(installObserver,observer,sel),'observer')
 await toggle('open');await rail(320,true);await focusList('Archive 319')
 result.motion.pageTopBefore=(await settledTop()).v
 need(Number.isFinite(result.motion.pageTopBefore)&&result.motion.pageTopBefore>=0&&result.motion.pageTopBefore<=2,'archive-mid')
 const scrolls=(await ledger()).scrolls
 await action('page',()=>host.key('PageDown'));await mark('mid-before')
 result.positions.midBefore=await stable(320,g=>g.top>100&&g.title<319&&g.top<g.height-g.client-100,'archive-mid')
 result.motion.pageScrolls=(await ledger()).scrolls-scrolls;need(result.motion.pageScrolls>0,'archive-mid');await checkpoint()
 await toggle('hide-mid');await rail(320,false);result.hidden.push(320);await checkpoint()
 await mark('insert');await seedRow(fixtures[320]);inserted=true;result.fixture.inserted=sha(fixtures[320].data);await checkpoint()
 await click('refresh',sel.refresh);await mark('hidden-refresh');await rail(321,false);result.hidden.push(321);await checkpoint()
 await toggle('reopen-mid');await rail(321,true);await mark('mid-after')
 result.positions.midAfter=await stable(321,g=>restored(result.positions.midBefore,g,57),'archive-restore');await checkpoint()
 // Search -> model -> date -> first currently rendered row, no selection.
 await click('search',sel.search);await waitPage('action-focus',focused,sel.search,null)
 await action('tab-model',()=>host.key('Tab'));await waitPage('action-focus',focused,sel.model,null)
 await action('tab-date',()=>host.key('Tab'));await waitPage('action-focus',focused,sel.date,null)
 await action('tab-row',()=>host.key('Tab'))
 need(await host.evaluate('document.activeElement?.matches(".session-select")===true&&document.activeElement.closest(".session-list")!==null'),'action-focus')
 result.motion.endTopBefore=(await settledTop()).v
 need(Number.isFinite(result.motion.endTopBefore)&&result.motion.endTopBefore>=0,'archive-bottom')
 const endScrolls=(await ledger()).scrolls
 await action('end',()=>host.key('End'));await mark('bottom-before')
 result.positions.bottomBefore=await stable(321,g=>g.top>1000&&Math.abs(g.top-(g.height-g.client))<=1,'archive-bottom')
 result.motion.endScrolls=(await ledger()).scrolls-endScrolls;need(result.motion.endScrolls>0&&result.positions.bottomBefore.top-result.motion.endTopBefore>100,'archive-bottom');await capture(IMAGES[0],result.positions.bottomBefore)
 await toggle('hide-bottom');await rail(321,false);result.hidden.push(321);await checkpoint()
 await toggle('reopen-bottom');await rail(321,true);await mark('bottom-after')
 result.positions.bottomAfter=await stable(321,g=>restored(result.positions.bottomBefore,g,0)&&Math.abs(g.top-(g.height-g.client))<=1,'archive-restore')
 need(positions(result.positions),'archive-restore');await capture(IMAGES[1],result.positions.bottomAfter)
 need(eq((await ledger()).events,EVENTS),'trusted-ledger')
 await mark('cleanup');await owner(true);await closeOwned()
 result.status='passed';result.stage='complete';verifyPassed(result,e)
}catch(error){
 result.status='failed';result.failure=failures.has(error?.message)?error.message:'operation'
 result.detail=safeNativeFailure(result.failure,error?.nativeFailure)??null
 if(cleanupFailed(error))result.cleanup=null
 process.exitCode=1
}finally{
 if(host&&!stopped){try{await closeOwned()}catch{/* Keep primary stage; never claim closure. */}}
 if(!cleaned&&result.status==='passed'){result.status='failed';result.failure='cleanup-unverified';process.exitCode=1}
 await checkpoint()
}
console.log(result.status==='passed'?'Archive native witness passed.':'Archive native witness failed; see bounded receipt.')
