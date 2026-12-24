import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
import {focusRestorePass} from './same-answer-receipt.mjs'
const ck=(b,c)=>{if(!b)throw Error('same-answer-'+c)}
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const mark='# isolated synthetic same-session answer contract\n'
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
const created='2026-12-01T10:00:00Z',timestamp='2026-12-02T10:00:00Z',base=Date.UTC(2026,11,24,12)
const old=(n)=>({text:n===1?'__LONG_CROP__':'Earlier answer '+n,provider:'older-provider',model:'older-model-'+n,usage:{input:10+n,cacheRead:2,cacheWrite:0,output:1},duration:1000+n,ttft:10,timing:{requestMs:1000+n,firstTokenMs:10}})
export const aAnswer={text:'Exact selected answer A',provider:'provider-a',model:'model-a',usage:{input:101,cacheRead:20,cacheWrite:0,output:3},duration:1234.5,ttft:250.25,timing:{requestMs:1234.5,firstTokenMs:250.25},timingUi:['250.3 ms','1.2 s'],tokensUi:['121','20','0','3']}
export const bAnswer={text:'Exact selected answer B',provider:'provider-b',model:'model-b',usage:{input:202,cacheRead:30,cacheWrite:0,output:4},duration:5200,ttft:6000,timing:{requestMs:5200},timingUi:['Not recorded','5.2 s'],tokensUi:['232','30','0','4']}
export const cAnswer={text:'Exact selected answer C',provider:'provider-c',model:'model-c',usage:{input:303,cacheRead:40,cacheWrite:0,output:5},ttft:80,timing:null,timingUi:['Not recorded','Not recorded'],tokensUi:['343','40','0','5']}
export const secondAnswer={text:'Other session latest answer',provider:'provider-other',model:'model-other',usage:{input:17,cacheRead:3,cacheWrite:0,output:2},duration:3000,ttft:90,timing:{requestMs:3000,firstTokenMs:90},timingUi:['90 ms','3 s'],tokensUi:['20','3','0','2']}
const cRevision=n=>({...cAnswer,text:n===0?cAnswer.text:n===1?'Revision one answer C':'Final fresh answer C'})
export const answerRows=n=>[...Array.from({length:6},(_,i)=>old(i)),aAnswer,bAnswer,cRevision(n)]
const rawText=r=>r.text==='__LONG_CROP__'?'x'.repeat(131071)+'😀 end':r.text
const wireText=r=>r.text==='__LONG_CROP__'?'x'.repeat(131071):r.text
export function expectedPreview(r,partial=false){return {body:r.text,timestamp,authorModel:{id:r.model,provider:r.provider},recordedTokens:r.usage,recordedTiming:r.timing,partial,cropped:r.text==='__LONG_CROP__'}}
export function expectedBatch(n){return {answers:answerRows(n).slice(-8).map(r=>expectedPreview(r,true)),partial:true,olderOmitted:true}}
export function expectedArgs(r,recent=false){return {path:r.filePath,expectedId:r.id,expectedProjectKey:r.projectKey,expectedCreatedAt:r.createdAt,...(recent?{recentAnswers:true}:{})}}
export const staleError={code:'session_answers_read_failed',message:'Не удалось прочитать сохранённый ответ',details:'Сохранённая сессия больше не соответствует выбранной'}
const reply=(r,reason='stop',tool=false)=>({type:'message',id:'same-source-id',timestamp,duration:999999,message:{role:'assistant',content:[{type:'thinking',thinking:'PRIVATE_SYNTHETIC_THINKING'},{type:'text',text:rawText(r)},...(tool?[{type:'toolCall',name:'fixture'}]:[])],provider:r.provider,model:r.model,stopReason:reason,duration:r.duration,ttft:r.ttft,usage:r.usage}})
export const projectPlan=root=>({project:join(root,'workspace','Comparison')})
async function stamp(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')}
function journal(r,n,second=false){
 const header={type:'session',version:3,id:r.id,cwd:r.cwd,timestamp:r.createdAt,title:r.title,titleSource:'user'}
 const user={type:'message',timestamp,message:{role:'user',content:[{type:'text',text:'Synthetic comparison question'}]}}
 const answers=second?[secondAnswer]:answerRows(n)
 const later=[{type:'model_change',model:'later-provider/later-model'},reply({...secondAnswer,text:'LATER_ABORTED',provider:'later',model:'later'},'aborted'),reply({...secondAnswer,text:'LATER_TOOL',provider:'tool',model:'tool'},'stop',true),{type:'model_change',model:'unrelated/later'}]
 return [header,user,...answers.map(a=>reply(a)),...later].map(x=>JSON.stringify(x)).join('\n')+'\n'+(second?'':'{malformed synthetic record}\n')
}
export async function makeFixture(root,settings){
 const {project}=projectPlan(root),workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log')
 await mkdir(project,{mode:0o700});await mkdir(join(project,'.omp'),{mode:0o700});await mkdir(join(project,'.omp','agents'),{mode:0o700})
 ck(same(await realpath(project),project),'fixture')
 const key=windows?project.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():project.replace(/\/+$/,'')
 const row=(id,title,file,updatedAt,createdAt=created)=>({id,title,cwd:project,projectKey:key,filePath:join(sessions,file),pinnedTitle:null,parentSessionPath:null,createdAt,updatedAt,model:'unrelated/later',thinkingLevel:null,configuredThinkingLevel:null,source:'omp',hasMessages:true,primaryProviderPinned:false})
 const rows=[row('answer-a','Comparison A','answer-a.jsonl',base),row('answer-b','Comparison B','answer-b.jsonl',base-2000)]
 const revisions=[rows[0],{...rows[0],title:'Comparison A revision one',updatedAt:base+2000},{...rows[0],title:'Comparison A revision two',updatedAt:base+4000}]
 const replacement={...rows[0],id:'replacement-a',createdAt:'2026-12-03T10:00:00Z',title:'Replacement identity',updatedAt:base+1000}
 const stale={...revisions[2],id:'stale-replacement-a',createdAt:'2026-12-04T10:00:00Z',title:'Stale header only',updatedAt:base+6000}
 let current=revisions[0],rev=0,arrived=false,astamp,bstamp=null
 const write=async(r,n,second,create=false)=>{await writeFile(r.filePath,journal(r,n,second),{flag:create?'wx':'w',mode:0o600});const t=new Date(r.updatedAt);await utimes(r.filePath,t,t);ck(Math.trunc((await lstat(r.filePath)).mtimeMs)===r.updatedAt,'fixture');return stamp(r.filePath)}
 astamp=await write(current,0,false,true);const fixed=await Promise.all([settings,cfg].map(stamp))
 const verify=async(loaded=true)=>{
  ck(equal(await Promise.all([settings,cfg].map(stamp)),fixed)&&await stamp(current.filePath)===astamp&&(!arrived||await stamp(rows[1].filePath)===bstamp),'settings')
  ck(equal((await readdir(sessions)).sort(),arrived?['answer-a.jsonl','answer-b.jsonl']:['answer-a.jsonl'])&&equal(await readdir(workspace),['Comparison'])&&equal(await readdir(project),['.omp'])&&equal(await readdir(join(project,'.omp')),['agents'])&&!(await readdir(join(project,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'history')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 const catalog=()=>arrived?[current,rows[1]]:[current]
 const update=async(next,n)=>{await verify();astamp=await write(next,n,false);current=next;rev=n;await verify()}
 return {project,rows,revisions,replacement,stale,catalog,verify,get current(){return current},get revision(){return rev},
  async arrive(){await verify();ck(!arrived,'fixture');bstamp=await write(rows[1],0,true,true);arrived=true;await verify()},
  async replace(){ck(arrived&&current===revisions[0],'fixture');await update(replacement,0)},
  async restoreA(){ck(current===replacement,'fixture');await update(revisions[0],0)},
  async freshness(n){ck((n===1||n===2)&&current===revisions[n-1],'fixture');await update(revisions[n],n)},
  async staleHeader(){ck(current===revisions[2],'fixture');await update(stale,2)},
  async restoreFinal(){ck(current===stale,'fixture');await update(revisions[2],2)}
 }
}
// Actual locked Tauri 2.13.1 event receiver. Single exact, already registered
// single-instance handler; no event emission permission and no React state write.
export function bindEventReceiver(win){
 const fnName='__internal_unstable_listeners_function_id__',mapName='__internal_unstable_listeners_object_id__',eventNames=['single-instance']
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

export function observe(f,bind){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='same-answer-proof',receiver=bind(window)
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__sameAnswerProof||!receiver?.valid())return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,fault=null,pending=0,background=0,reads=null,refresh=null,readCalls=0,readDone=0,errors=0,refreshCalls=0,refreshDone=0,canarySent=0,canaries=0,canaryPending=false,held=null
 const readTrace=[],refreshTrace=[]
 const fail=reason=>{bad++;fault??=reason}
 const deny=(reason='unknown-command')=>{fail(reason);return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')fail('protocol-fallback');return Reflect.apply(warn,this,a)}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 const expand=x=>x?.answers?{...x,answers:x.answers.map(expand)}:x?.body==='__LONG_CROP__'?{...x,body:'x'.repeat(131071)}:x
 const exactRow=(actual,r)=>actual?.id===r.id&&actual.filePath===r.filePath&&actual.cwd===r.cwd&&actual.projectKey===r.projectKey&&actual.createdAt===r.createdAt&&actual.updatedAt===r.updatedAt&&actual.title===r.title&&actual.hasMessages===true
 const forward=(args,expectedError,consume)=>{
  pending++
  let p;try{p=Promise.resolve(Reflect.apply(original,window,args))}catch{pending--;return deny('dispatch')}
  return p.then(r=>{
   if(r?.headers?.get('Tauri-Response')!==(expectedError?'error':'ok')||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny('response-header')}
   const json=r.json.bind(r);let used=false
   r.json=async()=>{if(used){fail('duplicate-response');return null}used=true;try{return await consume(await json())}catch{fail('response-body');return null}finally{pending--}}
   return r
  },()=>{pending--;return deny('dispatch')})
 }
 const interceptor=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny('transport')
  let cmd,args;try{cmd=decodeURIComponent(u.slice(prefix.length));args=JSON.parse(a[1].body)}catch{return deny('transport')}
  if(safe.has(cmd)){
   if(++background>400)return deny('background-bound')
   if(cmd==='read_project_launch_declaration'&&!same(args,{path:f.project,workspaceKey:f.projectKey})||cmd==='read_project_git_checkout'&&!same(args,{workspacePath:f.project})||cmd==='sample_resource_health'&&!same(args,{workspacePath:f.project})&&!same(args,{workspacePath:null}))return deny('metadata-shape')
   try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny('dispatch'))}catch{return deny('dispatch')}
  }
  if(cmd==='plugin:app|version'&&u===versionUri){
   if(!canaryPending||canarySent!==canaries||!same(args,{}))return deny('canary')
   canarySent++;return forward(a,false,async v=>{if(v!=='0.11.10')fail('canary');else canaries++;return v})
  }
  if(cmd==='bootstrap'){
   if(!refresh||refresh.sent||!refresh.triggered||!same(args,{}))return deny('refresh-shape')
   refresh.sent=true;refreshCalls++
   return forward(a,false,async v=>{
    if(!Array.isArray(v?.sessions)||v.sessions.length!==refresh.expected.length||!refresh.expected.every(r=>v.sessions.some(s=>exactRow(s,r)))||!Array.isArray(v?.workspaces)||!v.workspaces.some(w=>w.path===f.project))fail('refresh-body')
    else {refreshDone++;refreshTrace.push(refresh.name)}
    refresh=null;return v
   })
  }
  if(cmd==='read_saved_answer_preview'){
   if(!reads)return deny('unarmed-read')
   const op=reads.find(x=>!x.sent&&same(args,x.args));if(!op)return deny('read-shape')
   op.sent=true;readCalls++
   return forward(a,op.error===true,async v=>{
    if(!same(v,expand(op.body)))fail('read-body')
    else if(op.error)errors++
    if(op.hold){
     if(held){fail('hold-state');return v}
     await new Promise(resolve=>{held={name:op.name,release:resolve}})
    }
    op.done=true;readDone++;readTrace.push(op.name);if(reads.every(x=>x.done))reads=null;return v
   })
  }
  return deny()
 }
 window.fetch=interceptor;window.console.warn=guard
 const installed=()=>window.fetch===interceptor&&window.console.warn===guard&&receiver.valid()
 const ready=()=>installed()&&!bad&&pending===0&&!reads&&!refresh&&!held&&!canaryPending&&readCalls===readDone&&refreshCalls===refreshDone&&canarySent===canaries
 const readButton=()=>document.querySelector('.answer-comparison-read-captured')
 let node=null,opener=null,trace=null
 const traceRecord=(kind,e)=>{
  if(!trace)return
  const key=e.key===' '?'Space':e.key
  if(trace.kind==='mouse'){
   if(!['pointerdown','pointerup','click'].includes(kind))return
   if(kind!=='click'&&e.button!==0){fail('pointer-trust');return}
  }else if(!['keydown','keyup'].includes(kind)||key!==trace.kind)return
  if(!e.isTrusted||!document.hasFocus()||trace.events.length>=256){fail('gesture-trust');return}
  const target=e.target===node?'old':e.target===readButton()?'new':e.target===document.querySelector('.answer-comparison-panel')?'panel':'other'
  const active=document.activeElement===node?'old':document.activeElement===readButton()?'new':document.activeElement===document.querySelector('.answer-comparison-panel')?'panel':'other'
  trace.events.push({kind,target,active,repeat:e.repeat===true,oldConnected:node?.isConnected===true,readCalls,readDone,newEnabled:!!readButton()&&!readButton().disabled,held:held!==null})
 }
 for(const kind of ['pointerdown','pointerup','click','keydown','keyup'])document.addEventListener(kind,e=>traceRecord(kind,e),true)
 window.__sameAnswerProof=Object.freeze({
  canary(){if(!ready()||canaries>=2)return false;const next=canaries+1;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canarySent!==next||canaries!==next)fail('canary')}catch{fail('canary')}finally{canaryPending=false}})();return true},
  armRead(ops){if(!ready()||canaries!==1||!Array.isArray(ops)||ops.length<1||ops.length>2||readCalls+ops.length>6)return false;reads=ops.map(op=>({...op,sent:false,done:false}));return true},
  armRefresh(name,expected){if(!installed()||bad||refresh||canaryPending||canaries!==1||refreshCalls>=5||!Array.isArray(expected)||!(ready()||held!==null&&pending===1))return false;refresh={name,expected,sent:false,triggered:false};return true},
  refresh(){if(!installed()||bad||!refresh||refresh.triggered)return false;refresh.triggered=true;return receiver.emit({event:'single-instance',payload:{workspace:null,error:null}})},
  release(){if(!installed()||bad||refresh||!held)return false;const r=held.release;held=null;r();return true},
  rememberOpener(){if(opener||!document.querySelector('.answer-comparison-trigger'))return false;opener=document.querySelector('.answer-comparison-trigger');return true},
  sameOpener(){return !!opener&&opener.isConnected&&opener===document.querySelector('.answer-comparison-trigger')&&document.querySelectorAll('.answer-comparison-trigger').length===1},
  armGesture(kind){if(!installed()||bad||trace||!['mouse','Space','Enter'].includes(kind)||!readButton()||readButton().disabled)return false;node=readButton();trace={kind,events:[]};return true},
  gesture(){return trace?{...trace,events:trace.events.map(x=>({...x})),oldConnected:node?.isConnected===true,sameNode:node===readButton(),newEnabled:!!readButton()&&!readButton().disabled}:null},
  stopGesture(){if(!trace||bad)return false;trace=null;node=null;return true},
  read(){return {installed:installed(),bad,fault,pending,ready:ready(),readCalls,readDone,errors,readTrace:[...readTrace],refreshCalls,refreshDone,refreshTrace:[...refreshTrace],held:held?.name??null,armed:!!reads,refreshArmed:!!refresh,canaries,canarySent,canaryPending,background}}
 })
 return installed()
}
export function surface(){
 const visible=e=>{if(!e||!e.getClientRects().length)return false;for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return false}const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))}
 const nontransparent=c=>typeof c==='string'&&c!==''&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)&&!/\/\s*0(?:\.0+)?%?\s*\)/.test(c)
 const glyph=(owner,viewport=false,within=null)=>{
  if(!owner||!owner.getClientRects().length||(within&&!within.contains(owner)))return false
  const walker=document.createTreeWalker(owner,NodeFilter.SHOW_TEXT);let nodes=0
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   if(!n.nodeValue.trim())continue;if(++nodes>128)return false
   const parent=n.parentElement;if(!parent)return false
   const c=getComputedStyle(parent);if(!nontransparent(c.color)||!nontransparent(c.webkitTextFillColor||c.color))return false
   const clip={left:0,right:innerWidth,top:0,bottom:innerHeight}
   for(let v=parent;v;v=v.parentElement){
    const st=getComputedStyle(v);if(st.visibility!=='visible'||st.display==='none'||!(Number(st.opacity)>0))return false;if([st.clipPath,st.webkitClipPath].some(x=>typeof x==='string'&&x.trim()!==''&&x.trim()!=='none'))return false
    if(viewport){const clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x),x=v===within||clipped(st.overflowX),y=v===within||clipped(st.overflowY)
     if(x||y){const b=v.getBoundingClientRect(),l=b.left+v.clientLeft,t=b.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
    }
   }
   const range=document.createRange();range.selectNodeContents(n);const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0)
   if(!rects.length||rects.some(r=>![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)))return false
   if(viewport&&rects.some(r=>r.left<clip.left-1||r.right>clip.right+1||r.top<clip.top-1||r.bottom>clip.bottom+1||!parent.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))))return false
  }
  return nodes>0
 }

 const modal=document.querySelector('.answer-comparison-panel'),active=document.activeElement,opener=document.querySelector('.workspace-recent-heading button[aria-haspopup="dialog"]'),search=modal?.querySelector('.answer-comparison-filter input'),filter=modal?.querySelector('.answer-comparison-filter span'),submit=modal?.querySelector('footer button'),help=[...(modal?.querySelectorAll(':scope > p.field-help')??[])]
 const ink=e=>!!e&&active===e&&e.matches(':focus-visible')&&visible(e)&&Object.values(outline(e)).every(Boolean)
 // The four sampled outside strokes must differ from the actual composed
 // background by at least 3:1. Only plain known color layers are admitted;
 // gradients, unparseable colors, unknown paint/compositing fail closed.
 const cssColor=c=>{
  if(c==='transparent')return [0,0,0,0]
  const m=String(c).match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if(!m)return null
  const v=[Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])]
  return v.every(Number.isFinite)&&v.slice(0,3).every(x=>x>=0&&x<=255)&&v[3]>=0&&v[3]<=1?v:null
 }
 const luminance=c=>c.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0)
 const noEffect=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const background=(hit,px,py)=>{
  const layers=[]
  for(let p=hit;p;p=p.parentElement){
   const s=getComputedStyle(p),c=cssColor(s.backgroundColor)
   if(!c||s.backgroundImage!=='none'||s.backgroundBlendMode!=='normal'||s.mixBlendMode!=='normal'||Number(s.opacity)!==1||!noEffect(s.filter)||!noEffect(s.backdropFilter)||!noEffect(s.webkitBackdropFilter)||!noEffect(s.maskImage)||!noEffect(s.webkitMaskImage)||!noEffect(s.clipPath)||!noEffect(s.webkitClipPath)||/\binset\b/.test(s.boxShadow))return null
   if(['::before','::after'].some(pseudo=>!['none','normal'].includes(getComputedStyle(p,pseudo).content)))return null
   if(c[3]>0){
    // Samples must lie in the ordinary painted background, not in an
    // unknown border layer or beyond the actual content/padding box.
    const r=p.getBoundingClientRect(),l=parseFloat(s.borderLeftWidth),t=parseFloat(s.borderTopWidth),rr=parseFloat(s.borderRightWidth),bb=parseFloat(s.borderBottomWidth)
    if(![l,t,rr,bb].every(Number.isFinite)||px<r.left+l||px>=r.right-rr||py<r.top+t||py>=r.bottom-bb||!['border-box','padding-box'].includes(s.backgroundClip))return null
    layers.push(c)
   }
   if(c[3]===1)break
  }
  if(!layers.length||layers.at(-1)[3]!==1)return null
  let color=layers.pop().slice(0,3)
  while(layers.length){const c=layers.pop();color=color.map((x,i)=>c[i]*c[3]+x*(1-c[3]))}
  return color
 }
 // The scoped R3 CSS intentionally paints this opener even when WebKit's
 // programmatically restored focus has no :focus-visible pseudo-state.
 const outline=e=>{
  const none={style:false,width:false,offset:false,color:false,bounds:false,sides:false,contrast:false}
  if(!e||!e.isConnected)return none
  const s=getComputedStyle(e),b=e.getBoundingClientRect(),width=parseFloat(s.outlineWidth),offset=parseFloat(s.outlineOffset),extent=width+offset
  const style=s.outlineStyle==='solid',two=width===2,off=offset===2
  // The isolated app uses the stock dark theme; never infer a ring from color alone.
  const col=s.outlineColor.replace(/\s+/g,'').toLowerCase(),accent=s.getPropertyValue('--accent').trim().toLowerCase()
  const fg=cssColor(s.outlineColor),color=nontransparent(s.outlineColor)&&!!fg&&fg[0]===185&&fg[1]===242&&fg[2]===124&&fg[3]===1&&accent==='#b9f27c'&&['rgb(185,242,124)','rgba(185,242,124,1)'].includes(col)
  let finite=[b.left,b.right,b.top,b.bottom,b.width,b.height,extent].every(Number.isFinite)&&b.width>0&&b.height>0&&extent>0
  const clip={left:0,right:innerWidth,top:0,bottom:innerHeight},clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
  let ordinaryClip=true
  for(let v=e;v;v=v.parentElement){
   const st=getComputedStyle(v)
   // A clip-path can hide the whole outside stroke while all hit samples
   // return an ancestor. The stock opener route uses no such clipping.
   if([st.clipPath,st.webkitClipPath,st.maskImage,st.webkitMaskImage,st.filter].some(x=>typeof x==='string'&&x.trim()!==''&&x.trim()!=='none')||Number(st.opacity)!==1)ordinaryClip=false
   if(v===e)continue
   const x=clipped(st.overflowX),y=clipped(st.overflowY)
   if(x||y){const r=v.getBoundingClientRect(),l=r.left+v.clientLeft,t=r.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
  }
  const bounds=finite&&ordinaryClip&&b.left-extent>=clip.left-1&&b.right+extent<=clip.right+1&&b.top-extent>=clip.top-1&&b.bottom+extent<=clip.bottom+1
  // The actual nontransparent computed stroke must have unoccluded middle
  // samples on all four sides. Hit-test cannot prove raster pixels; it rejects
  // a covered or out-of-viewport side rather than equating a CSS rule with ink.
  const delta=offset+width/2,x=(b.left+b.right)/2,y=(b.top+b.bottom)/2
  let contrast=finite&&color&&delta>0&&s.boxShadow==='none'&&s.mixBlendMode==='normal'
  const sides=finite&&delta>0&&[[x,b.top-delta],[x,b.bottom+delta],[b.left-delta,y],[b.right+delta,y]].every(([px,py])=>{
   if(px<clip.left||px>=clip.right||py<clip.top||py>=clip.bottom){contrast=false;return false}
   const hit=document.elementFromPoint(px,py)
   if(!hit||!(hit===e||e.contains(hit)||hit.contains(e))){contrast=false;return false}
   // All stock samples are outside the control. Only its actual containing
   // background may establish contrast; never substitute an unrelated hit.
   const bg=hit!==e&&hit.contains(e)?background(hit,px,py):null,a=fg?luminance(fg):0,z=bg?luminance(bg):0
   if(!bg||!fg||(Math.max(a,z)+.05)/(Math.min(a,z)+.05)<3)contrast=false
   return true
  })
  return {style,width:two,offset:off,color,bounds,sides,contrast}
 }
 const control=e=>{if(!visible(e))return false;const s=getComputedStyle(e);return nontransparent(s.color)&&nontransparent(s.webkitTextFillColor||s.color)}
 const owner=e=>({text:e?.innerText??null,glyph:glyph(e,true),visible:visible(e),focused:active===e,ink:ink(e),disabled:e?.disabled??null})
 const group=(s,selector)=>{const dl=s.querySelector(selector);if(!dl)return null;const p=document.getElementById(dl.getAttribute('aria-labelledby')??'');return {label:owner(p),associated:!!p&&p.parentElement===dl.parentElement&&p.id===dl.getAttribute('aria-labelledby'),rows:[...dl.children].map(d=>({dt:owner(d.querySelector('dt')),dd:owner(d.querySelector('dd'))}))}}
 const selection=sel=>({value:sel?.value??null,visible:control(sel),focused:active===sel,ink:ink(sel),disabled:sel?.disabled??null,options:[...(sel?.options??[])].map(o=>({value:o.value,text:o.textContent,disabled:o.disabled}))})
 const single=modal?.querySelector('.answer-comparison-filter select'),mode=[...(modal?.querySelectorAll('.answer-comparison-mode button')??[])],top=[...(modal?.querySelectorAll(':scope > p[role=status]')??[])]
 const sides=[...(modal?.querySelectorAll('.answer-comparison-side')??[])].map(s=>{const sel=s.querySelector('select'),head=s.querySelector('h3'),model=s.querySelector('.answer-comparison-model'),body=s.querySelector('pre');return {heading:owner(head),select:{value:sel?.value??null,visible:control(sel),focused:active===sel,ink:ink(sel),disabled:sel?.disabled??null,associated:!!head&&head.id===sel?.getAttribute('aria-labelledby')&&head.id===s.getAttribute('aria-labelledby'),options:[...(sel?.options??[])].map(o=>({value:o.value,text:o.textContent,disabled:o.disabled}))},path:owner(s.querySelector('bdi.answer-comparison-path')),model:owner(model),modelExact:owner(model?.querySelector('bdi')),tokens:group(s,'.answer-comparison-tokens'),timings:group(s,'.answer-comparison-timings'),body:owner(body),bodyLabel:body?.getAttribute('aria-label')??null,statuses:[...s.querySelectorAll('[role=status]')].map(owner)}})
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),documentFocused:document.hasFocus(),homeReady:!!document.querySelector('.runtime-pill.is-ready'),terminalPanes:document.querySelectorAll('.terminal-pane').length,activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1]),opener:{...owner(opener),focusVisible:opener?.matches(':focus-visible')===true,outline:outline(opener)},modal:!!modal,valid:modal?.getAttribute('role')==='dialog'&&modal.getAttribute('aria-modal')==='true',title:owner(modal?.querySelector('h2')),project:owner(modal?.querySelector('.settings-header bdi')),help:help.map(owner),filter:owner(filter),filterAssociated:!!filter&&filter.closest('label')?.contains(search)===true,search:{focused:active===search,visible:control(search)},submit:owner(submit),sides,single:{...selection(single),label:owner(single?.closest('label')?.querySelector('span')),associated:!!single&&single.closest('label')?.querySelector('span')?.innerText==='Choose a session'},singlePath:owner(modal?.querySelector(':scope > bdi.answer-comparison-path')),mode:mode.map(e=>({...owner(e),pressed:e.getAttribute('aria-pressed')})),top:top.map(owner),selectCount:modal?.querySelectorAll('select').length??0,activeInModal:!!modal&&modal.contains(active),activeTag:active?.tagName??null,openerCount:document.querySelectorAll('.answer-comparison-trigger').length,noSessionsEmpty:!!document.querySelector('.workspace-recent .inline-empty')}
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('same-answer-foreground')}
}

const timingLabels=['First token','Full request'],tokensLabels=['Input including cache','Cache read','Cache write','Output']
const timingScope='Measurements saved by OMP for loaded completed answers. The first token may not be the first visible text. Request time is not total turn time.'
const partialLabel='The history was only partially read. A newer answer may not be shown.'
const unavailable='The session could not be read or is no longer available.'
const olderLabel='Earlier answers found in the read regions are omitted: the capture contains at most eight answers.'
const captureHelp='Choose two different answers from the captured history. Selecting an answer does not reread the file.'
const changedLabel='The saved history changed. Read recent answers again.'
export function exactGroup(g,label,terms,values){
 return g?.associated===true&&g.label?.text===label&&Array.isArray(g.rows)&&g.rows.length===terms.length&&g.rows.every((r,i)=>r.dt?.text===terms[i]&&r.dd?.text===values[i])
}
export function glyphGroup(g){return g?.label?.glyph===true&&g.label.visible===true&&g.rows.every(r=>r.dt?.glyph===true&&r.dt.visible===true&&r.dd?.glyph===true&&r.dd.visible===true)}
export function exactSide(s,r,side){
 return s?.heading?.text===side&&s.select?.associated===true&&s.select.value===r.filePath&&s.path?.text===r.filePath&&s.model?.text==='Model for this answer: '+r.provider+' / '+r.model&&s.modelExact?.text===r.provider+' / '+r.model&&s.body?.text===r.text&&s.bodyLabel===side&&exactGroup(s.tokens,'Tokens recorded by OMP (not a quota):',tokensLabels,r.tokensUi)&&exactGroup(s.timings,'Timings recorded by OMP:',timingLabels,r.timingUi)&&equal(s.statuses.map(x=>x.text),r.partial?[partialLabel]:[])
}
export function exactCapturedSide(s,r,side,ordinal){
 return s?.heading?.text===side&&s.select?.associated===true&&s.select.value===String(ordinal)&&s.model?.text==='Model for this answer: '+r.provider+' / '+r.model&&s.modelExact?.text===r.provider+' / '+r.model&&s.body?.text===r.text&&s.bodyLabel===side&&exactGroup(s.tokens,'Tokens recorded by OMP (not a quota):',tokensLabels,r.tokensUi)&&exactGroup(s.timings,'Timings recorded by OMP:',timingLabels,r.timingUi)&&equal(s.statuses.map(x=>x.text),[])
}
export function focusRestoreSample(v,projectIdentity,afterScroll){
 const o=v.opener??{},r=o.outline??{}
 return {afterScroll:afterScroll===true,documentFocused:v.documentFocused===true,homeReady:v.homeReady===true,projectIdentity:projectIdentity===true,modalClosed:v.modal===false,openerFocused:o.focused===true,openerVisible:o.visible===true,openerGlyph:o.glyph===true,openerEnabled:o.disabled===false,outlineStyle:r.style===true,outlineWidth:r.width===true,outlineOffset:r.offset===true,outlineColor:r.color===true,outlineBounds:r.bounds===true,outlineSides:r.sides===true,outlineContrast:r.contrast===true,focusVisible:o.focusVisible===true}
}
const legacy=(row,answer,partial)=>({...answer,filePath:row.filePath,partial})
const recentOp=(name,row,rev,hold=false)=>({name,args:expectedArgs(row,true),body:expectedBatch(rev),hold})
export function validGesture(g,kind,stage,baseReads){
 if(!g||g.kind!==kind||!Array.isArray(g.events)||!g.events.length||g.events.length>256)return false
 const a=g.events,down=kind==='mouse'?'pointerdown':'keydown',up=kind==='mouse'?'pointerup':'keyup'
 if(a[0].kind!==down||a[0].target!=='old'||!a[0].oldConnected||a[0].readCalls!==baseReads||a[0].repeat)return false
 if(kind!=='mouse'&&a[0].active!=='old')return false
 if(a.some(x=>x.readCalls>baseReads+(kind==='Enter'?1:0)))return false
 const releases=a.filter(x=>x.kind===up)
 if(stage==='pressed')return releases.length===0
 if(g.oldConnected||g.sameNode||!g.newEnabled)return false
 if(stage==='retired')return releases.length===0
 if(stage==='enter-repeat')return kind==='Enter'&&releases.length===0&&a.some(x=>x.kind==='keydown'&&x.repeat&&x.newEnabled&&!x.oldConnected&&x.readDone===baseReads+1&&!x.held)
 if(stage==='released')return releases.length===1&&releases[0].oldConnected===false&&(kind!=='Enter'||a.some(x=>x.kind==='keydown'&&x.repeat&&x.newEnabled&&!x.oldConnected&&x.readDone===baseReads+1&&!x.held))
 return false
}
export async function exercise(host,exe,f,record,recordRestore=()=>{}){
 const M='.answer-comparison-panel',O='.answer-comparison-trigger',I=M+' .answer-comparison-filter input',S=M+' .answer-comparison-filter select',Read=M+' footer button',MC=M+' .answer-comparison-mode button',side=i=>M+' .answer-comparison-grid > .answer-comparison-side:nth-child('+(i+1)+')',sel=i=>side(i)+' select',group=(i,which)=>side(i)+' .answer-comparison-usage:has(.answer-comparison-'+which+')'
 const [A,B]=f.rows,E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),ipc=()=>E('window.__sameAnswerProof.read()'),gesture=()=>E('window.__sameAnswerProof.gesture()')
 const paint=async()=>{await E('(()=>{window.__sameFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__sameFrames=2));return true})()');await until('same-answer-paint',()=>E('window.__sameFrames===2'))}
 const wait=(tag,pred)=>until('same-answer-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const transport=async pred=>until('same-answer-transport',async()=>{const t=await ipc();ck(t?.installed,'event-receiver');ck(t.bad===0,'ipc-'+(t.fault??'unknown-command'));return pred(t)&&t},20000)
 const projectIdentity=v=>v.terminalPanes===0&&v.activeProject.includes(f.project)&&equal(v.projectPaths,[f.project])
 const sameProject=v=>v.shell&&projectIdentity(v)
 const clean=async(n,r,err=0,can=1)=>{await paint();await transport(t=>t.ready&&t.readCalls===n&&t.readDone===n&&t.refreshCalls===r&&t.refreshDone===r&&t.errors===err&&t.canaries===can);await f.verify()}
 const canary=async(n)=>{ck(await E('window.__sameAnswerProof.canary()'),'transport');await transport(t=>t.ready&&t.canaries===n)}
 const arm=async ops=>ck(await E('window.__sameAnswerProof.armRead('+JSON.stringify(ops)+')'),'ipc')
 const show=async s=>{ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'focus');await paint()}
 const showText=async(text,status=true)=>{ck(await E('(()=>{const a=[...document.querySelectorAll('+JSON.stringify(M+(status?' > p[role=status]':' > p.field-help'))+')].filter(x=>x.innerText==='+JSON.stringify(text)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'glyph');await paint()}
 const click=async s=>{await show(s);ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'focus');await host.click(s)}
 const focus=async(s,tag,pred)=>{await click(I);await wait('focus',x=>x.search.focused&&x.search.visible)
  const marker=()=>E('(()=>[...document.querySelectorAll(".answer-comparison-panel button,.answer-comparison-panel input,.answer-comparison-panel select,.answer-comparison-panel pre")].indexOf(document.activeElement))()')
  for(let n=0;n<12;n++){
   const targeted=await E('document.activeElement===document.querySelector('+JSON.stringify(s)+')')
   if(targeted){await show(s);await wait(tag,pred);return}
   const before=await marker();await host.key('Tab');await until('same-answer-focus',async()=>await marker()!==before,5000)
  }
  throw Error('same-answer-focus')
 }
 const choose=async(s,kind,i,target,steps,n,r)=>{
  const field=v=>kind==='single'?v.single:v.sides[i]?.select
  await focus(s,'focus',v=>field(v)?.focused&&field(v).ink&&field(v).visible&&field(v).associated)
  for(let k=0;k<steps;k++){
   const before=(await state());const prev=field(before).value
   await host.key('ArrowDown');await wait('selection',v=>field(v)?.value!==prev)
  }
  await wait('selection',v=>field(v)?.value===target);if(kind==='single'){await show(M+' > bdi.answer-comparison-path');await wait('glyph',v=>v.singlePath.text===target&&v.singlePath.glyph&&v.singlePath.visible);await show(S);await wait('glyph',v=>v.single.label.text==='Choose a session'&&v.single.label.glyph&&v.single.label.visible&&v.single.associated)}await clean(n,r)
 }
 const showSide=async(i,r,caption,ordinal=null)=>{
  const matched=v=>ordinal===null?exactSide(v.sides[i],r,caption):exactCapturedSide(v.sides[i],r,caption,ordinal)
  await wait('answer',v=>sameProject(v)&&matched(v))
  await show(side(i)+' > h3');await wait('glyph',v=>v.sides[i].heading.glyph)
  if(ordinal===null){await show(side(i)+' > bdi.answer-comparison-path');await wait('glyph',v=>v.sides[i].path.glyph)}
  await show(side(i)+' .answer-comparison-model');await wait('glyph',v=>v.sides[i].model.glyph&&v.sides[i].modelExact.glyph)
  await show(group(i,'tokens'));await wait('tokens',v=>glyphGroup(v.sides[i].tokens))
  await show(group(i,'timings'));await wait('timing',v=>glyphGroup(v.sides[i].timings))
  await show(side(i)+' .answer-comparison-text');await wait('glyph',v=>v.sides[i].body.text===r.text&&v.sides[i].body.glyph&&v.sides[i].body.visible)
  if(ordinal===null&&r.partial){await show(side(i)+' > p[role=status]');await wait('partial',v=>v.sides[i].statuses[0].glyph)}
 }
 const top=async text=>{await showText(text);await wait('glyph',v=>v.top.some(x=>x.text===text&&x.visible&&x.glyph))}
 const help=async text=>{await showText(text,false);await wait('glyph',v=>v.help.some(x=>x.text===text&&x.visible&&x.glyph))}
 const captured=v=>v.selectCount===3&&v.sides.length===2&&v.sides.every(s=>equal(s.select.options.map(x=>x.value),['','0','1','2','3','4','5','6','7'])&&s.select.associated&&s.select.options.slice(1).every((o,i)=>o.text.startsWith('Answer '+(i+1)+' · ')))
 const unCaptured=v=>v.selectCount===1&&v.sides.length===0
 const recent=v=>v.mode.length===2&&v.mode[0].pressed==='false'&&v.mode[1].pressed==='true'&&v.submit.text==='Read recent answers'
 const defaultMode=v=>v.mode.length===2&&v.mode[0].pressed==='true'&&v.mode[1].pressed==='false'&&v.submit.text==='Read answers'
 const scan=async(name)=>{ck(await E('window.__sameAnswerProof.armRefresh('+JSON.stringify(name)+','+JSON.stringify(f.catalog())+')'),'ipc');ck(await E('window.__sameAnswerProof.refresh()'),'events');await transport(t=>!t.refreshArmed&&t.refreshTrace.at(-1)===name);await paint();await f.verify()}
 const closeRestore=async()=>{await host.key('Escape');await paint();let v=await state();recordRestore(focusRestoreSample(v,projectIdentity(v),false));await show(O);await wait('close',v=>{const sample=focusRestoreSample(v,projectIdentity(v),true);recordRestore(sample);return focusRestorePass(sample)});ck(await E('window.__sameAnswerProof.sameOpener()'),'opener')}
 const reRead=async(name,n,revision,r)=>{await arm([recentOp(name,f.current,revision)]);await click(Read);await wait('capture',v=>sameProject(v)&&recent(v)&&captured(v));await clean(n,r)}
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>sameProject(v)&&!v.modal&&v.openerCount===1&&v.opener.text==='Compare saved answers'&&!v.noSessionsEmpty)
 await until('same-answer-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='same-answer-metadata')return false;throw e}},20000)
 ck(await E('('+observe+')('+JSON.stringify({project:f.project,projectKey:A.projectKey})+',('+bindEventReceiver+'))'),'event-receiver');await canary(1);await clean(0,0);record('transport-before')
 ck(await E('window.__sameAnswerProof.rememberOpener()'),'opener')
 await show(O);await wait('glyph',v=>v.opener.glyph&&v.opener.visible);await click(O)
 await wait('sole',v=>sameProject(v)&&v.valid&&v.title.text==='Compare saved answers'&&v.title.glyph&&v.project.text==='Comparison'&&v.project.glyph&&v.filter.text==='Filter by title, model or path'&&v.filter.glyph&&v.filterAssociated&&recent(v)&&v.mode[0].disabled&&v.mode[0].text==='Two sessions'&&v.mode[1].text==='One session'&&v.mode.every(x=>x.visible&&x.glyph)&&unCaptured(v)&&v.single.associated&&equal(v.single.options.map(x=>x.value),['',A.filePath])&&v.submit.disabled)
 await help('Choose one session in this project and read up to eight latest completed text answers found in the saved history. No terminal is started.')
 await choose(S,'single',0,A.filePath,1,0,0);record('sole-zero-read')
 await reRead('initial-recent',1,0,0);await top(partialLabel);await top(olderLabel);await help(captureHelp)
 await choose(sel(0),'side',0,'5',6,1,0);await wait('ordinal',v=>v.sides[1].select.options.find(o=>o.value==='5')?.disabled===true)
 await choose(sel(1),'side',1,'6',6,1,0);await wait('ordinal',v=>v.sides[0].select.options.find(o=>o.value==='6')?.disabled===true)
 await help(timingScope);await showSide(0,aAnswer,'First answer',5);await showSide(1,bAnswer,'Second answer',6);await clean(1,0);record('captured-ab-bounded')
 // Select C, not a new read: unique capture-local ordinal, invalid/missing timing.
 await focus(sel(1),'focus',v=>v.sides[1].select.focused&&v.sides[1].select.ink);await host.key('ArrowDown');await wait('ordinal',v=>v.sides[1].select.value==='7')
 await showSide(0,aAnswer,'First answer',5);await showSide(1,cAnswer,'Second answer',7);await clean(1,0);record('captured-c')
 // Actual file arrival and actual Rust bootstrap; modal capture and opener remain the same.
 await f.arrive();await scan('arrive-b')
 await wait('arrival',v=>sameProject(v)&&recent(v)&&!v.mode[0].disabled&&exactCapturedSide(v.sides[0],aAnswer,'First answer',5)&&exactCapturedSide(v.sides[1],cAnswer,'Second answer',7))
 ck(await E('window.__sameAnswerProof.sameOpener()'),'opener');await clean(1,1);record('arrival-stable')
 // Select Escape belongs to the native select; close from actual focus elsewhere.
 await focus(Read,'focus',v=>v.submit.focused&&v.submit.ink)
 await closeRestore();await clean(1,1);record('sole-opener-restored')
 await host.key('Enter');await wait('legacy-mode',v=>sameProject(v)&&v.modal&&defaultMode(v)&&v.selectCount===2&&v.sides.every(s=>s.select.value===''&&s.body.text===null))
 await choose(sel(0),'side',0,A.filePath,1,1,1)
 await choose(sel(1),'side',1,B.filePath,1,1,1)
 await arm([{name:'legacy-a',args:expectedArgs(A),body:expectedPreview(cAnswer,true)},{name:'legacy-b',args:expectedArgs(B),body:expectedPreview(secondAnswer,false)}])
 await click(Read);await wait('legacy',v=>sameProject(v)&&exactSide(v.sides[0],legacy(A,cAnswer,true),'First session')&&exactSide(v.sides[1],legacy(B,secondAnswer,false),'Second session'))
 await showSide(0,legacy(A,cAnswer,true),'First session');await showSide(1,legacy(B,secondAnswer,false),'Second session');await clean(3,1);record('legacy-two-exact')
 // Same-session mode, explicit pick but no read. R2 must retire the actual
 // held mouse target across a real identity ABA, not just compare stale state.
 await click(MC+':nth-child(2)');await wait('single',v=>recent(v)&&unCaptured(v)&&v.single.value==='')
 await choose(S,'single',0,A.filePath,1,3,1)
 await show(Read);ck(await E('window.__sameAnswerProof.armGesture("mouse")'),'gesture')
 let once=false
 await host.holdMouse(Read,async()=>{
  if(once)return false;once=true;await until('same-answer-gesture',async()=>validGesture(await gesture(),'mouse','pressed',3))
  await f.replace();await scan('aba-replace')
  await wait('aba',v=>recent(v)&&unCaptured(v)&&v.single.value===''&&v.submit.disabled)
  ck((await gesture()).oldConnected===false,'aba')
  await f.restoreA();await scan('aba-return')
  await wait('aba',v=>recent(v)&&unCaptured(v)&&v.single.value===A.filePath&&!v.submit.disabled)
  ck(validGesture(await gesture(),'mouse','retired',3),'aba');return true
 })
 await until('same-answer-gesture',async()=>validGesture(await gesture(),'mouse','released',3));await clean(3,3);ck(await E('window.__sameAnswerProof.stopGesture()'),'gesture');record('mouse-aba-no-read')
 // Actual held Space; same file identity, actual modifiedAt/revision change.
 await focus(Read,'focus',v=>v.submit.focused&&v.submit.ink);ck(await E('window.__sameAnswerProof.armGesture("Space")'),'gesture');once=false
 await host.holdSpace(async()=>{
  if(once)return false;once=true;await until('same-answer-gesture',async()=>validGesture(await gesture(),'Space','pressed',3))
  await f.freshness(1);await scan('space-freshness')
  await wait('freshness',v=>recent(v)&&unCaptured(v)&&v.single.value===A.filePath&&!v.submit.disabled&&v.single.options.some(o=>o.value===A.filePath&&o.text.includes('revision one')))
  ck(validGesture(await gesture(),'Space','retired',3),'freshness');return true
 })
 await until('same-answer-gesture',async()=>validGesture(await gesture(),'Space','released',3));await clean(3,4);ck(await E('window.__sameAnswerProof.stopGesture()'),'gesture');record('space-freshness-no-read')
 // Enter opens one actual Rust response, whose original consumed body is
 // held before returning to App. New physical revision wins; repeat and
 // release cannot activate a new button or present the stale capture.
 await focus(Read,'focus',v=>v.submit.focused&&v.submit.ink);await arm([recentOp('held-recent',f.current,1,true)]);ck(await E('window.__sameAnswerProof.armGesture("Enter")'),'gesture');once=false
 await host.holdEnter(async()=>{
  if(!once){
   once=true;await transport(t=>t.held==='held-recent'&&t.readCalls===4&&t.readDone===3);ck(validGesture(await gesture(),'Enter','pressed',3),'gesture')
   await f.freshness(2);await scan('enter-freshness')
   await wait('freshness',v=>recent(v)&&unCaptured(v)&&v.single.options.some(o=>o.value===A.filePath&&o.text.includes('revision two'))&&v.submit.disabled)
   ck((await gesture()).oldConnected===false,'freshness');ck(await E('window.__sameAnswerProof.release()'),'hold-state')
   await wait('old-response',v=>recent(v)&&unCaptured(v)&&!v.submit.disabled&&v.top.some(x=>x.text===changedLabel));await transport(t=>t.readDone===4&&!t.held)
  }
  return validGesture(await gesture(),'Enter','enter-repeat',3)
 })
 await until('same-answer-gesture',async()=>validGesture(await gesture(),'Enter','released',3));await clean(4,5);ck(await E('window.__sameAnswerProof.stopGesture()'),'gesture');record('held-enter-old-ignored')
 // Exactly one fresh deliberate activation after physical release.
 await reRead('fresh-recent',5,2,5)
 await choose(sel(0),'side',0,'5',6,5,5);await choose(sel(1),'side',1,'7',7,5,5)
 await showSide(0,aAnswer,'First answer',5);await showSide(1,cRevision(2),'Second answer',7);await clean(5,5);record('fresh-explicit-once')
 // Actual strict latest reader, same literal path but wrong header, request
 // still uses original identity because catalog was not refreshed.
 const prior=f.current;await f.staleHeader();await arm([{name:'stale-recent',args:expectedArgs(prior,true),body:staleError,error:true}]);await click(Read)
 await wait('stale',v=>recent(v)&&unCaptured(v)&&v.top.some(x=>x.text===unavailable));await top(unavailable);await clean(6,5,1);await f.restoreFinal();record('stale-header-refused')
 await focus(Read,'focus',v=>v.submit.focused&&v.submit.ink);await closeRestore()
 await canary(2);await clean(6,5,1,2);const t=await transport(t=>t.ready)
 ck(t.readTrace.filter(x=>x.startsWith('legacy-')).length===2&&equal(t.readTrace.filter(x=>!x.startsWith('legacy-')),['initial-recent','held-recent','fresh-recent','stale-recent'])&&equal(t.refreshTrace,['arrive-b','aba-replace','aba-return','space-freshness','enter-freshness']),'ipc')
 record('transport-after')
 return {witnessBackendAcl:true,transportCanaries:2,actualPreviewReads:6,recentPreviewReads:4,legacyPreviewReads:2,actualBootstrapRefreshes:5,exactBoundedEight:true,actualUtf8Cropping:true,actualOlderAndPartial:true,exactDistinctOrdinals:true,recordedModelTokensTiming:true,zeroSelectionReads:true,soleOpenerArrivalIdentity:true,visibleEscapeFocus:true,actualHeldMouseABA:true,actualHeldSpaceFreshness:true,actualHeldEnterOldIgnored:true,freshExplicitOnce:true,actualStaleHeaderRefused:true,fixtureChangesOnly:true,unexpectedRouteIpc:0}
}
