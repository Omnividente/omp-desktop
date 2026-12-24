import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('provider-'+c)}
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const mark='# isolated synthetic provider identity contract\n'
export const A='openai/gpt-6.1-sol',B='openai-codex/gpt-6.1-sol'
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
const createdAt='2026-12-24T10:00:00Z',time=Date.UTC(2026,11,24,10)
export const projectPlan=root=>({project:join(root,'workspace','Provider proof')})
async function file(p){const s=await lstat(p,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(p),p),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(p))].join(':')}
export async function makeFixture(root,settings){
 const {project}=projectPlan(root),workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log')
 await mkdir(project,{mode:0o700});await mkdir(join(project,'.omp'),{mode:0o700});await mkdir(join(project,'.omp','agents'),{mode:0o700})
 ck(same(await realpath(project),project),'fixture')
 const key=windows?project.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():project.replace(/\/+$/,'')
 const rows=['legacy','fresh','handoff'].map((name,i)=>({id:'synthetic-'+name,title:'Synthetic '+name,cwd:project,projectKey:key,filePath:join(sessions,name+'.jsonl'),pinnedTitle:null,parentSessionPath:null,createdAt,updatedAt:time-i*2000,model:null,thinkingLevel:null,configuredThinkingLevel:null,source:'omp',hasMessages:true,primaryProviderPinned:false}))
 for(const r of rows){
  const journal=[{type:'session',version:3,id:r.id,cwd:r.cwd,timestamp:r.createdAt,title:r.title,titleSource:'user'},{type:'message',timestamp:r.createdAt,message:{role:'user',content:[{type:'text',text:'Synthetic fixture only'}]}}].map(x=>JSON.stringify(x)).join('\n')+'\n'
  await writeFile(r.filePath,journal,{flag:'wx',mode:0o600});const t=new Date(r.updatedAt);await utimes(r.filePath,t,t)
 }
 const stamps=await Promise.all([settings,cfg,...rows.map(r=>r.filePath)].map(file))
 async function verify(loaded=true){
  ck(equal(await Promise.all([settings,cfg,...rows.map(r=>r.filePath)].map(file)),stamps),'settings')
  ck(equal((await readdir(sessions)).sort(),rows.map(x=>x.filePath.split(/[\\/]/).at(-1)).sort())&&equal(await readdir(workspace),['Provider proof'])&&equal(await readdir(project),['.omp'])&&equal(await readdir(join(project,'.omp')),['agents'])&&!(await readdir(join(project,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'history')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 return {project,rows,verify}
}
const ids={legacy:'fixture-legacy',restart:'fixture-restart',fresh:'fixture-fresh'}
export const wireModel={provider:'openai',id:'gpt-6.1-sol',selector:A,name:'GPT-6.1 Sol',reasoning:true,kind:'chat',thinking:['low','medium','high'],available:true,status:'ok',detail:null}
const startArgs=project=>({request:{cwd:project,resumePath:null,cols:120,rows:36,args:null,forceSessionLease:false}})
const ack=(id,processId,cwd,scope,scopedSelection)=>({terminalId:id,processId,cwd,toolApprovalScope:scope,scopedSelection,restoringSelection:false})
const binding=(id,scope,row,selectorBinding)=>({event:'pty-session',payload:{terminalId:id,toolApprovalScope:scope,session:row,...(selectorBinding?{selectorBinding,runtimeSnapshotEnd:100}:{})}})
const report=(id,scope,through,patch)=>({event:'pty-runtime',payload:{terminalId:id,toolApprovalScope:scope,selectorThrough:through,kind:'thinkingLevelChange',model:null,modelRole:null,thinkingLevel:null,configuredThinkingLevel:null,activity:null,errorMessage:null,...patch}})
const effort=(id,scope,through,level)=>report(id,scope,through,{thinkingLevel:level,configuredThinkingLevel:level})
const model=(id,scope,through,selector)=>report(id,scope,through,{kind:'modelChange',model:selector,modelRole:'default'})
export function plans(f){
 const [legacy,fresh,handoff]=f.rows
 const start=(id,pid,scope,scoped,hold=false)=>({cmd:'start_terminal',args:startArgs(f.project),response:ack(id,pid,f.project,scope,scoped),hold})
 const old=ids.legacy,rep=ids.restart,newId=ids.fresh
 return [
  {name:'legacy-start',op:start(old,900101,1,false),attach:[old]},
  {name:'legacy-bind',events:[binding(old,2,legacy)],bootstrap:1,reads:[legacy]},
  {name:'legacy-effort',events:[effort(old,2,110,'low')]},
  {name:'legacy-effort-ack',op:{cmd:'switch_terminal',args:{request:{terminalId:old,modelSelector:A,thinkingLevel:'medium',supportedThinking:['off','auto','low','medium','high'],currentModel:A,currentThinking:'low',currentThinkingConfigured:'low',expectedScope:2}},response:{terminalId:old,model:A,modelRole:'default',thinkingLevel:'medium',configuredThinkingLevel:'medium',sessionPath:legacy.filePath,verifiedThrough:125},hold:true},bootstrap:1,reads:[legacy]},
  {name:'legacy-model',events:[model(old,2,135,B)]},
  {name:'legacy-restart',op:{cmd:'set_terminal_primary_provider_pin',args:{request:{terminalId:old,pinned:true,expectedScope:2,expectedGeneration:0}},response:ack(rep,900102,f.project,3,false),hold:true},attach:[rep],detach:[old],bootstrap:1,reads:[legacy]},
  {name:'restart-effort',events:[effort(rep,3,150,'medium')]},
  {name:'restart-model',events:[model(rep,3,160,A)]},
  {name:'fresh-preack',op:start(newId,900103,10,true,true),events:[binding(newId,11,fresh,'fresh'),{event:'pty-selection',payload:{kind:'snapshot',terminalId:newId,scope:11,sessionPath:fresh.filePath,through:110,state:{model:B,modelRole:'default',thinkingLevel:'high',configuredThinkingLevel:'high'}}},effort(newId,11,120,'medium')],bootstrap:1,attach:[newId],reads:[fresh],preAck:true},
  {name:'fresh-stale',events:[model(newId,11,105,A),model(newId,10,200,A)]},
  {name:'fresh-handoff',events:[binding(newId,12,handoff,'handoff')],bootstrap:1,reads:[handoff]},
  {name:'handoff-effort',events:[effort(newId,12,120,'low')]},
  {name:'handoff-model',events:[model(newId,12,140,A)]},
  {name:'handoff-stale',events:[model(newId,11,999,B),model(newId,12,130,B)]},
 ]
}
// Exact Tauri 2.13.1 event/mod.rs event_initialization_script; no additional
// event emit ACL or product-source hook. These names are fixed in listener.rs.
export function bindEventReceiver(win){
 const fnName='__internal_unstable_listeners_function_id__',mapName='__internal_unstable_listeners_object_id__',eventNames=['pty-session','pty-selection','pty-runtime']
 const desc=(obj,key)=>Object.getOwnPropertyDescriptor(obj,key),ownValue=(obj,key)=>desc(obj,key)?.value
 const fn=ownValue(win,fnName),map=ownValue(win,mapName),run=win.__TAURI_INTERNALS__?.runCallback
 const frozen=(obj,key,v)=>{const d=desc(obj,key);return d?.value===v&&d.configurable===false&&d.writable===false}
 const exact=`function (eventData, ids) { const listeners = (window['${mapName}'] && window['${mapName}'][eventData.event]) || [] for (const id of ids) { const listener = listeners[id] if (listener) { eventData.id = id window.__TAURI_INTERNALS__.runCallback(listener.handlerId, eventData) } } }`.replace(/\s+/g,'')
 if(typeof fn!=='function'||typeof run!=='function'||!frozen(win,fnName,fn)||!frozen(win,mapName,map)||!map||Object.getPrototypeOf(map)!==null||Function.prototype.toString.call(fn).replace(/\s+/g,'')!==exact)return null
 const listeners=new Map()
 for(const name of eventNames){
  const registry=ownValue(map,name)
  if(!registry||Object.getPrototypeOf(registry)!==null||!frozen(map,name,registry))return null
  const keys=Object.getOwnPropertyNames(registry)
  if(keys.length!==1||!/^(0|[1-9]\d{0,9})$/.test(keys[0]))return null
  const id=Number(keys[0]),l=ownValue(registry,keys[0])
  if(!Number.isSafeInteger(id)||id<0||id>0xffffffff||!l||Object.keys(l).sort().join(',')!=='handlerId,target'||Object.keys(l.target??{}).join(',')!=='kind'||l.target.kind!=='Any'||!Number.isSafeInteger(l.handlerId)||l.handlerId<0||l.handlerId>0xffffffff||[...listeners.values()].some(x=>x.id===id||x.handler===l.handlerId))return null
  listeners.set(name,{id,handler:l.handlerId,listener:l,registry})
 }
 const exactMap=()=>frozen(win,fnName,fn)&&frozen(win,mapName,map)&&win.__TAURI_INTERNALS__?.runCallback===run&&eventNames.every(name=>{
  const l=listeners.get(name),d=desc(l.registry,String(l.id));return frozen(map,name,l.registry)&&Object.getOwnPropertyNames(l.registry).length===1&&d?.value===l.listener&&l.listener.handlerId===l.handler&&Object.keys(l.listener.target??{}).join(',')==='kind'&&l.listener.target.kind==='Any'
 })
 return Object.freeze({valid:exactMap,emit(op){
  if(!exactMap()||!listeners.has(op?.event)||!op.payload||Object.keys(op).sort().join(',')!=='event,payload')return false
  const data=JSON.parse(JSON.stringify(op)),l=listeners.get(op.event)
  Reflect.apply(fn,win,[data,[l.id]]);return data.id===l.id&&exactMap()
 }})
}
// Strictly armed transport: the real build-time ACL excludes every terminal
// dispatch, even if Tauri has latched postMessage fallback. Never forward a
// synthetic launch/restart/switch or attachment; normal read-only store IO
// limited to physical fixture identity and phase-specific sequence/count.
export function observe(f,bind){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='provider-proof',eventReceiver=bind(window)
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__providerProof||!eventReceiver?.valid())return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,fault=null,phase=null,index=0,pending=0,background=0,fits=0,canaryPending=false,canarySent=0,canaries=0,sealed=false
 const attached=new Map(),started=new Set(),completed=[],allReads=[],syntheticOps=[],eventCount=[]
 const fail=reason=>{bad++;fault??=reason}
 const deny=(reason='transport')=>{fail(reason);return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')fail('protocol-fallback');return Reflect.apply(warn,this,a)}
 const body=(r,verify,done)=>{
  if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny('response-header')}
  const json=r.json.bind(r);let used=false
  r.json=async()=>{if(used){fail('duplicate-response');return null}used=true;try{const data=await json();if(!verify(data))fail('response-body');else done();return data}catch{fail('response-body');return null}finally{pending--}}
  return r
 }
 const synthetic=(value,done,hold)=>{
  pending++
  const make=()=>body(new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'ok'}}),x=>same(x,value),done)
  if(hold)return new Promise(resolve=>{phase.release=()=>resolve(make())})
  return Promise.resolve(make())
 }
 const delegate=(args,verify,done)=>{pending++;let p;try{p=Promise.resolve(Reflect.apply(original,window,args))}catch{pending--;return deny()}return p.then(r=>body(r,verify,done),()=>{pending--;return deny()})}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 const exactRow=(actual,r)=>actual?.id===r.id&&actual.filePath===r.filePath&&actual.cwd===r.cwd&&actual.createdAt===r.createdAt
 const forward=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return deny()}
  let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
  if(safe.has(cmd)){
   if(++background>400)return deny('background-bound')
   if(cmd==='read_project_launch_declaration'&&!same(args,{path:f.project,workspaceKey:f.rows[0].projectKey})||cmd==='read_project_git_checkout'&&!same(args,{workspacePath:f.project})||cmd==='sample_resource_health'&&!same(args,{workspacePath:f.project})&&!same(args,{workspacePath:null}))return deny('metadata-shape')
   try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny())}catch{return deny()}
  }
  if(u===versionUri&&cmd==='plugin:app|version'){if(!canaryPending||canarySent!==canaries||!same(args,{}))return deny('canary');canarySent++;return delegate(a,x=>x==='0.11.10',()=>canaries++)}
  if(cmd==='resize_terminal'){
   if(!started.has(args?.terminalId)||!same(args,{terminalId:args.terminalId,cols:args.cols,rows:args.rows})||![args.cols,args.rows].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1024)||++fits>256)return deny('resize-shape')
   return synthetic(null,()=>{},false)
  }
  if(!phase||sealed)return deny('unarmed-command')
  const plan=phase.plan
  if(plan.op?.cmd===cmd){
   if(phase.opSent||!same(args,plan.op.args))return deny('synthetic-args')
   phase.opSent=true
   if(cmd==='start_terminal'||cmd==='set_terminal_primary_provider_pin')started.add(plan.op.response.terminalId)
   return synthetic(plan.op.response,()=>{phase.opDone=true;syntheticOps.push(plan.name)},plan.op.hold===true)
  }
  if(cmd==='attach_terminal'){
   const r=args?.request,id=r?.terminalId
   if(!plan.attach?.includes(id)||phase.attachSent.includes(id)||attached.has(id)||Object.keys(args).length!==1||!same(r,{terminalId:id,attachmentId:r.attachmentId,generation:null,afterSeq:null})||typeof r.attachmentId!=='string'||r.attachmentId.length>96||!(/^[a-f0-9-]{36}$/i.test(r.attachmentId)||r.attachmentId.startsWith(id+'-')&&/^[0-9a-z]+-[0-9a-z]+$/.test(r.attachmentId.slice(id.length+1)))||[...attached.values()].includes(r.attachmentId))return deny('attach-shape')
   phase.attachSent.push(id);attached.set(id,r.attachmentId)
   return synthetic({data:btoa('SYNTHETIC '+id+'\r\n'),generation:1,firstSeq:1,lastSeq:1,nextSeq:2,truncated:false,droppedBytes:0,baselineReset:false,exited:false,exitCode:null,success:true,error:null},()=>phase.attachDone.push(id),false)
  }
  if(cmd==='detach_terminal'){
   const r=args?.request,id=r?.terminalId
   if(!plan.detach?.includes(id)||phase.detachSent.includes(id)||!attached.has(id)||!same(args,{request:{terminalId:id,attachmentId:attached.get(id)}}))return deny('detach-shape')
   phase.detachSent.push(id);attached.delete(id)
   return synthetic(null,()=>phase.detachDone.push(id),false)
  }
  if(cmd==='bootstrap'){
   if(phase.bootSent>=(plan.bootstrap??0)||!same(args,{}))return deny('bootstrap-shape')
   phase.bootSent++
   return delegate(a,x=>Array.isArray(x?.workspaces)&&x.workspaces.some(w=>w.path===f.project)&&Array.isArray(x.sessions)&&f.rows.every(r=>x.sessions.some(s=>exactRow(s,r))),()=>phase.bootDone++)
  }
  if(cmd==='read_session_answers'){
   const r=plan.reads?.[phase.readSent]
   if(!r||!same(args,{path:r.filePath}))return deny('read-shape')
   phase.readSent++
   return delegate(a,x=>exactRow(x?.session,r)&&Array.isArray(x.entries)&&x.entries.length===0&&x.truncated===false&&x.malformedRecords===0&&x.incompleteLastRecord===false,()=>{phase.readDone++;allReads.push(plan.name)})
  }
  return deny('unknown-command')
 }
 window.fetch=forward;window.console.warn=guard
 const installed=()=>window.fetch===forward&&window.console.warn===guard&&eventReceiver.valid()
 const ready=()=>!!phase&&pending===0&&!phase.release&&phase.opDone===!!phase.plan.op&&phase.bootDone===(phase.plan.bootstrap??0)&&phase.readDone===(phase.plan.reads?.length??0)&&phase.attachDone.length===(phase.plan.attach?.length??0)&&phase.detachDone.length===(phase.plan.detach?.length??0)&&phase.events===(phase.plan.events?.length??0)
 window.__providerProof=Object.freeze({
  canary(){if(!installed()||bad||pending||phase||canaryPending||canaries>=2||canarySent!==canaries||canaries===1&&!sealed)return false;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canarySent!==canaries)fail('canary')}catch{fail('canary')}finally{canaryPending=false}})();return true},
  begin(i){if(!installed()||bad||phase||sealed||canaries!==1||canaryPending||pending||i!==index||!f.plans[i])return false;phase={plan:f.plans[i],events:0,opSent:false,opDone:false,release:null,bootSent:0,bootDone:0,readSent:0,readDone:0,attachSent:[],attachDone:[],detachSent:[],detachDone:[]};return true},
  event(){if(!installed()||bad||!phase||phase.plan.preAck&&(!phase.opSent||!phase.release)||phase.events>=(phase.plan.events?.length??0))return false;const op=phase.plan.events[phase.events];if(!eventReceiver.emit(op)){fail('event-map');return false}phase.events++;eventCount.push(phase.plan.name);return true},
  release(){if(!installed()||bad||!phase?.release||phase.plan.preAck&&(phase.events!==phase.plan.events.length||phase.bootDone!==phase.plan.bootstrap))return false;const r=phase.release;phase.release=null;r();return true},
  finish(){if(!installed()||bad||!ready())return false;completed.push(phase.plan.name);phase=null;index++;return true},
  seal(){if(!installed()||bad||pending||phase||index!==f.plans.length||sealed)return false;sealed=true;return true},
  read(){return {installed:installed(),bad,fault,pending,canaryPending,canaries,canarySent,sealed,index,ready:ready(),phase:phase?{name:phase.plan.name,events:phase.events,opSent:phase.opSent,opDone:phase.opDone,held:!!phase.release,bootDone:phase.bootDone,readDone:phase.readDone}:null,completed:[...completed],allReads:[...allReads],syntheticOps:[...syntheticOps],eventCount:[...eventCount],fits,background}}
 })
 return installed()
}
// Actual ACL rejection challenge, exact upstream mechanism already reviewed in
// #604. Empty mandatory args cannot launch/attach even if ACL is missing.
export function aclChallenge(mode){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,prior=window.__providerAcl
 if(typeof api?.invoke!=='function'||typeof original!=='function'||typeof api?.convertFileSrc!=='function'||!['custom','fallback'].includes(mode))return false
 if(mode==='custom'?prior!==undefined:prior?.mode!=='custom'||prior.status!=='passed'||window.__providerProof?.read()?.bad!==0||!window.__providerProof.read().sealed)return false
 const commands=['start_terminal','attach_terminal'],uris=commands.map(c=>api.convertFileSrc(c,'ipc'))
 if(new Set(uris).size!==2)return false
 let fetches=0,invalid=false,status='pending'
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url,i=uris.indexOf(u)
  if(i<0)return Reflect.apply(original,this,a)
  let body;try{body=JSON.parse(a[1]?.body)}catch{invalid=true;return Promise.reject(Error('witness refused'))}
  if(a[1]?.method!=='POST'||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==0||i!==fetches){invalid=true;return Promise.reject(Error('witness refused'))}
  fetches++;return mode==='fallback'?Promise.reject(Error('synthetic protocol refusal')):Reflect.apply(original,this,a)
 }
 window.fetch=intercepted;if(window.fetch!==intercepted)return false
 window.__providerAcl={mode,get status(){return status}}
 void(async()=>{try{
  for(const cmd of commands){let denied=false;try{await api.invoke(cmd,{})}catch(e){denied=e===cmd+' not allowed. Command not found'}
   if(!denied||invalid||window.fetch!==intercepted)throw Error('witness refused')}
  if(fetches!==(mode==='custom'?2:1)||invalid)throw Error('witness refused')
  status='passed'
 }catch{status='failed'}finally{if(window.fetch!==intercepted)status='failed';window.fetch=original;if(window.fetch!==original)status='failed'}})()
 return true
}
export function surface(){
 const ctl=document.querySelector('.session-controls'),m=ctl?.querySelector('.session-model-select'),t=ctl?.querySelector('.session-thinking-select'),search=ctl?.querySelector('.session-model-search'),toggle=ctl?.querySelector('.session-model-search-toggle'),badges=[...document.querySelectorAll('.session-model-provider')],b=badges.length===1?badges[0]:null,owner=m?.closest('.session-model-control')
 const rgb=c=>typeof c==='string'&&c!==''&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)&&!/\/\s*0(?:\.0+)?%?\s*\)/.test(c)
 const styleVisible=e=>{if(!e||!e.getClientRects().length)return false;for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return false}const s=getComputedStyle(e);return rgb(s.color)&&rgb(s.webkitTextFillColor||s.color)}
 const visible=e=>{if(!styleVisible(e))return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))}
 const glyph=e=>{
  if(!styleVisible(e)||!owner?.contains(e))return false
  let nodes=0;const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
  for(let n=w.nextNode();n;n=w.nextNode()){
   if(!n.nodeValue.trim())continue;if(++nodes>8||!styleVisible(n.parentElement))return false
   const clip={left:0,right:innerWidth,top:0,bottom:innerHeight}
   for(let p=n.parentElement;p;p=p.parentElement){
    const s=getComputedStyle(p),clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x),x=p===owner||clipped(s.overflowX),y=clipped(s.overflowY)
    if([s.clipPath,s.webkitClipPath].some(q=>typeof q==='string'&&q.trim()!==''&&q.trim()!=='none'))return false
    if(x||y){const r=p.getBoundingClientRect(),l=r.left+p.clientLeft,t=r.top+p.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+p.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+p.clientHeight)}}
   }
   const r=document.createRange();r.selectNodeContents(n);const rects=[...r.getClientRects()].filter(x=>x.width>0&&x.height>0)
   if(!rects.length||rects.some(x=>x.left<clip.left-1||x.right>clip.right+1||x.top<clip.top-1||x.bottom>clip.bottom+1||!n.parentElement.contains(document.elementFromPoint((x.left+x.right)/2,(x.top+x.bottom)/2))))return false
  }
  return nodes>0
 }
 // Actual outside stroke, not just a matching :focus-visible rule. The
 // exact stock dark theme uses a 2px solid accent at 1px offset for these
 // controls. Reject clipped, obscured or insufficient-contrast strokes.
 const cssColor=c=>{
  if(c==='transparent')return [0,0,0,0]
  const m=String(c).match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if(!m)return null
  const v=[Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])]
  return v.every(Number.isFinite)&&v.slice(0,3).every(x=>x>=0&&x<=255)&&v[3]>=0&&v[3]<=1?v:null
 }
 const luminance=c=>c.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0)
 const background=e=>{
  const layers=[]
  for(let p=e;p;p=p.parentElement){
   const s=getComputedStyle(p),c=cssColor(s.backgroundColor)
   if(!c||s.backgroundImage!=='none')return null
   if(c[3]>0)layers.push(c)
   if(c[3]===1)break
  }
  if(!layers.length||layers.at(-1)[3]!==1)return null
  let color=layers.pop().slice(0,3)
  while(layers.length){const c=layers.pop();color=color.map((x,i)=>c[i]*c[3]+x*(1-c[3]))}
  return color
 }
 const outline=e=>{
  const none={active:false,pseudo:false,style:false,width:false,offset:false,color:false,ordinaryClip:false,bounds:false,sides:false,contrast:false,bottomBadgeHit:false}
  if(!e||!e.isConnected||e.disabled||!visible(e)||document.activeElement!==e)return none
  const s=getComputedStyle(e),rect=e.getBoundingClientRect(),width=parseFloat(s.outlineWidth),offset=parseFloat(s.outlineOffset),extent=width+offset
  const active=true,pseudo=e.matches(':focus-visible'),style=s.outlineStyle==='solid',two=width===2,off=offset===1
  const fg=cssColor(s.outlineColor),color=!!fg&&fg[0]===185&&fg[1]===242&&fg[2]===124&&fg[3]===1&&s.getPropertyValue('--accent').trim().toLowerCase()==='#b9f27c'
  const finite=[rect.left,rect.right,rect.top,rect.bottom,rect.width,rect.height,extent].every(Number.isFinite)&&rect.width>0&&rect.height>0&&extent>0
  const clip={left:0,right:innerWidth,top:0,bottom:innerHeight},clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
  let ordinaryClip=true
  for(let p=e;p;p=p.parentElement){
   const v=getComputedStyle(p)
   if([v.clipPath,v.webkitClipPath,v.maskImage,v.webkitMaskImage,v.filter].some(q=>typeof q==='string'&&q.trim()!==''&&q.trim()!=='none')||Number(v.opacity)!==1)ordinaryClip=false
   if(p===e)continue
   const x=clipped(v.overflowX),y=clipped(v.overflowY)
   if(x||y){const r=p.getBoundingClientRect(),l=r.left+p.clientLeft,t=r.top+p.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+p.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+p.clientHeight)}}
  }
  const bounds=finite&&ordinaryClip&&rect.left-extent>=clip.left-1&&rect.right+extent<=clip.right+1&&rect.top-extent>=clip.top-1&&rect.bottom+extent<=clip.bottom+1
  const delta=offset+width/2,x=(rect.left+rect.right)/2,y=(rect.top+rect.bottom)/2
  const points=[[x,rect.top-delta],[x,rect.bottom+delta],[rect.left-delta,y],[rect.right+delta,y]]
  let contrast=finite&&color&&delta>0,bottomBadgeHit=false
  // At the narrow stock layout the bottom stroke midpoint is exactly at the
  // adjacent provider BDI's top edge. A real Chromium sample showed both
  // accent pixels unobscured although DOM hit-testing returns that sibling.
  // Admit ONLY the own, unpainted single BDI and only at this side/sample.
  const unpaintedBadgeAt=(hit,px,py,i)=>{
   if(i!==1||(e!==m&&e!==toggle)||!b||hit!==b||badges.length!==1||b.tagName!=='BDI'||b.getAttribute('aria-hidden')!=='true'||b.parentElement!==owner||!owner?.contains(e)||b.childElementCount!==0)return false
   const c=getComputedStyle(b),paint=cssColor(c.backgroundColor),none=q=>typeof q!=='string'||q.trim()===''||q.trim()==='none'
   if(!paint||paint[3]!==0||c.backgroundImage!=='none'||c.boxShadow!=='none'||!none(c.textShadow)||!none(c.textDecorationLine)||!none(c.textEmphasisStyle)||!none(c.borderImageSource)||!none(c.backdropFilter)||!none(c.webkitBackdropFilter)||c.outlineStyle!=='none'||c.position!=='static'||c.zIndex!=='auto'||Number(c.opacity)!==1||!none(c.transform)||!none(c.filter)||!none(c.maskImage)||!none(c.webkitMaskImage)||!none(c.clipPath)||!none(c.webkitClipPath)||[c.borderTopWidth,c.borderRightWidth,c.borderBottomWidth,c.borderLeftWidth].some(v=>parseFloat(v)!==0))return false
   for(const pseudo of ['::before','::after'])if(!['none','normal'].includes(getComputedStyle(b,pseudo).content))return false
   let textRects=0
   const walker=document.createTreeWalker(b,NodeFilter.SHOW_TEXT)
   for(let n=walker.nextNode();n;n=walker.nextNode()){
    if(!n.nodeValue.trim())continue
    const range=document.createRange();range.selectNodeContents(n)
    for(const r of range.getClientRects()){
     if(![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0)continue
     textRects++
     if(r.left<px+.5&&r.right>px-.5&&r.top<py+(width/2)&&r.bottom>py-(width/2))return false
    }
   }
   return textRects>0
  }
  const sides=finite&&delta>0&&points.every(([px,py],i)=>{
   if(px<clip.left||px>=clip.right||py<clip.top||py>=clip.bottom){contrast=false;return false}
   const hit=document.elementFromPoint(px,py)
   if(!hit){contrast=false;return false}
   if(!(hit===e||e.contains(hit)||hit.contains(e))){
    if(!unpaintedBadgeAt(hit,px,py,i)){contrast=false;return false}
    bottomBadgeHit=true
   }
   const bg=background(hit),a=fg?luminance(fg):0,z=bg?luminance(bg):0
   if(!bg||!fg||(Math.max(a,z)+.05)/(Math.min(a,z)+.05)<3)contrast=false
   return true
  })
  return {active,pseudo,style,width:two,offset:off,color,ordinaryClip,bounds,sides,contrast,bottomBadgeHit}
 }
 const control=e=>{const ring=outline(e);return {value:e?.value??null,disabled:e?.disabled??null,visible:visible(e),focused:document.activeElement===e,ink:['active','pseudo','style','width','offset','color','ordinaryClip','bounds','sides','contrast'].every(k=>ring[k]===true),outline:ring}}
 const descriptionId=m?.getAttribute('aria-describedby'),ds=descriptionId?[...document.querySelectorAll('[id]')].filter(e=>e.id===descriptionId):[],d=ds.length===1?ds[0]:null
 return {ready:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),width:innerWidth,height:innerHeight,home:!!document.querySelector('.workspace-home'),project:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],tabs:document.querySelectorAll('.terminal-tab').length,activeLabel:document.querySelector('.terminal-tab.is-active .terminal-tab-label')?.textContent??null,activePid:[...(document.querySelector('.terminal-meta')?.children??[])].filter(x=>/^PID \d+$/.test(x.textContent??'')).map(x=>Number(x.textContent.slice(4))),busy:ctl?.getAttribute('aria-busy')==='true',model:{...control(m),title:m?.title??null,label:m?.getAttribute('aria-label')??null,option:m?.selectedOptions?.[0]?.textContent??null,group:m?.selectedOptions?.[0]?.parentElement?.label??null,options:[...(m?.options??[])].map(o=>({value:o.value,text:o.textContent,group:o.parentElement.label??null,disabled:o.disabled})),description:d?.textContent??null,associated:ds.length===1&&owner?.contains(d)===true&&d.classList.contains('sr-only')},effort:control(t),search:control(search),toggle:control(toggle),pin:{disabled:ctl?.querySelector('.primary-provider-pin')?.disabled??null,checked:ctl?.querySelector('.primary-provider-pin')?.getAttribute('aria-checked')??null},badgeCount:badges.length,badge:{text:b?.textContent??null,hidden:b?.getAttribute('aria-hidden')??null,owned:owner?.contains(b)===true,visible:visible(b),glyph:glyph(b)},error:!!document.querySelector('.toast.is-error')}
}
export function absent(v){
 return v.badgeCount===0&&v.model?.title!==null&&![A,B].some(x=>v.model.title.includes(x)||v.model.description?.includes(x))
}
export function confirmed(v,selector,level){
 const p=selector.split('/')[0],m=v.model,b=v.badge
 return v.ready&&m?.value===selector&&m.option==='GPT-6.1 Sol'&&m.group===p&&m.label==='Current session model'&&m.title==='Current session model: '+selector&&m.associated===true&&m.description==='Catalog entry: '+selector&&m.visible===true&&m.disabled===false&&v.effort.value===level&&v.effort.disabled===false&&v.badgeCount===1&&b.text===p&&b.hidden==='true'&&b.owned===true&&b.visible===true&&b.glyph===true
}
function expectedProject(v,f){return v.ready&&v.project.includes(f.project)}
const active=(v,pid,label)=>equal(v.activePid,[pid])&&v.activeLabel===label
async function foreground(host,exe){
 if(windows)try{const literal=s=>"'"+s.replaceAll("'","''")+"'";ps(`Add-Type -Name Window -Namespace Provider609 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Provider609.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Provider609.Window]::GetForegroundWindow() -ne $h) { [void][Provider609.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Provider609.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('provider-foreground')}
}
export async function exercise(host,exe,f,record,native=true){
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),ipc=()=>E('window.__providerProof.read()'),p=plans(f)
 const wait=(tag,pred)=>until('provider-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const transport=async pred=>until('provider-transport',async()=>{const t=await ipc();ck(t?.installed,'event-receiver');ck(t.bad===0,'ipc-'+(t.fault??'unknown-command'));return pred(t)&&t},20000)
 const paint=async()=>{await E('(()=>{window.__providerFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__providerFrames=2));return true})()');await until('provider-paint',()=>E('window.__providerFrames===2'))}
 const show=async s=>{ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()'),'focus');await paint()}
 const click=async s=>{await show(s);ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'focus');await host.click(s)}
 const begin=async i=>{ck(await E('window.__providerProof.begin('+i+')'),'ipc')}
 const emit=async()=>{ck(await E('window.__providerProof.event()'),'events');await paint()}
 const release=async()=>{ck(await E('window.__providerProof.release()'),'ipc')}
 const finish=async i=>{await transport(t=>t.ready);await paint();ck(await E('window.__providerProof.finish()'),'ipc');await transport(t=>t.index===i+1&&t.phase===null);await f.verify();record(p[i].name)}
 const phase=async(i,pred)=>{await begin(i);for(let n=0;n<(p[i].events?.length??0);n++)await emit();await wait(p[i].name,pred);await finish(i)}
 const canary=async n=>{ck(await E('window.__providerProof.canary()'),'transport');await transport(t=>!t.canaryPending&&t.canaries===n&&t.canarySent===n&&t.pending===0)}
 const challenge=async mode=>{if(!native)return;ck(await E('('+aclChallenge+')('+JSON.stringify(mode)+')'),'acl');await until('provider-acl',async()=>{const n=await E('window.__providerAcl.status');ck(n!=='failed','acl');return n==='passed'},10000)}
 const legacyPid=900101,restartPid=900102,freshPid=900103
 const old=v=>expectedProject(v,f)&&active(v,legacyPid,'Synthetic legacy'),rep=v=>expectedProject(v,f)&&active(v,restartPid,'Synthetic legacy'),fresh=v=>expectedProject(v,f)&&active(v,freshPid,'Synthetic fresh'),handoff=v=>expectedProject(v,f)&&active(v,freshPid,'Synthetic handoff')
 const options=v=>equal(v.model.options.filter(x=>x.value).map(x=>[x.value,x.text,x.group,x.disabled]).sort(),[[A,'GPT-6.1 Sol','openai',false],[B,'GPT-6.1 Sol','openai-codex',false]].sort())
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>expectedProject(v,f)&&v.home&&v.tabs===0)
 await until('provider-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='provider-metadata')return false;throw e}},20000)
 await challenge('custom');record('acl-custom')
 ck(await E('('+observe+')('+JSON.stringify({project:f.project,rows:f.rows,plans:p})+',('+bindEventReceiver+'))'),'event-receiver');await canary(1);record('transport-before')
 await begin(0);await click('.workspace-heading .workspace-new')
 await wait('legacy-start',v=>expectedProject(v,f)&&v.tabs===1&&equal(v.activePid,[legacyPid])&&options(v)&&v.model.value===A&&v.effort.value==='medium'&&absent(v))
 await finish(0)
 await phase(1,v=>old(v)&&v.model.value===A&&v.effort.value==='medium'&&absent(v))
 await phase(2,v=>old(v)&&v.effort.value==='low'&&v.model.value===A&&absent(v))
 // Real keyboard selection of effort, not a JS change; exact source model
 // and scope in the one synthetic switch ACK. No genuine provider routing.
 await click('.session-model-search-toggle')
 await wait('keyboard',v=>v.search.focused&&v.search.visible)
 await host.key('Tab');await wait('keyboard',v=>v.model.focused&&v.model.ink)
 await host.key('Tab');await wait('keyboard',v=>v.toggle.focused&&v.toggle.ink)
 await host.key('Tab');await wait('keyboard',v=>v.effort.focused&&v.effort.ink&&v.effort.value==='low')
 await begin(3);await host.key('ArrowDown');await transport(t=>t.phase?.held===true)
 await wait('legacy-effort-ack',v=>old(v)&&v.busy&&absent(v))
 await release();await wait('legacy-effort-ack',v=>old(v)&&!v.busy&&v.model.value===A&&v.effort.value==='medium'&&absent(v));await finish(3)
 await phase(4,v=>old(v)&&confirmed(v,B,'medium')&&!v.pin.disabled)
 await begin(5);await click('.primary-provider-pin');await transport(t=>t.phase?.held===true)
 await wait('legacy-restart',v=>old(v)&&v.busy&&absent(v));await release()
 await wait('legacy-restart',v=>rep(v)&&v.pin.checked==='true'&&absent(v));await finish(5)
 await phase(6,v=>rep(v)&&v.effort.value==='medium'&&absent(v))
 await phase(7,v=>rep(v)&&confirmed(v,A,'medium'))
 // Real second New action; synthetic start ACK is held while the original
 // actual registered Tauri listeners consume genuine-shaped fixture events.
 await begin(8);await click('.new-tab-button');await transport(t=>t.phase?.held===true)
 await wait('fresh-preack',v=>rep(v)&&v.tabs===1)
 for(let n=0;n<p[8].events.length;n++){await emit();await wait('fresh-preack',v=>rep(v)&&v.tabs===1)}
 await transport(t=>t.phase?.held===true&&t.phase.bootDone===1&&t.phase.events===3)
 await release();await wait('fresh-preack',v=>fresh(v)&&v.tabs===2&&confirmed(v,B,'medium'));await finish(8)
 await phase(9,v=>fresh(v)&&confirmed(v,B,'medium'))
 await phase(10,v=>handoff(v)&&absent(v)&&v.effort.disabled===true)
 await phase(11,v=>handoff(v)&&absent(v)&&v.effort.disabled===true)
 await phase(12,v=>handoff(v)&&confirmed(v,A,'low'))
 await phase(13,v=>handoff(v)&&confirmed(v,A,'low'))
 // Min supported window width: actual native resize, no CSS/DOM mutation.
 await host.resize(1000,650);await paint()
 await wait('narrow',v=>handoff(v)&&v.width>=850&&v.width<=1100&&v.height>=540&&v.height<=760&&confirmed(v,A,'low'))
 await click('.session-model-search-toggle');await wait('keyboard',v=>v.search.focused&&v.search.visible)
 await host.key('Tab');await wait('keyboard',v=>v.model.focused&&v.model.ink&&confirmed(v,A,'low'))
 await host.key('Escape');await wait('keyboard',v=>v.toggle.focused&&confirmed(v,A,'low'));record('narrow-keyboard')
 ck(await E('window.__providerProof.seal()'),'ipc');await canary(2);await f.verify();const t=await transport(t=>t.sealed&&t.index===p.length&&t.canaries===2&&t.pending===0)
 ck(equal(t.completed,p.map(x=>x.name))&&equal(t.syntheticOps,p.filter(x=>x.op).map(x=>x.name))&&equal(t.allReads,p.flatMap(x=>(x.reads??[]).map(()=>x.name)))&&equal(t.eventCount,p.flatMap(x=>(x.events??[]).map(()=>x.name))),'ipc')
 record('transport-after');await challenge('fallback');record('acl-fallback')
 return {nativeAclCanaries:native?4:0,transportCanaries:2,syntheticStarts:2,syntheticRestart:1,syntheticEffortSwitch:1,syntheticEvents:t.eventCount.length,normalFixtureReads:t.allReads.length,normalBootstrapRefreshes:p.reduce((n,x)=>n+(x.bootstrap??0),0),legacyNoFalseBadge:true,effortOnlyNoBadge:true,sameModelAckNoBadge:true,restartNoFalseBadge:true,modelRecordExactProvider:true,preAckSnapshotEffortPreserved:true,staleScopeAndWatermarkIgnored:true,handoffClearsThenExactModel:true,visibleExactBadgeAndAria:true,narrowKeyboardFocus:true,unexpectedRouteIpc:0,fixtureFilesUnchanged:true}
}
