import {lstat,readFile,readdir,realpath,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('usage-'+c)}
export const mark='# isolated synthetic usage age contract\n'
const hash=b=>createHash('sha256').update(b).digest('hex')
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const names=['fresh','old','missing','invalid','future','unreported']
export function accountId(name){
 let h=0xcbf29ce484222325n
 for(const b of Buffer.from('openai-codex\0accountId:'+name)){h^=BigInt(b);h=BigInt.asUintN(64,h*0x100000001b3n)}
 return 'usage-'+h.toString(16).padStart(16,'0')
}
export const accountIds=Object.fromEntries(names.map(n=>[n,accountId(n)]))
const fetched=(name,base,phase,report)=>({fresh:base-30000,old:phase<2?base-3600000:report-30000,missing:null,invalid:8640000000000001,future:base+3600000,unreported:null})[name]
export function expected(base,phase,report){
 return {report,phase,accounts:names.map(name=>({name,id:accountIds[name],provider:'openai-codex',label:name.slice(0,2)+'* · '+accountIds[name].slice(6,14),fetchedAt:fetched(name,base,phase,report),
  reporting:name!=='unreported',configured:true,credentialType:'oauth',status:name==='unreported'?'unknown':'limited',routingEligible:name!=='unreported',routingEvidence:name==='unreported'?'unknown':'usage',
  routes:name==='unreported'?[]:[{id:'counter:openai',label:'OpenAI',status:'limited',routingEligible:true}],
  limits:name==='unreported'?[]:[{id:'openai-codex:chat:5h',label:'ChatGPT',status:'warning',usedPercent:82,windowLabel:'5h',resetsAt:null}]}))}
}
// Both commands execute concurrently within joined Rust threads. No other order/extra command admitted.
export function auditMatches(log,phase){
 if(phase===-1)return log===''
 if(![-1,0,1,2].includes(phase)||typeof log!=='string'||!log.endsWith('\n'))return false
 const a=log.slice(0,-1).split('\n');let i=0
 for(let k=0;k<=phase;k++){
  if(k>0&&a[i++]!=='invalidate')return false
  if(a[i++]!=='list')return false
  const pair=a.slice(i,i+2).sort();i+=2
  if(pair.join(',')!=='model-refresh,usage-'+k||a[i++]!=='text')return false
 }
 return i===a.length
}
async function file(path){
 const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture')
 return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')
}
export async function makeFixture(root,settings){
 const workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log'),wire=join(root,'fixture-usage')
 const st=await file(settings),config=await file(cfg),base=Date.now()-2000
 let phase=0,report=base
 const bytes=()=>base+'\n'+phase+'\n'+report+'\n'
 await writeFile(wire,bytes(),{flag:'wx'})
 let stamp=await file(wire)
 async function verify(auditPhase){
  ck(await file(settings)===st&&await file(cfg)===config,'settings')
  ck(equal(await readdir(sessions),[])&&equal(await readdir(workspace),['.omp'])&&equal(await readdir(join(workspace,'.omp')),['agents'])&&!(await readdir(join(workspace,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'history')
  ck(await file(wire)===stamp&&(await readFile(wire,'utf8'))===bytes(),'fixture')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=512&&same(await realpath(log),log),'fixture')
  ck(auditMatches(await readFile(log,'utf8'),auditPhase),'audit')
 }
 return {verify,initial:expected(base,0,report),async advance(next){
  ck(next===phase+1&&next<=2,'fixture');await verify(phase)
  phase=next;report=Math.max(report+1,Date.now()-1000);ck(report-base<300000&&bytes().length===30,'fixture')
  await writeFile(wire,bytes(),{flag:'r+'});stamp=await file(wire)
  await verify(phase-1)
  return expected(base,phase,report)
 }}
}
// Runs inside WebView, checks actual unchanged Rust JSON before the consumer receives it.
export function responseMatches(data,want){
 if(data?.usageObservedAt!==want.report||!Array.isArray(data.accounts)||data.accounts.length!==want.accounts.length||data.modelCatalogRefreshed!==true)return false
 const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
 return want.accounts.every(e=>{
  const a=data.accounts.find(x=>x.id===e.id)
  return !!a&&['id','provider','label','fetchedAt','reporting','configured','credentialType','status','routingEligible','routingEvidence'].every(k=>a[k]===e[k])&&
   eq(a.routes.map(x=>[x.id,x.label,x.status,x.routingEligible]),e.routes.map(x=>[x.id,x.label,x.status,x.routingEligible]))&&
   eq(a.limits.map(x=>[x.id,x.label,x.status,x.usedPercent,x.windowLabel,x.resetsAt]),e.limits.map(x=>[x.id,x.label,x.status,x.usedPercent,x.windowLabel,x.resetsAt]))
 })
}
export function observe(matches){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='usage-age-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__usageProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length)
 let bad=0,active=null,pending=0,requests=0,consumed=0
 const fail=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(safe.has(cmd)){try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>fail())}catch{return fail()}}
  if(cmd!=='refresh_omp_config'||!active||pending||requests!==consumed||requests!==active.phase-1||a[1].body!=='{}')return fail()
  requests++;pending++
  let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return fail()}
  return p.then(r=>{
   if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(',')[0]!=='application/json'){pending--;return fail()}
   const orig=r.json.bind(r);let used=false
   r.json=async()=>{
    if(used){bad++;return null}used=true
    try{const data=await orig();if(!matches(data,active))bad++;return data}
    catch{bad++;return null}
    finally{pending--;consumed++}
   }
   return r
  },()=>{pending--;return fail()})
 }
 window.fetch=intercepted;window.console.warn=guard
 window.__usageProof=Object.freeze({
  arm(want){if(active||bad||pending||requests!==consumed||want.phase!==requests+1||want.phase>2)return false;active=want;return true},
  finish(phase){if(active?.phase!==phase||bad||pending||requests!==phase||consumed!==phase)return false;active=null;return true},
  read(){return {installed:window.fetch===intercepted&&window.console.warn===guard,bad,pending,requests,consumed,active:active?.phase??null}}
 })
 return true
}
export function ready(t,n,active=null){return t?.installed===true&&t.bad===0&&t.pending===0&&t.requests===n&&t.consumed===n&&t.active===active}
export function surface(ids){
 const p=document.querySelector('[aria-labelledby="settings-title"]'),banner=p?.querySelector('.provider-account-freshness'),refresh=p?.querySelector('.runtime-card button.secondary'),time=banner?.querySelector('time')
 const ink=e=>{if(!e||!e.getClientRects().length)return false;for(let v=e;v;v=v.parentElement){const s=getComputedStyle(v);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)===0)return false}const c=getComputedStyle(e);return c.color!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\)/.test(c.color)}
 const visible=e=>{if(!ink(e))return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
 const fmt=ts=>new Intl.DateTimeFormat('en',{dateStyle:'medium',timeStyle:'short'}).format(ts)
 const cards=Object.fromEntries(Object.entries(ids).map(([name,id])=>{
  const d=p?.querySelector('[data-testid="provider-account-'+id+'"]'),s=d?.querySelector('summary'),badge=s?.querySelector('.provider-account-usage-age'),status=s?.querySelector('.credential-status'),label=s?.querySelector('strong'),m=d?.querySelector('[role=meter]')
  if(!d)return [name,null]
  return [name,{open:d.open,label:ink(label)?label.textContent:null,status:ink(status)?status.textContent:null,limited:d.classList.contains('is-limited'),
   badge:badge?.textContent??null,badgeInk:!!badge&&ink(badge),badgeVisible:!!badge&&visible(badge)&&badge.scrollWidth<=badge.clientWidth+1&&parseFloat(getComputedStyle(badge).fontSize)>=9,
   badgeInSummary:!!badge&&s.contains(badge),
   fetched:d.querySelector('.provider-account-fetched-at')?.textContent??null,route:d.querySelector('.provider-account-route.is-limited')?.textContent??null,
   eligible:d.querySelector('.provider-account-health .is-eligible')?.textContent??null,meter:m?.getAttribute('aria-valuenow')??null,
   meterLabel:m?.getAttribute('aria-label')??null,meterStatus:!!m?.classList.contains('is-warning'),
   meterFill:m?.querySelector('i')?.style.width??null}]
 }))
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready')&&!document.querySelector('.xterm,.terminal-tab'),panel:!!p,
  section:p?.querySelector('[role=tabpanel]')?.id??null,loading:!!p?.querySelector('.settings-loading-banner'),refreshDisabled:refresh?.disabled??true,
  refreshLabel:refresh?.innerText??null,banner:ink(banner)?banner.querySelector('.provider-account-report-summary')?.innerText??null:null,
  reportTime:time?.dateTime??null,reportText:ink(time)?time.textContent:null,
  group:p?.querySelector('.provider-account-group-header')?.innerText.trim().replace(/\s+/g,' ')??null,
  count:p?.querySelectorAll('details.provider-account').length??0,cards,
  ts:time?fmt(Date.parse(time.dateTime)):null}
}
export const oldBadge='Limit data older than 10 min',unknownBadge='Limit data age unknown'
export function mixed(v,want,open){
 if(!v?.shell||!v.panel||v.section!=='settings-panel-providers'||v.loading||v.count!==6||v.reportTime!==new Date(want.report).toISOString()||!v.reportText||v.reportText!==v.ts||
   v.group!=='openai-codex 6/6 active · 5/6 reporting · 5/5 available per OMP data')return false
 const lines=['Report generated',...(want.phase<2?['Accounts with limit data older than 10 min: 1']:[]),'Accounts with unknown limit age: 3']
 if(v.banner?.trim().replace(/\s+/g,' ')!==lines.join(' '))return false
 for(const a of want.accounts){
  const c=v.cards[a.name],badge=a.name==='old'&&want.phase<2?oldBadge:['missing','invalid','future'].includes(a.name)?unknownBadge:null
  if(!c||c.open!==(open&&a.name==='old')||c.label!==a.label||c.status!==(a.reporting?'near limit':'status unknown')||c.limited!==a.reporting||
   c.badge!==badge||(badge!==null&&(!c.badgeInk||!c.badgeInSummary)))return false
  if(['missing','invalid','unreported'].includes(a.name)&&c.fetched!==null)return false
 }
 return true
}
export function quota(c){return c?.open===true&&c.limited===true&&c.route==='OpenAI: near limit'&&c.eligible==='usage limits allow requests'&&c.meter==='82'&&c.meterLabel==='82%'&&c.meterStatus&&c.meterFill==='82%'}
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('usage-foreground')}
}
export async function exercise(host,exe,f,record){
 const P='[aria-labelledby="settings-title"]',refresh=P+' .runtime-card button.secondary',old='[data-testid="provider-account-'+accountIds.old+'"] summary'
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')('+JSON.stringify(accountIds)+')'),trace=()=>E('window.__usageProof.read()')
 const paint=async()=>{await E('(()=>{window.__usageFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__usageFrames=2));return true})()');await until('usage-paint',()=>E('window.__usageFrames===2'))}
 const wait=(tag,pred,ms=20000)=>until('usage-'+tag,async()=>{const v=await state();return pred(v)&&v},ms)
 const expectedFetched=async(ts)=>E('"Account data received: "+new Intl.DateTimeFormat("en",{dateStyle:"medium",timeStyle:"short"}).format('+ts+')')
 const oldData=async(w)=>{const a=w.accounts.find(x=>x.name==='old'),v=await state();return quota(v.cards.old)&&v.cards.old.fetched===await expectedFetched(a.fetchedAt)}
 const clean=async(n)=>{await paint();ck(ready(await trace(),n),'clock');await f.verify(n)}
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>v.shell&&!v.panel)
 await host.click('.topbar-settings');await wait('settings-surface',v=>v.panel);await host.click(P+' #settings-tab-providers');record('settings-opened')
 let want=f.initial
 await wait('initial',v=>mixed(v,want,false));await f.verify(0)
 ck(await E('('+observe+')('+responseMatches+')'),'transport');await clean(0)
 // The warnings are actually visible in their still-folded cards, not hidden details text.
 for(const name of ['old','missing','invalid','future']){
  const q='[data-testid="provider-account-'+accountIds[name]+'"] summary .provider-account-usage-age'
  ck(await E('(()=>{const e=document.querySelector('+JSON.stringify(q)+');if(!e)return false;e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'folded-badge')
  await paint();const v=await state();ck(mixed(v,want,false)&&v.cards[name].badgeVisible,'folded-badge')
 }
 await host.click(old);await wait('route',v=>mixed(v,want,true)&&quota(v.cards.old));ck(await oldData(want),'route');await clean(0);record('initial-mixed')
 const refreshTo=async(n)=>{
  // Real product 30s cooldown; wait for its actual enabled action. No injected clock.
  await wait('refresh-ready',v=>!v.refreshDisabled&&v.refreshLabel==='Refresh models and status',45000);await clean(n-1)
  const next=await f.advance(n)
  ck(await E('window.__usageProof.arm('+JSON.stringify(next)+')'),'refresh-armed')
  await host.click(refresh)
  await until('usage-refresh-body',async()=>ready(await trace(),n,n),20000)
  await wait('refresh-commit',v=>mixed(v,next,true)&&quota(v.cards.old));await paint()
  ck(mixed(await state(),next,true)&&await oldData(next)&&await E('window.__usageProof.finish('+n+')'),'refresh-commit')
  await clean(n)
  // Two real ticks with unchanged expected state and no extra metadata request.
  await new Promise(r=>setTimeout(r,2200))
  ck(mixed(await state(),next,true)&&await oldData(next),'route');await clean(n)
  return next
 }
 const oldStamp=want.accounts.find(x=>x.name==='old').fetchedAt
 want=await refreshTo(1);ck(want.accounts.find(x=>x.name==='old').fetchedAt===oldStamp,'route');record('retained-old-after-refresh')
 // Rust's forced-at Instant follows the frontend click; use a completed-response-relative
 // wait so the second explicit refresh cannot hit the backend's 30-second cooldown.
 await new Promise(r=>setTimeout(r,30100));await clean(1)
 want=await refreshTo(2);ck(want.accounts.find(x=>x.name==='old').fetchedAt>oldStamp,'route');record('fresh-account-only')
 return {actualRustUsage:true,syntheticAccounts:6,reportingAccounts:5,initialOld:1,initialUnknown:3,unreportedIgnored:true,
  reportTimeSeparate:true,foldedBadgesVisible:true,oldFetchedAtRetainedAfterRefresh:true,newerFetchedAtClearedOnlyAffected:true,
  routeStatusPercentUnchanged:true,initialLoads:1,explicitRefreshes:2,usageInvalidations:2,modelRefreshes:3,
  clockTriggeredConfigReads:0,configWrites:0,settingsWrites:0,ptyStarted:0,settingsHistoryUnchanged:true}
}
