import {lstat,readFile,readdir,realpath} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('catalog-'+c)}
export const mark='# isolated synthetic settings search contract\n'
// Cold default ModelCatalogState runs JSON config, then a clean models refresh, then text config.
export const initialAudit='list\nmodel-refresh\ntext\n'
export const auditMatches=(log,loaded)=>log===(loaded?initialAudit:'')
const hash=b=>createHash('sha256').update(b).digest('hex')
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
async function file(path){
 const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture-file')
 return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')
}
export async function makeFixture(root,settings){
 const workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log')
 const st=await file(settings),config=await file(cfg)
 async function verify(loaded=false){
  ck(equal(await file(settings),st)&&equal(await file(cfg),config),'settings')
  ck(equal(await readdir(sessions),[])&&equal(await readdir(workspace),['.omp'])&&equal(await readdir(join(workspace,'.omp')),['agents'])&&!(await readdir(join(workspace,'.omp','agents'))).length,'history')
  ck(equal(await readdir(agent),['config.yml']),'agent-shape')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=64&&same(await realpath(log),log),'audit-file')
  ck(auditMatches(await readFile(log,'utf8'),loaded),'initial-only-config-reads')
 }
 return {verify,loaded:()=>verify(true)}
}
// Start only after the actual Rust config has loaded into the displayed Settings.
// Intercept later IPC before dispatch, including all config/save/refresh/PTy routes.
// Refusal is a Tauri error response, not rejected fetch/postMessage fallback.
export function observe(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='catalog-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__catalogProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),keys=[]
 let bad=0
 const fail=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 let capture=false
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(!capture||e.key!=='Enter')return
  const p=document.querySelector('[aria-labelledby="settings-title"]'),q=p?.querySelector('.settings-jump [role=searchbox]')
  const target=e.target===q?'search':e.target?.getAttribute?.('data-operation-destination')??'other'
  if(!e.isTrusted||!document.hasFocus()||keys.length>=128)bad++
  else keys.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',target,section:p?.querySelector('[role=tabpanel]')?.id??null,focused:document.activeElement===e.target,query:q?.value??null})
 },true)
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(!safe.has(cmd))return fail()
  try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>fail())}catch{return fail()}
 }
 window.fetch=intercepted;window.console.warn=guard
 window.__catalogProof=Object.freeze({
  arm(){if(capture||bad)return false;keys.length=0;capture=true;return true},
  stop(){if(!capture||bad)return false;capture=false;return true},
  read(){return {installed:window.fetch===intercepted&&window.console.warn===guard,bad,keys:[...keys],capture}}
 })
 return true
}
export function trustedHold(t,target,section,query){
 const k=t?.keys
 return t?.installed===true&&t.bad===0&&Array.isArray(k)&&k.length>=3&&k[0].kind==='down'&&k.at(-1).kind==='up'&&
  k.slice(1,-1).every(x=>x.kind==='repeat')&&k.every(x=>x.target===target&&x.section===section&&x.query===query&&x.focused)
}
export function surface(){
 const p=document.querySelector('[aria-labelledby="settings-title"]'),q=p?.querySelector('.settings-jump [role=searchbox]'),rs=p?.querySelector('.settings-jump-results'),scroll=p?.querySelector('.settings-scroll')
 const ink=e=>{if(!e||!e.getClientRects().length)return false;for(let v=e;v;v=v.parentElement){const s=getComputedStyle(v);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)===0)return false}const c=getComputedStyle(e);return c.color!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\)/.test(c.color)}
 const visible=e=>{if(!ink(e)||e.disabled)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
 const readField=key=>{
  const e=document.getElementById('operation-'+key),label=p?.querySelector('label[for="operation-'+key+'"]'),r=e?.closest('.settings-operation-row')
  return e?{value:e.value,focused:document.activeElement===e,visible:visible(e),disabled:e.disabled,label:ink(label)?label.textContent:null,
   modified:r?.classList.contains('is-modified'),effective:r?.querySelector('.settings-operation-effective')?.textContent??null}:null
 }
 const filters=p?.querySelector('.settings-operation-filters')
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready')&&!document.querySelector('.xterm,.terminal-tab'),panel:!!p,
  section:p?.querySelector('[role=tabpanel]')?.id??null,loading:!!p?.querySelector('.settings-loading-banner'),query:q?.value??null,
  queryFocus:document.activeElement===q,results:[...(rs?.querySelectorAll('button')??[])].map(b=>({id:b.dataset.operationDestination??null,text:ink(b)?b.innerText.trim():null,focus:document.activeElement===b,visible:visible(b)})),
  status:p?.querySelector('.settings-jump [role=status]')?.textContent??null,hint:[...(p?.querySelectorAll('.settings-jump-empty')??[])].filter(ink).map(e=>e.innerText.trim()),
  count:p?.querySelector('.settings-operations .settings-count')?.innerText??null,
  input:readField('input.confirmInterrupt'),number:readField('retry.maxRetries'),
  general:p?.querySelector('#omp-executable')?.value??null,
  category:filters?.querySelector('select')?.value??null,filter:filters?.querySelector('input[type=search]')?.value??null,modifiedOnly:filters?.querySelector('input[type=checkbox]')?.checked??null}
}
export const fieldOK=(f,value,label)=>!!f&&f.value===value&&f.focused&&f.visible&&!f.disabled&&f.label===label
const q=s=>'document.querySelector('+JSON.stringify(s)+')'
export async function exercise(host,exe,f,record){
 const P='[aria-labelledby="settings-title"]',search=P+' .settings-jump [role=searchbox]',first=P+' .settings-jump-results li:first-child button',op=P+' #settings-tab-operations',general=P+' #settings-tab-general',
 target='operation-input.confirmInterrupt',targetLabel='Stop a response (input.confirmInterrupt)',num='operation-retry.maxRetries',numLabel='retry.maxRetries',
 numSel='[id="'+num+'"]',filter=P+' .settings-operation-filters input[type=search]',category=P+' .settings-operation-filters select',modified=P+' .settings-operation-filters input[type=checkbox]',
 generalDraft='synthetic-unsaved.exe',initial='172933',draft='987654',gen='settings-panel-general',ops='settings-panel-operations'
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),trace=()=>E('window.__catalogProof.read()')
 const paint=async()=>{await E('(()=>{window.__catalogFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__catalogFrames=2));return true})()');await until('catalog-paint',()=>E('window.__catalogFrames===2'))}
 const wait=(tag,pred)=>until('catalog-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const clean=async()=>{await paint();const t=await trace();ck(t.installed&&t.bad===0&&!t.capture,'unexpected-io');await f.loaded()}
 const focus=async s=>{ck(await E('(()=>{const e='+q(s)+';if(!e)return false;e.focus();return document.hasFocus()&&document.activeElement===e})()'),'focus');await paint()}
 // Selection of existing text only; real driver types the replacement, not a JS value assignment.
 const replace=async(s,value)=>{await host.click(s);ck(await E('(()=>{const e='+q(s)+';if(document.activeElement!==e||typeof e.select!=="function")return false;e.select();return true})()'),'select-text');await host.text(value)}
 const find=async(value,pred)=>{await replace(search,value);return wait('search-result',v=>v.query===value&&pred(v))}
 const one=(v,id)=>v.results.length===1&&v.results[0].id===id&&v.results[0].text!==null&&v.results[0].visible
 const targetFocused=v=>v.section===ops&&v.query===''&&fieldOK(v.input,'true',targetLabel)
 const numberFocused=v=>v.section===ops&&v.query===''&&fieldOK(v.number,draft,numLabel)
 const cap=v=>v.results.length===20&&v.results[0].id===num&&v.results[0].visible&&v.results[0].text.startsWith(numLabel)&&
  v.status==='Matches: 26'&&v.hint.includes('Showing 20 of 26. Refine the query.')&&new Set(v.results.map(r=>r.id)).size===20&&v.results.slice(1).every(r=>/^operation-retry\.syntheticOption\d{2}$/.test(r.id)&&r.text!==null)
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>v.shell&&!v.panel);record('settings-home')
 await host.click('.topbar-settings');await wait('settings-surface',v=>v.panel&&v.section===gen);record('settings-opened')
 await host.click(op);await wait('loaded',v=>v.section===ops&&!v.loading&&v.count==='27'&&v.input?.value==='true'&&v.number?.value===initial);record('catalog-rendered')
 await f.loaded();record('catalog-audited');await host.click(general);await wait('general',v=>v.section===gen)
 ck(await E('('+observe+')()'),'observer');await clean();record('catalog-loaded')
 await replace(P+' #omp-executable',generalDraft);await wait('general-draft',v=>v.general===generalDraft)
 const keyQuery='INPUT.CONFIRMINTERRUPT'
 await find(keyQuery,v=>one(v,target)&&v.results[0].text.includes(targetLabel))
 const hold=async(s,expected,section,query)=>{
  await focus(s);ck(await E('window.__catalogProof.arm()'),'arm');await host.holdEnter();ck(await E('window.__catalogProof.stop()'),'stop')
  ck(trustedHold(await trace(),expected,section,query),'held-enter')
  await wait('target-focus',targetFocused);await clean()
 }
 await hold(search,'search',gen,keyQuery);record('held-enter-search')
 await find('Stop a response',v=>one(v,target)&&v.results[0].text.includes(targetLabel))
 await hold(first,target,ops,'Stop a response');record('held-enter-result')
 await find('retry.maxRetries',cap);await focus(search);await host.key('Enter')
 await wait('rank-focus',v=>v.section===ops&&v.query===''&&fieldOK(v.number,initial,numLabel))
 // Real text edit; existing value must still be shown as effective and retained on disk.
 await replace(numSel,draft)
 await wait('number-draft',v=>v.number?.value===draft&&v.number.modified&&v.number.effective?.includes(initial))
 await clean();record('rank-cap')
 for(const value of [initial,draft,generalDraft,'redactedProbeMarker','unsupportedStringMarker','recordCredentialMarker','syntheticCredentialMarker','synthetic.invalid','retry.redactedProbe','retry.remoteEndpoint','images.urls.credentials']){
  await find(value,v=>v.results.length===0&&v.status==='No matches among available settings.');await clean()
 }
 // Set category by real keyboard navigation on the select, not a DOM value change.
 await host.key('Escape');await wait('clear-search',v=>v.query==='')
 await focus(category);await host.key('Home');for(let i=0;i<3;i++)await host.key('ArrowDown')
 await wait('category',v=>v.category==='retry')
 await replace(filter,'Retry count');await host.click(modified)
 await wait('hidden-target',v=>v.category==='retry'&&v.filter==='Retry count'&&v.modifiedOnly&&v.input===null&&v.number?.value===draft)
 await find('retry.maxRetries',cap);await host.click(first)
 await wait('matching-filters',v=>numberFocused(v)&&v.category==='retry'&&v.filter==='Retry count'&&v.modifiedOnly)
 await find('input.confirmInterrupt',v=>one(v,target));await focus(first);await host.key('Space')
 await wait('adjusted-filters',v=>targetFocused(v)&&v.category==='terminal'&&v.filter==='input.confirmInterrupt'&&!v.modifiedOnly)
 await find('retry.maxRetries',cap);await host.click(first)
 await wait('draft-retained',v=>numberFocused(v)&&v.number.modified&&v.number.effective?.includes(initial))
 await host.click(general);await wait('general-retained',v=>v.section===gen&&v.general===generalDraft)
 await clean();record('filters-and-drafts')
 return {actualRustCatalog:true,syntheticSupportedScalarCount:27,initialConfigLists:1,initialModelRefreshes:1,initialConfigTextLists:1,
  dottedKeyFocus:true,englishLocalizedLabel:true,trustedHeldEnterSearch:true,trustedHeldEnterResult:true,exactRankAndCap:true,matchingFiltersPreserved:true,hidingFiltersAdjusted:true,spaceAndMouse:true,
  currentAndDraftValuesNotIndexed:true,unsupportedAndRedactedNotIndexed:true,generalAndOperationDraftsPreserved:true,newConfigReads:0,configWrites:0,settingsWrites:0,ptyStarted:0,settingsHistoryUnchanged:true}
}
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('catalog-foreground')}
}
