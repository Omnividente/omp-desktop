import {lstat,readFile,readdir,realpath} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('folder-'+c)}
export const mark='# isolated synthetic terminal folder contract\n'
const hash=b=>createHash('sha256').update(b).digest('hex')
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const needle='unique diagnostic needle',target='fixture-terminal-01'
const ids=Array.from({length:16},(_,i)=>'fixture-terminal-'+String(i).padStart(2,'0'))
export const fixtureIds=ids
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
async function file(path){
 const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture')
 return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')
}
export async function makeFixture(root,settings){
 const workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log')
 const folders=[join(workspace,'alpha','App'),join(workspace,'alpha','App','child'),join(workspace,'beta','App')]
 for(const d of folders)ck(same(await realpath(d),d)&&(await lstat(d)).isDirectory(),'fixture')
 const starts=ids.map((id,i)=>({id,cwd:folders[i<4?0:i===4?1:2],text:'SYNTHETIC '+id+'\r\n'+(id===target?needle:'ordinary output')+'\r\n'}))
 const st=await file(settings),config=await file(cfg)
 async function verify(loaded=true){
  ck(await file(settings)===st&&await file(cfg)===config,'settings')
  ck(equal(await readdir(sessions),[])&&equal((await readdir(workspace)).sort(),['alpha','beta'])&&equal(await readdir(join(workspace,'alpha')),['App'])&&equal(await readdir(join(workspace,'beta')),['App']),'history')
  for(const [i,d] of folders.entries())ck(equal((await readdir(d)).sort(),i===0?['.omp','child']:['.omp'])&&equal(await readdir(join(d,'.omp')),['agents'])&&!(await readdir(join(d,'.omp','agents'))).length,'history')
  ck(equal(await readdir(agent),['config.yml']),'history')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 return {folders,starts,verify}
}
// Native test-only compiled AppManifest/capability denies all terminal and other unsafe
// commands before app dispatch, including Wry fallback. The observer supplies only
// the explicitly armed synthetic responses on the custom-protocol transport.
// Only explicitly armed setup and exact known synthetic terminal IDs receive
// fixed data; all other unknown calls receive a Tauri error, never a fallback.
export function observe(f){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='folder-scope-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__folderProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 const reply=(value,ok=true)=>Promise.resolve(new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json','Tauri-Response':ok?'ok':'error'}}))
 let bad=0,setup=true,startArm=null,folderArm=null,startCount=0,attachCount=0,selectCount=0,fits=0,keyCapture=null,keyFault=null,keys=[]
 const started=new Map(),attached=new Map(),selected=[]
 const fail=()=>{bad++;return reply('witness refused',false)}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(safe.has(cmd)){try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>fail())}catch{return fail()}}
  let args;try{if(typeof a[1].body!=='string')return fail();args=JSON.parse(a[1].body)}catch{return fail()}
  if(cmd==='save_workspace_selection'){
   if(!setup||folderArm===null||!equal(args,{path:folderArm}))return fail()
   selected.push(folderArm);folderArm=null;selectCount++;return reply(null)
  }
  if(cmd==='start_terminal'){
   const plan=f.starts[startCount]
   if(!setup||startArm!==startCount||!plan||!equal(args,{request:{cwd:plan.cwd,resumePath:null,cols:120,rows:36,args:null,forceSessionLease:false}}))return fail()
   startArm=null;startCount++;started.set(plan.id,plan)
   return reply({terminalId:plan.id,toolApprovalScope:startCount,scopedSelection:false,restoringSelection:false,processId:900000+startCount,cwd:plan.cwd})
  }
  if(cmd==='attach_terminal'){
   const r=args?.request,plan=started.get(r?.terminalId)
   if(!setup||!plan||attached.has(plan.id)||Object.keys(args).length!==1||!equal(r,{terminalId:plan.id,attachmentId:r.attachmentId,generation:null,afterSeq:null})||
    typeof r.attachmentId!=='string'||r.attachmentId.length>96||!(/^[a-f0-9-]{36}$/i.test(r.attachmentId)||r.attachmentId.startsWith(plan.id+'-')&&/^[0-9a-z]+-[0-9a-z]+$/.test(r.attachmentId.slice(plan.id.length+1)))||[...attached.values()].includes(r.attachmentId))return fail()
   attached.set(plan.id,r.attachmentId);attachCount++
   return reply({data:btoa(plan.text),generation:1,firstSeq:1,lastSeq:1,nextSeq:2,truncated:false,droppedBytes:0,baselineReset:false,exited:false,exitCode:null,success:true,error:null})
  }
  if(cmd==='resize_terminal'){
   if(!started.has(args?.terminalId)||!equal(args,{terminalId:args.terminalId,cols:args.cols,rows:args.rows})||![args.cols,args.rows].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1024))return fail()
   fits++;return reply(null)
  }
  return fail()
 }
 window.fetch=intercepted;window.console.warn=guard
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(!keyCapture||e.key!=='Enter')return
  const d=document.querySelector('.terminal-tab-picker'),el=keyCapture==='search'?d?.querySelector('input[type=search]'):d?.querySelector('.terminal-tab-picker-result')
  if(!e.isTrusted||!document.hasFocus()||e.target!==el||document.activeElement!==el||keys.length>=512){bad++;keyFault??=!e.isTrusted?'trust':!document.hasFocus()||document.activeElement!==el?'focus':'order';return}
  const r=window.__folderReaders?.read()
  if(!r?.installed||r.bad){bad++;return}
  keys.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',target:keyCapture,committed:d?.querySelector('[role=status]')?.innerText==='Matches: 1. Tabs checked: 4, unavailable: 0, beyond the limit: 0.',reads:r.calls.length,active:r.active.length===1?r.active[0]:null})
 },true)
 window.__folderProof=Object.freeze({
  armStart(i){if(!setup||bad||startArm!==null||folderArm!==null||i!==startCount||attachCount!==startCount)return false;startArm=i;return true},
  armFolder(path){if(!setup||bad||folderArm!==null||startArm!==null||attachCount!==startCount||!f.folders.includes(path))return false;folderArm=path;return true},
  seal(){if(!setup||bad||startArm!==null||folderArm!==null||startCount!==16||attachCount!==16||!equal(selected,f.folders.slice(1)))return false;setup=false;return true},
  armKey(kind){if(setup||bad||keyCapture||!['search','choice'].includes(kind))return false;keys=[];keyFault=null;keyCapture=kind;return true},
  stopKey(){if(bad||!keyCapture)return false;keyCapture=null;return true},
  read(){return {installed:window.fetch===intercepted&&window.console.warn===guard,bad,setup,startCount,attachCount,selectCount,fits,startArm,folderArm,keyCapture,keyFault,keys:[...keys]}}
 })
 return true
}
// Native test-only ACL canary. Empty mandatory request args cannot launch a
// terminal even if the build-time barrier were missing; exact ACL error proves
// rejection *before* command argument validation. No raw error/IPC data retained.
export function aclChallenge(mode){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,prior=window.__folderAclChallenge
 if(typeof api?.invoke!=='function'||typeof original!=='function'||typeof api?.convertFileSrc!=='function'||!['custom','fallback'].includes(mode))return false
 if(mode==='custom'?prior!==undefined:prior?.mode!=='custom'||prior.status!=='passed'||window.__folderProof?.read()?.bad!==0||window.__folderProof.read().setup)return false
 const commands=['start_terminal','attach_terminal'],uris=commands.map(c=>api.convertFileSrc(c,'ipc'))
 if(new Set(uris).size!==2)return false
 let fetches=0,invalid=false,status='pending'
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url,i=uris.indexOf(u)
  if(i<0)return Reflect.apply(original,this,a)
  let body;try{body=JSON.parse(a[1]?.body)}catch{invalid=true;return Promise.reject(Error('witness refused'))}
  if(a[1]?.method!=='POST'||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==0||i!==fetches){invalid=true;return Promise.reject(Error('witness refused'))}
  fetches++
  // In the final challenge force the actual Tauri protocol's fallback latch
  // before the native ACL, then make the second request on its latched route.
  if(mode==='fallback')return Promise.reject(Error('synthetic protocol refusal'))
  return Reflect.apply(original,this,a)
 }
 window.fetch=intercepted
 if(window.fetch!==intercepted)return false
 window.__folderAclChallenge={mode,get status(){return status}}
 void (async()=>{
  try{
   for(const cmd of commands){let denied=false;try{await api.invoke(cmd,{})}catch(e){denied=e===cmd+' not allowed. Command not found'}
    if(!denied||invalid||window.fetch!==intercepted)throw Error('witness refused')}
   if(fetches!==(mode==='custom'?2:1)||invalid)throw Error('witness refused')
   status='passed'
  }catch{status='failed'}finally{if(window.fetch!==intercepted)status='failed';window.fetch=original;if(window.fetch!==original)status='failed'}
 })()
 return true
}
// Bounded React-owned hook discovery on this exact compiled synthetic App.
// No eager calls to reader functions, no alternate data; verify the unique
// actual Map and each actual TerminalView ref with exact ID and xterm element.
export function bindReaders(expected){
 if(window.__folderReaders)return false
 const ids=expected.map(x=>x.id),byId=new Map(expected.map(x=>[x.id,x]))
 const fiber=e=>{const keys=Object.keys(e??{}).filter(k=>k.startsWith('__reactFiber$'));return keys.length===1?e[keys[0]]:null}
 const ancestors=e=>{const list=[];let n=fiber(e);for(let i=0;n&&i<32;i++,n=n.return)list.push(n);return list}
 const refs=f=>{const out=[];let n=f.memoizedState;for(let i=0;n&&i<256;i++,n=n.next){const r=n.memoizedState;if(r&&typeof r==='object'&&Object.hasOwn(r,'current'))out.push(r.current)}return out}
 const uniqueMap=()=>{
  const candidates=new Set()
  for(const f of ancestors(document.querySelector('.terminal-workspace')))for(const v of refs(f))if(v instanceof Map&&v.size===ids.length&&ids.every(id=>typeof v.get(id)==='function'))candidates.add(v)
  return candidates.size===1?[...candidates][0]:null
 }
 const map=uniqueMap(),panes=[...document.querySelectorAll('.terminal-pane')],terms=new Map()
 if(!map)return false
 if(panes.length!==ids.length)return false
 for(const pane of panes){
  const view=pane.querySelector('.terminal-view'),el=pane.querySelector('.xterm'),fs=ancestors(view).filter(f=>byId.has(f.memoizedProps?.tab?.id)&&typeof f.memoizedProps?.registerOutputReader==='function')
  if(fs.length!==1||!el)return false
  const id=fs[0].memoizedProps.tab.id,plan=byId.get(id)
  if(terms.has(id)||fs[0].memoizedProps.tab.cwd!==plan.cwd)return false
  const candidates=refs(fs[0]).filter(v=>v&&v.element===el&&typeof v.buffer?.active?.getLine==='function'&&typeof v.write==='function')
  if(candidates.length!==1)return false
  const term=candidates[0]
  terms.set(id,{pane,view,el,term})
 }
 if(ids.some(id=>!terms.has(id)))return false
 // A separate read-only fixture check validates all 16 actual xterm buffers,
 // not through the product search callback. No fake reader result is supplied.
 const text=term=>{const b=term.buffer.active;if(b.length>512||term.cols>512)return null;return Array.from({length:b.length},(_,i)=>b.getLine(i)?.translateToString(true)??'').join('\n')}
 const buffers=()=>expected.every(x=>{
  const a=terms.get(x.id),v=text(a.term);return a.el.isConnected&&a.term.element===a.el&&typeof v==='string'&&v.includes('SYNTHETIC '+x.id)&&v.includes(x.id==='fixture-terminal-01'?'unique diagnostic needle':'ordinary output')&&((v.includes('unique diagnostic needle'))===(x.id==='fixture-terminal-01'))
 })
 if(!buffers())return false
 const calls=[],wrappers=new Map()
 let bad=0
 for(const id of ids){
  const original=map.get(id)
  const wrapper=function(...args){
   // Delegate exactly once with the same receiver and arguments. Only record a
   // tiny synthetic ID/needle/result verdict after the original returns.
   const result=Reflect.apply(original,this,args)
   if(args.length!==2||args[0]!=='unique diagnostic needle'||args[1]!=='en'||!['match','none','unavailable'].includes(result)||calls.length>=96)bad++
   else calls.push({id,result})
   return result
  }
  wrappers.set(id,wrapper);map.set(id,wrapper)
 }
 const installed=()=>uniqueMap()===map&&map.size===ids.length&&ids.every(id=>map.get(id)===wrappers.get(id)&&terms.get(id).pane.isConnected&&terms.get(id).term.element===terms.get(id).el)
 window.__folderReaders=Object.freeze({
  read(){return {installed:installed(),bad,calls:[...calls],active:ids.filter(id=>terms.get(id).pane.classList.contains('is-active')),count:map.size}},
  selected(){const a=terms.get('fixture-terminal-01');return installed()&&buffers()&&a.pane.classList.contains('is-active')&&a.term.element===a.el},
 })
 return true
}
export function expectedReadTrace(t,n){return t?.installed===true&&t.bad===0&&t.count===16&&Array.isArray(t.calls)&&t.calls.length===n.length&&n.every((x,i)=>t.calls[i].id===x.id&&t.calls[i].result===x.result)}
export function keyProgress(t,kind,released){
 if(t?.keyFault==='trust')throw Error('folder-held-trust')
 if(t?.keyFault==='focus')throw Error('folder-held-focus')
 if(t?.keyFault==='order')throw Error('folder-held-order')
 if(t?.installed!==true||t.bad!==0||t.keyCapture!==kind||t.setup)throw Error('folder-ipc')
 const k=t.keys
 if(!Array.isArray(k)||k.length>512)throw Error('folder-held-order')
 if(!k.length)return false
 if(k[0].kind!=='down'||k.some(x=>x.target!==kind))throw Error('folder-held-order')
 // Capturing keyup *before* React dispatch is evidence that neither a reader
 // call nor tab choice leaked from the held result key into its destination.
 if(k.some(x=>x.active!=='fixture-terminal-15')||
    (kind==='choice'?k.some(x=>x.reads!==28):k[0].reads!==24||k.slice(1).some(x=>x.reads!==28)))throw Error('folder-held-choice')
 const up=k.findIndex(x=>x.kind==='up')
 if(up!==-1&&(!released||up!==k.length-1))throw Error('folder-held-order')
 const mid=k.slice(1,up===-1?undefined:up)
 if(mid.some(x=>x.kind!=='repeat'))throw Error('folder-held-order')
 const committed=mid.some(x=>x.committed===true)
 if(released&&up===-1)return false
 if(released&&!committed)throw Error('folder-held-repeat')
 return committed
}
export function surface(){
 const d=document.querySelector('.terminal-tab-picker'),folder=d?.querySelector('.terminal-tab-picker-folder select'),mode=d?.querySelector('label select'),state=d?.querySelector('.terminal-tab-picker-process select'),q=d?.querySelector('input[type=search]'),result=[...(d?.querySelectorAll('.terminal-tab-picker-result')??[])],active=document.querySelector('.terminal-pane.is-active')
 const nontransparent=c=>typeof c==='string'&&c!==''&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)&&!/\/\s*0(?:\.0+)?%?\s*\)/.test(c)
 const ink=e=>{if(!e||!e.getClientRects().length)return false;for(let v=e;v;v=v.parentElement){const s=getComputedStyle(v);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return false}const c=getComputedStyle(e);return nontransparent(c.color)&&nontransparent(c.webkitTextFillColor||c.color)}
 const visible=e=>{if(!ink(e)||e.disabled)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
 const screen=active?.querySelector('.xterm-screen'),dom=active?.querySelector('.xterm-rows')
 const rows=[...(dom?.querySelectorAll(':scope > div')??[])].filter(e=>e.textContent.trim()==='unique diagnostic needle'||e.innerText.trim()==='unique diagnostic needle')
 const row=rows.length===1?rows[0]:null,domTargetPresent=rows.length>0
 // Check the actual text-bearing descendants, not just row geometry. Hidden
 // spans preserve innerText and Range but must never become positive glyph evidence.
 const glyphVisible=!!row&&row.innerText.trim()==='unique diagnostic needle'&&ink(row)&&(()=>{
  const walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT),b=screen?.getBoundingClientRect();let count=0
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   if(!n.nodeValue.trim())continue;count++
   if(count>128||!ink(n.parentElement))return false
   const range=document.createRange();range.selectNodeContents(n);const rects=[...range.getClientRects()]
   if(!b||!rects.length||rects.some(r=>r.width<=0||r.height<=0||r.left<b.left-1||r.right>b.right+1||r.top<b.top-1||r.bottom>b.bottom+1||r.left<0||r.right>innerWidth+1||r.top<0||r.bottom>innerHeight+1||!screen.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))))return false
  }
  return count>0
 })()
 // Visible canvas plus actual live-buffer Find is a limited Linux observation,
 // not a renderer identification or OCR. Never use it to excuse a hidden DOM row.
 const drawingVisible=[...(screen?.querySelectorAll('canvas')??[])].some(c=>{const r=c.getBoundingClientRect();return c.width>0&&c.height>0&&r.width>0&&r.height>0&&visible(c)})
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),paneCount:document.querySelectorAll('.terminal-pane').length,activeCount:document.querySelectorAll('.terminal-pane.is-active').length,
  activeIndex:[...document.querySelectorAll('.terminal-pane')].indexOf(active),dialog:!!d,
  folder:folder?.selectedOptions?.[0]?.textContent??null,options:[...(folder?.options??[])].map(o=>o.textContent),
  mode:mode?.value??null,state:state?.value??null,query:q?.value??null,queryFocused:document.activeElement===q,
  checkDisabled:d?.querySelector('.terminal-output-check')?.disabled??null,status:d?.querySelector('[role=status]')?.innerText??null,
  results:result.map(b=>({text:b.innerText,paths:[...b.querySelectorAll('small')].map(e=>e.textContent),focused:document.activeElement===b,visible:visible(b)})),
  activeSurface:visible(screen),domText:dom?.innerText??null,domTargetPresent,glyphVisible,drawingVisible}
}
const status=(matches,checked,omitted)=>'Matches: '+matches+'. Tabs checked: '+checked+', unavailable: 0, beyond the limit: '+omitted+'.'
const literal=s=>"'"+s.replaceAll("'","''")+"'"
async function foreground(host,exe){
 if(windows)try{ps(`Add-Type -Name Window -Namespace Clock593 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Clock593.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { [void][Clock593.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('folder-foreground')}
}
export async function exercise(host,exe,f,record){
 const P='.terminal-tab-picker',trigger='.terminal-tab-picker-trigger:not(.terminal-monitor-trigger)',input=P+' input[type=search]',folder=P+' .terminal-tab-picker-folder select',mode=P+' label select',stateSel=P+' .terminal-tab-picker-process select',check=P+' .terminal-output-check',result=P+' .terminal-tab-picker-result',find='.terminal-pane.is-active .terminal-buffer-find-trigger',findInput='.terminal-pane.is-active .terminal-buffer-find input',q=s=>'document.querySelector('+JSON.stringify(s)+')'
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),ipc=()=>E('window.__folderProof.read()'),reads=()=>E('window.__folderReaders.read()')
 const paint=async()=>{await E('(()=>{window.__folderFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__folderFrames=2));return true})()');await until('folder-paint',()=>E('window.__folderFrames===2'))}
 const wait=(tag,pred,ms=20000)=>until('folder-'+tag,async()=>{const v=await state();return pred(v)&&v},ms)
 const validIpc=t=>t?.installed===true&&t.bad===0&&!t.setup&&t.startCount===16&&t.attachCount===16&&t.selectCount===2&&t.startArm===null&&t.folderArm===null
 const expected=[]
 const append=ordered=>{for(const id of ordered)expected.push({id,result:id===target?'match':'none'})}
 const clean=async()=>{await paint();ck(validIpc(await ipc())&&expectedReadTrace(await reads(),expected),'ipc');await f.verify()}
 const focus=async s=>{ck(await E('(()=>{const e='+q(s)+';if(!e)return false;e.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});e.focus();return document.hasFocus()&&document.activeElement===e})()'),'focus');await paint()}
 const select=async(s,i)=>{await focus(s);await host.key('Home');for(let j=0;j<i;j++)await host.key('ArrowDown');await paint()}
 let setupClicks=0
 const chooseProject=async(path,kind)=>{
  const css=await E('(()=>{const d=[...document.querySelectorAll(".project-list > .project-item-row")];const a=d.findIndex(row=>row.querySelector("button.project-item")?.title.split("\\n").includes('+JSON.stringify(path)+'));return a<0?null:".project-list > .project-item-row:nth-of-type("+(a+1)+") > button.project-item"})()')
  ck(typeof css==='string','setup');ck(await E('window.__folderProof.armFolder('+JSON.stringify(path)+')'),'setup')
  record('setup-project-'+kind+'-armed');await host.clickSetup(css);setupClicks++;record('setup-project-'+kind+'-clicked')
  await until('folder-setup',async()=>{const t=await ipc();return t.bad===0&&t.folderArm===null&&await E('document.querySelector("button.project-item.is-active")?.title.split("\\n").includes('+JSON.stringify(path)+')===true')},20000)
  record('setup-project-'+kind+'-committed')
 }
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>v.shell&&v.paneCount===0&&v.activeCount===0)
 await until('folder-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='folder-metadata')return false;throw e}},20000)
 ck(await E('('+aclChallenge+')(' + JSON.stringify('custom') + ')'),'acl-custom')
 await until('folder-acl-custom',()=>E('window.__folderAclChallenge?.mode==="custom" && window.__folderAclChallenge.status==="passed"'),10000)
 await f.verify();record('native-acl-custom')
 ck(await E('('+observe+')('+JSON.stringify({folders:f.folders,starts:f.starts})+')'),'ipc')
 // Initial Alpha selected by actual Rust startup. Two explicit folder selections.
 ck(await E('document.querySelector("button.project-item.is-active")?.title.split("\\n").includes('+JSON.stringify(f.folders[0])+')===true'),'setup')
 record('setup-observer');ck(typeof host.clickSetup==='function','setup')
 for(let i=0;i<16;i++){
  if(i===4)await chooseProject(f.folders[1],'child');if(i===5)await chooseProject(f.folders[2],'beta')
  ck(await E('window.__folderProof.armStart('+i+')'),'setup')
  const isHome=await E('(()=>{const e=document.querySelector(".workspace-new");return !!e&&e.getClientRects().length>0})()')
  const stage='setup-launch-'+String(i).padStart(2,'0');record(stage+'-armed')
  await host.clickSetup(isHome?'.workspace-new':'.new-tab-button');setupClicks++;record(stage+'-clicked')
  await until('folder-setup',async()=>{const v=await state(),t=await ipc();return t.bad===0&&t.startCount===i+1&&t.attachCount===i+1&&v.paneCount===i+1},20000)
  record(stage+'-committed')
 }
 ck(setupClicks===18,'setup')
 await wait('setup',v=>v.paneCount===16&&v.activeCount===1&&v.activeIndex===15)
 ck(await E('window.__folderProof.seal()'),'setup');await f.verify();record('synthetic-tabs')
 await until('folder-readers',()=>E('window.__folderReaders ? true : ('+bindReaders+')('+JSON.stringify(f.starts)+')'),20000)
 await clean();record('reader-map')
 await host.click(trigger)
 const options=['All folders',...f.folders],wrongRows=(v,i,n)=>v.dialog&&v.mode==='tab'&&v.folder===options[i]&&v.results.length===n&&v.results.every(r=>r.paths.includes(f.folders[i-1]))
 await wait('wrong',v=>v.dialog&&v.folder==='All folders'&&v.results.length===16&&equal(v.options,options));await clean()
 // Same basename App and child are distinct in tab-label mode, without touching buffers.
 await select(folder,3);await wait('wrong',v=>wrongRows(v,3,11));await clean()
 await select(folder,2);await wait('wrong',v=>wrongRows(v,2,1));await clean()
 await select(folder,0);await wait('wrong',v=>v.folder==='All folders'&&v.results.length===16);await clean()
 await select(mode,1);await wait('global',v=>v.mode==='output'&&v.results.length===0)
 await host.click(input);await host.text(needle);await wait('global',v=>v.query===needle&&v.results.length===0);await clean()
 await host.click(check);append(ids.slice(4).reverse());await wait('global',v=>v.status===status(0,12,4)&&v.results.length===0&&v.activeIndex===15);await clean();record('global-check')
 await select(folder,3);await wait('wrong',v=>v.folder===options[3]&&v.query===needle&&v.results.length===0&&v.status==='');await clean()
 await host.click(check);append(ids.slice(5).reverse());await wait('wrong',v=>v.status===status(0,11,0)&&v.results.length===0);await clean()
 await select(folder,2);await wait('wrong',v=>v.folder===options[2]&&v.query===needle&&v.status==='');await clean()
 await host.click(check);append([ids[4]]);await wait('wrong',v=>v.status===status(0,1,0)&&v.results.length===0);await clean();record('wrong-folder-checks')
 await select(folder,1);await wait('alpha',v=>v.folder===options[1]&&v.query===needle&&v.status==='');await clean()
 await select(stateSel,2);await wait('filter',v=>v.state==='exited'&&v.folder===options[1]&&v.query===needle&&v.results.length===0&&v.status==='No matching open tabs'&&v.checkDisabled===true);await clean()
 await select(stateSel,1);await wait('filter',v=>v.state==='running'&&v.folder===options[1]&&v.query===needle&&v.results.length===0&&v.status===''&&v.checkDisabled===false);await clean()
 const alpha=v=>v.dialog&&v.folder===options[1]&&v.state==='running'&&v.query===needle&&v.activeIndex===15&&v.results.length===1&&v.results[0].paths.includes(f.folders[0])&&!v.results[0].text.includes(needle)&&v.status===status(1,4,0)
 await focus(input);ck(await E('window.__folderProof.armKey("search")'),'held-choice');append(ids.slice(0,4).reverse())
 await host.holdEnter(async()=>keyProgress(await ipc(),'search',false)&&alpha(await state())&&expectedReadTrace(await reads(),expected))
 await until('folder-held-keyup',async()=>keyProgress(await ipc(),'search',true)&&alpha(await state())&&expectedReadTrace(await reads(),expected),5000)
 ck(await E('window.__folderProof.stopKey()'),'held-choice');await clean();record('alpha-check')
 await focus(result);let v=await state();ck(alpha(v)&&v.results[0].focused&&v.results[0].visible,'focus')
 ck(await E('window.__folderProof.armKey("choice")'),'held-choice')
 // The result is not selected and not re-read while the physical Enter is held.
 await host.holdEnter(async()=>{
  const t=await ipc(),p=await state()
  ck(alpha(p)&&p.results[0].focused&&p.results[0].visible&&expectedReadTrace(await reads(),expected),'held-choice')
  return keyProgress(t,'choice',false)
 })
 // Actual keyup is captured before React closes the picker and rechecks the chosen original reader.
 append([target])
 await until('folder-held-keyup',async()=>{const t=await ipc();return keyProgress(t,'choice',true)&&(await state()).dialog===false&&expectedReadTrace(await reads(),expected)},5000)
 ck(await E('window.__folderProof.stopKey()'),'held-choice')
 await wait('identity',v=>!v.dialog&&v.activeCount===1&&v.activeIndex===1&&v.activeSurface)
 ck(await E('window.__folderReaders.selected()'),'identity');await clean();record('held-choice')
 // Native terminal Find exercises the selected live xterm buffer. WebGL may
 // not expose DOM glyph text; require visible surface plus same live buffer and
 // actual Find match. Where actual DOM rows carry text, verify the needle too.
 await host.click(find);await host.click(findInput);await host.text(needle);await host.key('Enter')
 await until('folder-find',()=>E('document.querySelector(".terminal-pane.is-active .terminal-buffer-find input")?.value==='+JSON.stringify(needle)+' && document.querySelector(".terminal-pane.is-active .terminal-buffer-find-status [role=status]")?.textContent==="Match selected."'))
 v=await state();ck(v.activeIndex===1&&v.activeSurface&&await E('window.__folderReaders.selected()'),'find')
 const renderer=v.glyphVisible&&v.domText?.includes('SYNTHETIC '+target)&&v.domText.includes(needle)?'dom':!windows&&!v.domTargetPresent&&v.drawingVisible?'canvas-find':null
 ck(renderer!==null,'find')
 await clean();record('native-buffer-find')
 // Only after every original UI assertion is complete, prove both actual native
 // fallback paths. This deliberately latches the document; no further UI setup.
 ck(await E('('+aclChallenge+')(' + JSON.stringify('fallback') + ')'),'acl-fallback')
 await until('folder-acl-fallback',()=>E('window.__folderAclChallenge?.mode==="fallback" && window.__folderAclChallenge.status==="passed"'),10000)
 const finalIpc=await ipc();ck(finalIpc.installed===true&&finalIpc.bad===1&&validIpc({...finalIpc,bad:0})&&expectedReadTrace(await reads(),expected),'acl-fallback')
 await f.verify();record('native-acl-fallback')
 return {renderEvidence:renderer,domGlyphVerified:renderer==='dom',witnessBackendAcl:true,nativeAclCustomDenied:true,nativeAclFallbackDenied:true,nativeAclLatchedDenied:true,nativeAclForbiddenProbeRequests:4,linuxSetupVisibleNativeClicks:18,syntheticLaunches:16,syntheticAttachments:16,realPtyStarts:0,actualXtermReaders:16,exactLiveReaderIds:true,
 globalChecked:12,globalOmitted:4,globalMatches:0,betaChecked:11,betaMatches:0,childChecked:1,childMatches:0,
 alphaChecked:4,alphaOmitted:0,alphaMatches:1,filterIntersection:true,implicitReaderCalls:0,
 heldSearchSingleCheck:true,heldResultNoReadOrSelectionUntilKeyup:true,releaseRecheck:1,exactSelectedTerminal:true,
 visibleResultFocus:true,liveBufferFind:true,visibleXtermSurface:true,wrongFolderAndSameNameDistinct:true,
 searchRouteUnexpectedTerminalOrSessionRequests:0,settingsHistoryUnchanged:true}
}
