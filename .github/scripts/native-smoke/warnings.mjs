import {axFailure} from './warnings-ax.mjs'
import {focusGeometry,pngPixels,outlinePainted} from './warnings-focus.mjs'
import { lstat, readFile, readdir, realpath, rename,writeFile,mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join,basename } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { until,windows,ps } from './host.mjs'
const badjson='{"type":"message"}\n', msg='Не найден распознаваемый заголовок сессии'
const ck=(b,c)=>{if(!b)throw Error('warnings-'+c)}
const nfile=i=>'w'+String(i).padStart(3,'0')+'.jsonl'
export const mark='# isolated synthetic steering contract\n'
const snap=async(p)=>{
 const s=await lstat(p,{bigint:true});ck(s.isFile()&&(await realpath(p)).toLowerCase()===p.toLowerCase(),'file')
 return [s.dev,s.ino,s.size,s.mtimeNs,createHash('sha256').update(await readFile(p)).digest('hex')].join(':')
}
export async function makeWarningFiles(root,settings){
 const dir=join(root,'sessions'),parking=join(root,'parked'),live=new Set(),stamps=new Map(),normal=new Map()
 await mkdir(parking,{mode:0o700});const normalNames=await readdir(dir);ck(normalNames.length===2,'normal-fixture')
 for(const n of normalNames)normal.set(n,await snap(join(dir,n)))
 for(let i=0;i<505;i++){
  const n=nfile(i),p=join(dir,n);await writeFile(p,badjson,{flag:'wx'});live.add(n);stamps.set(n,await snap(p))
 }
 const set=await snap(settings),cfg=await snap(join(root,'agent/config.yml'))
 return {
  live,dir,
  async move(n,out=true){
   ck(stamps.has(n)&&live.has(n)===out,'move-owner')
   const a=join(out?dir:parking,n),b=join(out?parking:dir,n)
   ck(await snap(a)===stamps.get(n),'move-stamp')
   try{await lstat(b);throw Error('warnings-move-existing')}catch(e){if(e.code!=='ENOENT')throw e}
   await rename(a,b);out?live.delete(n):live.add(n)
  },
  async verify(){
   ck(equal((await readdir(dir)).sort(),[...normal.keys(),...live].sort())&&equal((await readdir(parking)).sort(),[...stamps.keys()].filter(n=>!live.has(n)).sort()),'history-shape')
   for(const [n,s] of normal)ck(await snap(join(dir,n))===s,'regular-history')
   for(const [n,s] of stamps)ck(await snap(join(live.has(n)?dir:parking,n))===s,'fixture-bytes')
   ck(await snap(settings)===set&&await snap(join(root,'agent/config.yml'))===cfg,'settings')
   const log=await readFile(join(root,'receipt.log'),'utf8')
   ck(!log.includes('unexpected')&&!log.split('\n').some(x=>x.startsWith('set ')||x.startsWith('reset ')),'metadata-only')
  }
 }
}
// Runs in the native page after first committed bootstrap. No keys/headers or
// response bodies are recorded. The proof binary separately omits opener capability.
export function observe(expectedDir){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='warning-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__warningReceipt)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),shown=[],keys=[],events=[]
 let bad=0,boots=0,done=0,started=0,seen=0,telemetry=0,armed=false,reorderUsed=0,scan=null,originalButton=null
 const refused=()=>Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))
 const fail=()=>{bad++;return refused()}
 const refreshSelector='.topbar button[title="Refresh list"]'
 const busy=()=>{const el=document.querySelector(refreshSelector);return !!el&&el.disabled&&el.classList.contains('is-spinning')}
 const idle=()=>{const el=document.querySelector(refreshSelector);return !!el&&!el.disabled&&!el.classList.contains('is-spinning')}
 const scanState=()=>{
   if(!scan)return
   if(busy())scan.busy=true
   // Only after application consumption, a previously observed busy commit,
   // one actual release, and actual subsequent idle commit. Even if a stale
   // row array has the same length, it cannot complete against held headers.
   if(scan.consumed&&scan.busy&&scan.released&&idle())scan.committed=true
 }
 const observer=new MutationObserver(scanState)
 observer.observe(document.documentElement,{subtree:true,attributes:true,childList:true})
 const exactRows=()=>{
  if(!scan?.committed||!Array.isArray(scan.rows))return false
  const d=document.querySelector('.app-session-warnings'),trigger=d?.querySelector('.app-warning-toggle'),n=scan.rows.length
  if(!n)return !d
  if(!d||!trigger||trigger.innerText!=='Some history could not be read: '+n)return false
  const rows=[...d.querySelectorAll('li')]
  return trigger.getAttribute('aria-expanded')==='true'?JSON.stringify(rows.map(r=>[r.querySelector('strong')?.textContent,r.querySelector('.app-notice-text span')?.textContent]))===JSON.stringify(scan.rows):rows.length===0
 }
 window.__warningOrder=Object.freeze({
   arm(){if(armed||!idle()||scan&&!scan.committed)return false;armed=true;return true},
   held(){scanState();return !!scan&&scan.reading&&scan.busy&&!scan.released&&!scan.consumed},
   release(p=null){scanState();if(!scan?.reading||!scan.busy||scan.released||!busy()||!!p!==scan.reorder)return false
     if(p!==null){
       if(!document.hasFocus()||!document.activeElement?.matches('.app-session-warnings li button')||
         document.activeElement.closest('li').querySelector('strong').textContent!==p)return false
       originalButton=document.activeElement
     }
     scan.released=true;scan.proceed(p);return true},
   same(){return originalButton!==null&&document.activeElement===originalButton&&originalButton.isConnected}
 })
 const always=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 document.addEventListener('keydown',e=>{if(e.target.matches('.app-session-warnings button')&&[' ','Enter','Tab'].includes(e.key)){if(!e.isTrusted||!document.hasFocus())bad++;if(keys.length<24)keys.push(e.key);else bad++}},true)
 document.addEventListener('click',e=>{const b=e.target.closest('.app-session-warnings li button')
 if(b){if(!e.isTrusted||!document.hasFocus())bad++;if(events.length<3)events.push(b.closest('li').querySelector('strong').textContent);else bad++}},true)
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(cmd.startsWith('plugin:opener|')){
    try{
      const opt=a[1];if(cmd!=='plugin:opener|reveal_item_in_dir'||typeof opt.body!=='string')throw 1
      const x=JSON.parse(opt.body);if(Object.keys(x).join()!=='paths'||!Array.isArray(x.paths)||x.paths.length!==1||typeof x.paths[0]!=='string')throw 1
      const p=x.paths[0],name=p.slice(expectedDir.length);if(!p.startsWith(expectedDir)||!/^w\d{3}\.jsonl$/.test(name)||shown.length>=2)throw 1
      shown.push(p);return Promise.resolve(new Response('null',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'ok'}}))
    }catch{return fail()}
  }
  if(cmd!=='bootstrap'&&!always.has(cmd))return fail()
  if(cmd==='bootstrap'&&scan&&!scan.committed)return fail()
  started++;if(cmd==='sample_resource_health'||cmd==='plugin:window|set_progress_bar')telemetry++
  let p
  try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{return fail()}
  if(cmd==='bootstrap'){
   boots++;const current=scan={busy:false,headers:false,reading:false,released:false,consumed:false,committed:false,rows:null,reorder:armed}
   if(armed){armed=false;reorderUsed++}
   scanState()
   p=p.then(async resp=>{
     if(resp.headers.get('Tauri-Response')!=='ok'||(resp.headers.get('content-type')||'').split(',')[0]!=='application/json')return fail()
     const data=await resp.json(),rows=data.sessionWarnings
     if(!Array.isArray(rows)||rows.length>505||new Set(rows.map(r=>r.path)).size!==rows.length||
       rows.some(r=>typeof r.path!=='string'||!r.path.startsWith(expectedDir)||!/^w\d{3}\.jsonl$/.test(r.path.slice(expectedDir.length))||
       r.message!=='Не найден распознаваемый заголовок сессии'))return fail()
     if(current.reorder&&rows.length!==505)return fail()
     // Pass an ordinary JSON response with controlled reader completion.
     // Tauri 2 custom-protocol IPC uses response.json(), then runCallback.
     // The old UI remains observable after headers but until release().
     const body=new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})
     current.headers=true
     const json=body.json.bind(body)
     const gate=new Promise(ok=>{current.proceed=ok})
     body.json=async()=>{
       if(current.reading){bad++;return {}}
       current.reading=true;scanState()
       const parsed=await json(),path=await gate
       if(path!==null){
         const i=parsed.sessionWarnings.findIndex(r=>r.path===path)
         if(i<0||i===parsed.sessionWarnings.length-1){bad++;return {}}
         parsed.sessionWarnings.push(...parsed.sessionWarnings.splice(i,1))
       }
       current.rows=parsed.sessionWarnings.map(r=>[r.path,r.message]);current.consumed=true;done++
       return parsed
     }
     return body
   })
  }
  return p.then(r=>{seen++;return r},()=>{seen++;return fail()})
 }
 window.console.warn=guard;window.fetch=intercepted
 window.__warningReceipt=()=>({installed:window.fetch===intercepted&&window.console.warn===guard,boots,done,committed:!!scan?.committed,matchingCommit:exactRows(),headers:!!scan?.headers,reading:!!scan?.reading,busy:!!scan?.busy,released:!!scan?.released,consumed:!!scan?.consumed,shown:[...shown],keys:[...keys],events:[...events],bad,started,seen,telemetry,reorderUsed})
 return window.__warningReceipt().installed
}
export function readSurface(){
 const d=document.querySelector('.app-session-warnings'),s=d?.querySelector('.app-warning-toggle'),
 panel=s?.nextElementSibling,list=panel?.querySelectorAll('li'),active=document.activeElement,box=d?.closest('.app-notices')
 const isOpen=s?.getAttribute('aria-expanded')==='true'
 const ids=new Map();for(const e of document.querySelectorAll('[id]'))ids.set(e.id,(ids.get(e.id)??0)+1)
 const unique=id=>typeof id==='string'&&id.length>0&&ids.get(id)===1
 const disclosure=!d||!!(d.getAttribute('role')==='group'&&d.children.length===2&&d.firstElementChild===s&&
  s instanceof HTMLButtonElement&&s.type==='button'&&s.tabIndex>=0&&unique(s.id)&&d.getAttribute('aria-labelledby')===s.id&&
  panel instanceof HTMLDivElement&&unique(panel.id)&&s.getAttribute('aria-controls')===panel.id&&
  ['true','false'].includes(s.getAttribute('aria-expanded'))&&panel.hidden!==isOpen&&
  (isOpen?panel.querySelectorAll('ul[role="list"]').length===1:panel.childElementCount===0&&panel.textContent===''))
 const style=e=>{if(!e||!e.getClientRects().length)return false;for(let n=e;n;n=n.parentElement){const v=getComputedStyle(n);if(v.visibility!=='visible'||v.display==='none'||Number(v.opacity)===0||n.hidden||n.inert||n.getAttribute('aria-hidden')==='true')return false}
  const v=getComputedStyle(e),clear=x=>x==='transparent'||/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(x);return !clear(v.color)&&!clear(v.getPropertyValue('-webkit-text-fill-color'))}
 function inView(e){
  if(!style(e)||!box)return false
  const b=e.getBoundingClientRect(),c=box.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=Math.max(0,c.top)-1&&b.bottom<=Math.min(innerHeight,c.bottom)+1&&e.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))
 }
 const rows=list?[...list].map(l=>{const a=l.querySelector('strong'),m=l.querySelector('.app-notice-text span'),b=l.querySelector('button')
  if(l.getAttribute('role')!=='listitem'||l.parentElement?.getAttribute('role')!=='list'||!style(a)||!style(m)||!style(b)||b.disabled||b.tabIndex<0||b.innerText.trim()!=='Show in explorer'||
    !unique(a.id)||!unique(m.id)||a.id===m.id||l.getAttribute('aria-labelledby')!==a.id+' '+m.id||b.getAttribute('aria-describedby')!==a.id+' '+m.id)return null
  return [a.textContent,m.textContent]}):[]
 const clean=(!d||disclosure&&!isOpen&&panel.hidden&&panel.childElementCount===0&&panel.textContent==='')&&
 !/(?:w\d{3}\.jsonl|Не найден распознаваемый заголовок сессии)/.test(document.body.textContent)
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready')&&!document.querySelector('.xterm,.terminal-tab'),
 railCollapsed:!!document.querySelector('.workbench.rail-collapsed'),mainFocusedVisible:active?.id==='workspace-main'&&style(active)&&(()=>{const b=active.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&active.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))})(),
 count:document.querySelectorAll('.app-session-warnings').length,disclosure,open:isOpen,label:s?.innerText??null,
 triggerVisible:inView(s),closedClean:clean,rows,sel:active===s?'trigger':active?.matches('.app-warning-actions button')?'retry':active?.id==='workspace-main'?'main':active?.closest('.app-session-warnings li')?.querySelector('strong')?.textContent??'other',focusedVisible:inView(active),
 scroll:box?.scrollTop??0}
}
export function shape(s,live,dir,open){
 if(!s?.shell||!s.railCollapsed||!s.disclosure||s.count!==(live.size?1:0)||s.open!==open||s.label!==(live.size?'Some history could not be read: '+live.size:null))return false
 if(!open)return s.closedClean&&s.rows.length===0&&(!live.size||s.triggerVisible)
 if(s.rows.length!==live.size||!s.rows.every(a=>Array.isArray(a)&&a.length===2&&a[1]===msg))return false
 return equal(s.rows.map(a=>a[0]).sort(),[...live].map(n=>join(dir,n)).sort())
}
export const traceOK=(t,num)=>t?.installed===true&&t.bad===0&&t.boots===num&&t.done===num&&(num===0||t.committed===true&&t.matchingCommit===true&&t.consumed===true&&t.released===true&&t.busy===true)
const q=s=>'document.querySelector('+JSON.stringify(s)+')'
export async function exercise(host,exe,f,record){
 const S='.app-session-warnings .app-warning-toggle',R='.app-warning-actions button',B='.topbar button[title="Refresh list"]',row=i=>'.app-session-warnings li:nth-child('+i+') button'
 const E=s=>host.evaluate(s),state=()=>E('('+readSurface+')()'),trace=()=>E('window.__warningReceipt()')
 const paint=async()=>{await E('(()=>{window.__warningFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__warningFrames=2));return true})()');await until('warnings-paint',()=>E('window.__warningFrames===2'))}
 const view=async(open,sel)=>until('warnings-view',async()=>{const v=await state();return shape(v,f.live,f.dir,open)&&(!sel||v.sel===sel)&&v},30000)
 const focus=async(selector)=>{ck(await E('(()=>{const e='+q(selector)+';if(!e)return false;e.focus();return document.hasFocus()&&document.activeElement===e})()'),'focus');await paint()}
 let scans=0
 const tr=async()=>{const v=await trace();ck(traceOK(v,scans),'transport');return v}
 const hold=async()=>{
   scans++
   await until('warnings-scan-held',()=>E('window.__warningOrder.held()'),30000)
   const t=await trace()
   ck(t.bad===0&&t.boots===scans&&t.headers&&t.reading&&t.busy&&!t.released&&!t.consumed&&!t.committed&&
     t.done===scans-1&&!traceOK(t,scans),'adversarial-held-body')
 }
 const release=async(path=null)=>{
   ck(await E('window.__warningOrder.release('+JSON.stringify(path)+')'),'scan-release')
   await until('warnings-rescan',async()=>traceOK(await trace(),scans),30000);await paint();await tr()
 }
 const refresh=async(kind)=>{
  const before=await state()
  if(kind==='key') await host.key('Enter');else if(kind==='pointer') await host.click(B);else {
   ck(await E('(()=>{const e='+q(B)+';if(!e||e.disabled)return false;e.click();return true})()'),'refresh-button')
  }
  await hold()
  const pending=await state()
  ck(pending.open===before.open&&pending.label===before.label&&equal(pending.rows,before.rows),'held-old-snapshot')
  await release()
 }
 await foreground(host,exe);await host.resize(1200,820)
 await view(false);await paint()
 ck(await E('('+observe+')('+JSON.stringify(join(f.dir,'x').slice(0,-1))+')'),'observer')
 await f.verify();record('collapsed')
 const ax=async(n,open)=>{
  ck(f.live.size===n,'ax-count')
  const phase=open?'opened-five':n===505?'closed-many':'closed-five'
  try{await until('warnings-accessibility',()=>host.ax([...f.live].map(x=>join(f.dir,x)),open),20000)}
  catch(e){throw Error(axFailure(phase,host.axStage?.())??'warnings-accessibility')}
 }
 await ax(505,false)
 const focusInk=async(phase,sel)=>until('warnings-focus-ink-'+phase,async()=>{
   await paint();const before=await state(),g=await E('('+focusGeometry+')()');if(!g||before.sel!==sel||!before.focusedVisible)return false
   const bytes=await host.screenshot(),after=await E('('+focusGeometry+')()'),last=await state()
   return last.sel===sel&&last.focusedVisible&&equal(g,after)&&outlinePainted(g,pngPixels(bytes))
 },15000)
 // The programmatic focus is test positioning on the preceding control only.
 // The target itself receives focus through a trusted native keyboard Tab.
 const tabTo=async(i,sel,phase)=>{
  ck(i>=2,'keyboard-row')
  await focus(row(i-1));const prev=await trace();ck(prev.bad===0,'keyboard-row-transport')
  await host.key('Tab');const v=await view(true,sel),after=await trace();ck(after.bad===0,'keyboard-row-transport')
  ck(after.keys.length===prev.keys.length+1&&after.keys.at(-1)==='Tab'&&v.focusedVisible,'keyboard-row')
  await focusInk(phase,sel);return v
 }
 const keyboard=async(key,open)=>{const a=await tr();await host.key(key);const v=await view(open,'trigger');await paint();const b=await tr()
  ck(b.started-b.telemetry===a.started-a.telemetry&&b.shown.length===a.shown.length&&b.keys.at(-1)===(key==='Space'?' ':key),'toggle-read')
  await focusInk('trigger-toggle','trigger');return v
 }
 await focus(S);let full=await keyboard('Enter',true)
 const first=full.rows[0][0],last=full.rows.at(-1)[0],focused=full.rows[48][0],oldFirst=basename(first)
 await host.key('Tab');await view(true,'retry');await focusInk('retry-tab','retry')
 // Independent UI gestures reach both ends; only exact requested paths are recorded.
 await host.key('Tab');await view(true,first);await focusInk('first-tab',first);await host.key('Enter');await host.click(row(505))
 const ev=await tr();ck(equal(ev.shown,[first,last])&&equal(ev.events,[first,last]),'reveal-receipts')
 record('opened-and-revealed')
 const old=await tabTo(49,focused,'deep-tab');ck(old.scroll>0&&old.focusedVisible,'scrolled')
 await refresh('while-reading');const stable=await view(true,focused)
 ck(equal(stable.rows,old.rows)&&stable.focusedVisible&&Math.abs(stable.scroll-old.scroll)<=1,'ordinary-refresh-scroll')
 // The reader can scroll away from its keyboard focus. Preserve this deliberate
 // position on a byte-for-byte identical warning refresh. Scroll only test setup;
 // neither this step nor the check injects a keyboard event or relocates focus.
 ck(await E('(()=>{const box=document.querySelector(".app-notices");box.scrollTo({top:0,behavior:"instant"});return true})()'),'read-position')
 await paint();const away=await view(true,focused);ck(!away.focusedVisible&&away.scroll===0,'read-away-precondition')
 await refresh('while-reading');const kept=await view(true,focused);ck(equal(kept.rows,away.rows)&&!kept.focusedVisible&&Math.abs(kept.scroll-away.scroll)<=1,'read-away-reset')
 // Deterministic delayed-response repro, never assumes filesystem iteration order.
 ck(await E('window.__warningOrder.arm()'),'order-arm')
 await focus(R);await host.key('Enter');await hold()
 const oldOrder=await tabTo(49,focused,'reorder-tab');ck(oldOrder.focusedVisible,'order-before')
 await release(focused)
 const ordered=await view(true,focused);ck(ordered.rows.at(-1)[0]===focused&&ordered.focusedVisible&&
   await E('window.__warningOrder.same()')&&ordered.scroll>oldOrder.scroll,'order-focus-visible')
 await focusInk('reordered',focused);record('delayed-reorder')
 await refresh('while-reading');await view(true,focused)
 await f.move(oldFirst);await refresh('while-reading')
 const shifted=await view(true,focused);ck(shifted.focusedVisible&&shifted.rows.findIndex(a=>a[0]===focused)!==48,'shifted-identity');await focusInk('shifted',focused);record('shifted-focus')
 await f.move(oldFirst,false);await refresh('while-reading');full=await view(true,focused)
 const doomed=full.rows.at(-1)[0],deep=await tabTo(505,doomed,'last-tab')
 ck(deep.scroll>0&&!deep.triggerVisible&&deep.focusedVisible,'removal-precondition')
 await f.move(basename(doomed));await refresh('while-reading');const repaired=await view(true,'trigger')
 ck(repaired.focusedVisible&&repaired.triggerVisible,'removed-visible-trigger');await focusInk('removed-trigger','trigger');record('refresh-focus')
 const rest=[...f.live];for(const n of rest.slice(5))await f.move(n)
 await focus(R);await refresh('key');const few=await view(true,'retry');ck(few.rows.length===5&&few.focusedVisible,'retry-focus');await focusInk('retry-after-refresh','retry');await ax(5,true)
 await focus(S);await keyboard('Space',false);await ax(5,false);await keyboard('Space',true)
 for(const n of [...f.live])await f.move(n)
 await focus(R);await refresh('key');const main=await view(false,'main');ck(main.mainFocusedVisible,'main-visible-focus');await f.verify()
 const left=(await tr());ck(equal(left.events,[first,last])&&equal(left.shown,[first,last]),'unexpected-reveal')
 await f.move('w000.jsonl',false);await refresh('pointer');await view(false)
 await f.move('w000.jsonl');await refresh('pointer');await view(false);await f.verify()
 record('finished-ui')
 return {nativeScanner:true,paintedKeyboardFocus:true,paintedWarningRecoveryFocus:['reordered','shifted','removed-trigger','retry-after-refresh'],mainFallbackFocusAndGeometry:true,collapsedRailFixture:true,scopedAccessibleDisclosure:true,ownedHiddenPanel:true,explicitAriaRowDescriptions:true,bodyAndBusyCommitBarrier:true,heldHeadersCannotPass:true,oneDelayedSyntheticOrder:true,sameVisibleNodeAfterReorder:true,malformedFileCounts:[505,504,505,504,5,0,1,0],unopenedWarningRows:0,openedPathsAndMessages:505,
 accessibleClosedWarningRows:0,accessibleFivePositive:5,revealReceipts:2,openerLaunched:false,retryAndMainFocus:true,
 retainedAfterShift:true,visibleTriggerAfterRemoval:true,ordinaryScrollUnchanged:true,bootstrapAfterInitial:scans,
 settingsAndHistoryUnchanged:true,localProofCapability:'opener-removed'}
}
const literal=s=>"'"+s.replaceAll("'","''")+"'"
async function foreground(host,exe){
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Clock593 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Clock593.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { [void][Clock593.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('warnings-foreground')
    }
  }
}
