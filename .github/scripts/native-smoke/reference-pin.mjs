import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('reference-pin-'+c)}
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const mark='# isolated synthetic reference pins contract\n'
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
export const v1='omp-desktop:transcript-bookmarks-v1',v2='omp-desktop:transcript-reference-marks-v1'
const created='2026-12-01T10:00:00Z',timestamp='2026-12-02T10:00:00Z',base=Date.UTC(2026,11,24,12)
export const entries=[{id:'pin-a',role:'user',text:'Synthetic first reference Alpha'},{id:'pin-b',role:'assistant',text:'Synthetic second reference Beta'},{id:'pin-c',role:'user',text:'Synthetic legacy bookmark Gamma'},{id:'pin-d',role:'assistant',text:'Synthetic unrelated reference Delta'}]
export const metadata=(row,id)=>({path:row.filePath,cwd:row.cwd,sessionId:row.id,createdAt:row.createdAt,entryId:id})
export const refKey=m=>JSON.stringify([m.path,m.cwd,m.sessionId,m.createdAt,m.entryId])
const journal=(row)=>[JSON.stringify({type:'session',version:3,id:row.id,cwd:row.cwd,timestamp:row.createdAt,title:row.title,titleSource:'user'}),...entries.map(e=>JSON.stringify({type:'message',id:e.id,timestamp,message:{role:e.role,content:[{type:'text',text:e.text}],...(e.role==='assistant'?{model:'synthetic-model',provider:'synthetic-provider',stopReason:'stop'}:{})}}))].join('\n')+'\n'
export const projectPlan=root=>({project:join(root,'workspace','References')})
async function stamp(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')}
export async function makeFixture(root,settings){
 const {project}=projectPlan(root),workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log')
 await mkdir(project,{mode:0o700});await mkdir(join(project,'.omp'),{mode:0o700});await mkdir(join(project,'.omp','agents'),{mode:0o700});ck(same(await realpath(project),project),'fixture')
 const key=windows?project.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():project.replace(/\/+$/,'')
 const row={id:'reference-session',title:'Reference fixture',cwd:project,projectKey:key,filePath:join(sessions,'reference.jsonl'),pinnedTitle:null,parentSessionPath:null,createdAt:created,updatedAt:base,model:'synthetic-model',thinkingLevel:null,configuredThinkingLevel:null,source:'omp',hasMessages:true,primaryProviderPinned:false}
 const original=journal(row),bad=original+'{malformed synthetic record}\n';let expected,partial=false
 const write=async(raw,t,create=false)=>{await writeFile(row.filePath,raw,{flag:create?'wx':'w',mode:0o600});await utimes(row.filePath,new Date(t),new Date(t));ck(Math.trunc((await lstat(row.filePath)).mtimeMs)===t,'fixture');expected=await stamp(row.filePath)}
 await write(original,base,true);const fixed=await Promise.all([settings,cfg].map(stamp))
 const verify=async(loaded=true)=>{
  ck(equal(await Promise.all([settings,cfg].map(stamp)),fixed)&&await stamp(row.filePath)===expected,'settings')
  ck(equal(await readdir(sessions),['reference.jsonl'])&&equal(await readdir(workspace),['References'])&&equal(await readdir(project),['.omp'])&&equal(await readdir(join(project,'.omp')),['agents'])&&!(await readdir(join(project,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'history')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 const marks=entries.map(e=>metadata(row,e.id)),cap=Array.from({length:128},(_,i)=>({path:join(sessions,'missing-'+String(i).padStart(3,'0')+'.jsonl'),cwd:project,sessionId:'missing-'+i,createdAt:created,entryId:'source-'+i}))
 return {project,row,entries,marks,legacy:JSON.stringify([marks[2]],null,2)+'\n',cap,invalid:'{"invalid":',verify,get partial(){return partial},
  async damage(){await verify();ck(!partial,'fixture');await write(bad,base+2000);partial=true;await verify()},
  async restore(){await verify();ck(partial,'fixture');await write(original,base);partial=false;await verify()}
 }
}
// Real native JSON body: the ordered source IDs, dialogue, exact session
// identity, byte-bound complete-source verdict and bookmarkable flags must agree.
export function transcriptBody(v,f,partial){
 const r=v?.session,ex=f.row
 return r?.id===ex.id&&r.filePath===ex.filePath&&r.cwd===ex.cwd&&r.projectKey===ex.projectKey&&r.createdAt===ex.createdAt&&r.title===ex.title&&r.hasMessages===true&&r.updatedAt===ex.updatedAt+(partial?2000:0)&&v.updatedAt===ex.updatedAt+(partial?2000:0)&&v.truncated===false&&v.incompleteLastRecord===false&&v.malformedRecords===(partial?1:0)&&(partial?v.sourceIdentityVerified===undefined:v.sourceIdentityVerified===true)&&Array.isArray(v.entries)&&v.entries.length===f.entries.length&&v.entries.every((e,i)=>e.id===f.entries[i].id&&e.role===f.entries[i].role&&e.category==='dialogue'&&e.kind==='message'&&e.timestamp==='2026-12-02T10:00:00Z'&&e.text===f.entries[i].text&&e.dialogueText===f.entries[i].text&&(partial?e.bookmarkable===undefined:e.bookmarkable===true))
}
// Actual native Storage delegates. Only explicit expected one-shot setItem
// operations can change the product key; separately identified witness seeds
// are restricted to a closed reader and exact predefined bytes.
export function observeStorage(f){
 const ls=window.localStorage,p=Object.getPrototypeOf(ls),set=p.setItem,remove=p.removeItem,clear=p.clear,get=p.getItem,key=p.key,legacyKey='omp-desktop:transcript-bookmarks-v1',pinsKey='omp-desktop:transcript-reference-marks-v1'
 if(window.__pinStorage||[set,remove,clear,get,key].some(x=>typeof x!=='function')||Reflect.apply(get,ls,[legacyKey])!==null||Reflect.apply(get,ls,[pinsKey])!==null||document.querySelector('.transcript-panel'))return false
 const snapshot=()=>{const v=[];for(let i=0;i<ls.length;i++){const k=Reflect.apply(key,ls,[i]);v.push([k,Reflect.apply(get,ls,[k])])}return v.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)}
 const initial=snapshot();if(initial.length>100)return false
 Reflect.apply(set,ls,[legacyKey,f.legacy])
 let current=null,armed=null,writes=0,seeds=0,bad=0,reminderNoops=0
 const expected=()=>[...initial,[legacyKey,f.legacy],...(current===null?[]:[[pinsKey,current]])].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
 const unchanged=()=>JSON.stringify(snapshot())===JSON.stringify(expected())
 const deny=()=>{bad++;throw Error('witness refused storage write')}
 const setter=function(k,v){
  if(this!==ls||k!==pinsKey||typeof v!=='string'||armed===null||armed!==v||writes>=7||!unchanged())return deny()
  const r=Reflect.apply(set,this,[k,v]);current=v;armed=null;writes++;if(!unchanged())bad++;return r
 }
 const remover=function(k){if(this!==ls||k!=='omp-desktop:omp-update-snoozed-until'||Reflect.apply(get,ls,[k])!==null||reminderNoops>=512||!unchanged())return deny();reminderNoops++;const r=Reflect.apply(remove,this,[k]);if(!unchanged())bad++;return r}
 const clearer=function(){return deny()}
 p.setItem=setter;p.removeItem=remover;p.clear=clearer
 const installed=()=>p.setItem===setter&&p.removeItem===remover&&p.clear===clearer&&p.getItem===get&&p.key===key
 window.__pinStorage=Object.freeze({
  arm(v){if(!installed()||bad||armed!==null||!unchanged()||typeof v!=='string'||v===current||v.length>1500000||writes>=7)return false;armed=v;return true},
  seed(which){if(!installed()||bad||armed!==null||!unchanged()||document.querySelector('.transcript-panel')||!((which==='invalid'&&seeds===0&&writes===5)||(which==='capacity'&&seeds===1&&writes===5)))return false;const raw=which==='invalid'?f.invalid:JSON.stringify(f.cap);Reflect.apply(set,ls,[pinsKey,raw]);current=raw;seeds++;return unchanged()},
  read(){return {installed:installed(),bad,writes,seeds,armed:armed!==null,reminderNoops,current,legacy:Reflect.apply(get,ls,[legacyKey])===f.legacy,unchanged:unchanged()}}
 })
 return installed()&&unchanged()
}
export function cleanStorage(v,raw,writes,seeds){return v?.installed===true&&v.bad===0&&v.writes===writes&&v.seeds===seeds&&v.armed===false&&v.current===raw&&v.legacy===true&&v.unchanged===true&&Number.isSafeInteger(v.reminderNoops)&&v.reminderNoops>=0&&v.reminderNoops<=512}
export function observe(f,verifyBody){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='reference-pin-proof'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__pinProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,fault=null,pending=0,background=0,op=null,calls=0,done=0,canarySent=0,canaries=0,canaryPending=false
 const readTrace=[],fail=reason=>{bad++;fault??=reason}
 const deny=(reason='unknown-command')=>{fail(reason);return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')fail('protocol-fallback');return Reflect.apply(warn,this,a)}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 const forward=(args,consume)=>{
  pending++
  let p;try{p=Promise.resolve(Reflect.apply(original,window,args))}catch{pending--;return deny('dispatch')}
  return p.then(r=>{
   if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny('response-header')}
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
   if(cmd==='read_project_launch_declaration'&&!same(args,{path:f.project,workspaceKey:f.row.projectKey})||cmd==='read_project_git_checkout'&&!same(args,{workspacePath:f.project})||cmd==='sample_resource_health'&&!same(args,{workspacePath:f.project})&&!same(args,{workspacePath:null}))return deny('metadata-shape')
   try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny('dispatch'))}catch{return deny('dispatch')}
  }
  if(cmd==='plugin:app|version'&&u===versionUri){
   if(!canaryPending||canarySent!==canaries||!same(args,{}))return deny('canary')
   canarySent++;return forward(a,async v=>{if(v!=='0.11.10')fail('canary');else canaries++;return v})
  }
  if(cmd==='read_session_transcript'){
   if(!op||op.sent||!same(args,{path:f.row.filePath}))return deny('read-shape')
   op.sent=true;calls++;return forward(a,async v=>{if(!verifyBody(v,f,op.partial))fail('read-body');else {done++;readTrace.push(op.name)}op=null;return v})
  }
  return deny()
 }
 window.fetch=interceptor;window.console.warn=guard
 const installed=()=>window.fetch===interceptor&&window.console.warn===guard,ready=()=>installed()&&!bad&&pending===0&&!op&&!canaryPending&&calls===done&&canarySent===canaries
 let old=null,other=null,selectors=null,trace=null
 const record=(kind,e)=>{
  if(!trace||!['pointerdown','pointerup','click','keydown','keyup'].includes(kind))return
  if(kind.startsWith('key')&&e.key!=='Enter')return
  if(!e.isTrusted||!document.hasFocus()||trace.length>=128||kind.startsWith('pointer')&&e.button!==0){fail('gesture-trust');return}
  const target=old.contains(e.target)?'old':other.contains(e.target)?'other':document.querySelector(selectors[0])?.contains(e.target)?'new':document.querySelector(selectors[1])?.contains(e.target)?'new-other':'else'
  trace.push({kind,target,repeat:e.repeat===true,oldConnected:old.isConnected,otherConnected:other.isConnected,calls,writes:window.__pinStorage.read().writes})
 }
 for(const kind of ['pointerdown','pointerup','click','keydown','keyup'])document.addEventListener(kind,e=>record(kind,e),true)
 window.__pinProof=Object.freeze({
  canary(){if(!ready()||canaries>=2)return false;const next=canaries+1;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canarySent!==next||canaries!==next)fail('canary')}catch{fail('canary')}finally{canaryPending=false}})();return true},
  arm(name,partial){if(!ready()||canaries!==1||calls>=5||typeof name!=='string'||typeof partial!=='boolean')return false;op={name,partial,sent:false};return true},
  gestureStart(s,t){if(!ready()||trace||typeof s!=='string'||typeof t!=='string'||s===t)return false;old=document.querySelector(s);other=document.querySelector(t);if(!old||!other||!old.isConnected||!other.isConnected)return false;selectors=[s,t];trace=[];return true},
  gesture(){return trace?{events:trace.map(x=>({...x})),oldConnected:old.isConnected,otherConnected:other.isConnected,sameOld:old===document.querySelector(selectors[0]),sameOther:other===document.querySelector(selectors[1])}:null},
  gestureStop(){if(!trace||bad)return false;trace=null;selectors=old=other=null;return true},
  read(){return {installed:installed(),bad,fault,pending,ready:ready(),calls,done,readTrace:[...readTrace],armed:!!op,canaries,canarySent,canaryPending,background}}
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
 const active=document.activeElement,modal=document.querySelector('.transcript-panel'),bar=modal?.querySelector('.transcript-reference-bar'),select=bar?.querySelector('select')
 const ink=e=>!!e&&active===e&&e.matches(':focus-visible')&&visible(e)&&Object.values(outline(e)).every(Boolean)
 const owner=e=>({text:e?.innerText??null,glyph:glyph(e,true),visible:visible(e),focused:active===e,ink:ink(e),disabled:e?.disabled??null,label:e?.getAttribute('aria-label')??null})
 const control=e=>({...owner(e),outline:outline(e),focusVisible:e?.matches(':focus-visible')===true})
 const icon=(e,star=false)=>{
  if(!e||!visible(e))return false
  const svg=e.querySelector('svg'),paths=svg?.querySelectorAll('path')
  if(!svg||!paths?.length||star&&(paths.length!==1||paths[0].getAttribute('d')!=='m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z')||svg.getAttribute('aria-hidden')!=='true')return false
  const r=svg.getBoundingClientRect(),er=e.getBoundingClientRect(),px=(r.left+r.right)/2,py=(r.top+r.bottom)/2
  const finiteRect=b=>[b.left,b.right,b.top,b.bottom,b.width,b.height].every(Number.isFinite)
  const bounds={left:Math.max(0,er.left,r.left),right:Math.min(innerWidth,er.right,r.right),top:Math.max(0,er.top,r.top),bottom:Math.min(innerHeight,er.bottom,r.bottom)}
  const clip=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
  for(let p=e.parentElement;p;p=p.parentElement){
   const s=getComputedStyle(p),b=p.getBoundingClientRect()
   if(clip(s.overflowX)){bounds.left=Math.max(bounds.left,b.left+p.clientLeft);bounds.right=Math.min(bounds.right,b.left+p.clientLeft+p.clientWidth)}
   if(clip(s.overflowY)){bounds.top=Math.max(bounds.top,b.top+p.clientTop);bounds.bottom=Math.min(bounds.bottom,b.top+p.clientTop+p.clientHeight)}
  }
  if(svg.getAttribute('viewBox')!=='0 0 24 24'||!finiteRect(r)||!finiteRect(er)||r.width<=0||r.height<=0||r.left<bounds.left-1||r.right>bounds.right+1||r.top<bounds.top-1||r.bottom>bounds.bottom+1||!e.contains(document.elementFromPoint(px,py)))return false
  for(const path of paths){
   const b=path.getBoundingClientRect();if(!path.getAttribute('d')||!finiteRect(b)||b.width+b.height<=0)return false
   for(let p=path;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)!==1||!noEffect(s.clipPath)||!noEffect(s.webkitClipPath)||!noEffect(s.maskImage)||!noEffect(s.webkitMaskImage)||!noEffect(s.filter))return false;if(p===e)break}
   const s=getComputedStyle(path),stroke=cssColor(s.stroke),bg=background(e,px,py),width=parseFloat(s.strokeWidth)
   const m=path.getScreenCTM(),length=path.getTotalLength()
   // Stock Icon uses 1.8 user units in a 24×24 viewBox. A merely positive
   // subpixel/tiny stroke is not visible evidence. Verify actual screen
   // scale, ordinary non-skewed geometry and approximately one CSS pixel
   // minimum thickness, including every path's stroke within clip bounds.
   if(!m||![m.a,m.b,m.c,m.d,m.e,m.f,length].every(Number.isFinite)||length<=0||m.a<=0||m.d<=0||Math.abs(m.b)>.0001||Math.abs(m.c)>.0001||Math.abs(m.a-r.width/24)>.01||Math.abs(m.d-r.height/24)>.01||Math.abs(m.a-m.d)>.01||s.vectorEffect!=='none'||!Number.isFinite(width)||Math.abs(width-1.8)>.0001||width*Math.min(m.a,m.d)<.95)return false
   const padX=width*m.a/2,padY=width*m.d/2
   if(b.left-padX<bounds.left-.5||b.right+padX>bounds.right+.5||b.top-padY<bounds.top-.5||b.bottom+padY>bounds.bottom+.5)return false
   if(!stroke||stroke[3]!==1||Number(s.strokeOpacity)!==1||s.strokeDasharray!=='none'||!bg||(Math.max(luminance(stroke),luminance(bg))+.05)/(Math.min(luminance(stroke),luminance(bg))+.05)<3)return false
   for(const at of [.25,.5,.75]){
    const q=path.getPointAtLength(length*at),x=m.a*q.x+m.c*q.y+m.e,y=m.b*q.x+m.d*q.y+m.f,hit=document.elementFromPoint(x,y),paint=background(e,x,y)
    if(![x,y].every(Number.isFinite)||x<bounds.left||x>=bounds.right||y<bounds.top||y>=bounds.bottom||!hit||!e.contains(hit)||!paint||(Math.max(luminance(stroke),luminance(paint))+.05)/(Math.min(luminance(stroke),luminance(paint))+.05)<3)return false
   }
   if(star){const fill=cssColor(s.fill),pressed=e.getAttribute('aria-pressed');if(pressed==='true'&&(!fill||fill[3]!==1||Number(s.fillOpacity)!==1||(Math.max(luminance(fill),luminance(bg))+.05)/(Math.min(luminance(fill),luminance(bg))+.05)<3)||pressed==='false'&&s.fill!=='none'||!['true','false'].includes(pressed))return false}
  }
  return true
 }
 // The four synthetic messages are plain, distinct single paragraphs.
 // Actual WebKitGTK 2.52.6 yields container.innerText = exact text + one LF,
 // while the actual paragraph's innerText and both textContent values are
 // exact. Retain the original string and reject every other shape/whitespace.
 const plainParagraph=(body,row)=>{
  const p=body?.firstElementChild,n=p?.firstChild
  const owned=!!p&&body.tagName==='DIV'&&row.querySelectorAll('.markdown-content').length===1&&body.closest('article.transcript-entry')===row&&body.childNodes.length===1&&body.firstChild===p&&p.tagName==='P'&&p.childNodes.length===1&&n?.nodeType===Node.TEXT_NODE
  const layout=owned&&glyph(p,false,row)
  const viewport=layout&&glyph(p,true)
  let contrast=false
  if(layout){
   const ps=getComputedStyle(p),fg=cssColor(ps.color),fill=cssColor(ps.webkitTextFillColor||ps.color)
   let ordinary=!!fg&&!!fill&&fg[3]===1&&fill[3]===1&&fg.every((x,i)=>x===fill[i])
   for(let v=p;v;v=v.parentElement){
    const st=getComputedStyle(v)
    if(Number(st.opacity)!==1||!noEffect(st.maskImage)||!noEffect(st.webkitMaskImage)||!noEffect(st.filter)||!noEffect(st.backdropFilter)||!noEffect(st.webkitBackdropFilter)||st.mixBlendMode!=='normal'||['::before','::after'].some(pseudo=>!['none','normal'].includes(getComputedStyle(v,pseudo).content)))ordinary=false
   }
   const range=document.createRange();range.selectNodeContents(n)
   const boxes=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0)
   contrast=ordinary&&boxes.length>0&&boxes.every(r=>{
    const bg=background(p,(r.left+r.right)/2,(r.top+r.bottom)/2)
    return !!bg&&(Math.max(luminance(fg),luminance(bg))+.05)/(Math.min(luminance(fg),luminance(bg))+.05)>=4.5
   })
  }
  return {owned,paragraphInnerText:p?.innerText??null,paragraphTextContent:p?.textContent??null,containerTextContent:body?.textContent??null,layout,viewport,contrast}
 }
 const rows=[...(modal?.querySelectorAll('article.transcript-entry')??[])].map(e=>{
  const stars=e.querySelectorAll('.transcript-reference-pin'),star=stars[0],legacy=e.querySelector('.transcript-bookmark-button'),body=e.querySelector('.markdown-content'),index=Number(e.getAttribute('data-virtual-index'))
  return {index,hasExactIndex:e.getAttribute('data-virtual-index')===String(index),role:e.getAttribute('data-role'),category:e.getAttribute('data-category'),rowFocused:active===e,body:{...owner(body),plain:plainParagraph(body,e)},star:{...control(star),present:!!star,ownedCount:stars.length,ownedButton:!!star&&star.tagName==='BUTTON'&&star.closest('article.transcript-entry')===e,pressed:star?.getAttribute('aria-pressed')??null,icon:icon(star,true)},legacy:{present:!!legacy,pressed:legacy?.getAttribute('aria-pressed')??null}}
 })
 const selection=select?{...control(select),value:select.value,title:select.title,label:select.getAttribute('aria-label'),options:[...select.options].map(o=>({value:o.value,text:o.textContent,disabled:o.disabled})),textPaint:nontransparent(getComputedStyle(select).color)&&nontransparent(getComputedStyle(select).webkitTextFillColor||getComputedStyle(select).color)}:null
 const remove=bar?.querySelector('button[aria-label="Remove selected pin"]'),jump=[...(bar?.querySelectorAll('button')??[])].find(x=>x.innerText==='Go to message')
 const opener=document.querySelector('.workspace-continuation button[aria-label="Read history: Reference fixture"]')
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),terminalPanes:document.querySelectorAll('.terminal-pane').length,activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1]),modal:!!modal,valid:modal?.getAttribute('role')==='dialog'&&modal.getAttribute('aria-modal')==='true',title:owner(modal?.querySelector('#transcript-title')),path:owner(modal?.querySelector('.transcript-header small')),opener:owner(opener),rows,starCount:modal?.querySelectorAll('.transcript-reference-pin').length??0,legacyBar:owner(modal?.querySelector('.transcript-bookmark-bar')),bar:bar?{label:owner(bar.querySelector('.transcript-reference-label')),role:bar.getAttribute('role'),name:bar.getAttribute('aria-label'),select:selection,jump:owner(jump),remove:{...control(remove),icon:icon(remove)},status:owner(bar.querySelector('[role=status]')),identity:owner(bar.querySelector('.transcript-reference-identity'))}:null,toast:[...document.querySelectorAll('.error-toast .toast-message')].map(owner)}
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('reference-pin-foreground')}
}
export function validGesture(g,kind,stage,calls,writes){
 if(!g||!Array.isArray(g.events)||!g.events.length||g.events.length>128)return false
 const a=g.events,first=a[0]
 if(first.kind!=='pointerdown'||first.target!=='old'||!first.oldConnected||!first.otherConnected||first.calls!==calls||first.writes!==writes||a.some(e=>e.calls!==calls||e.writes>writes+1))return false
 if(a.filter(e=>e.kind==='pointerdown').length!==1)return false
 const up=a.filter(e=>e.kind==='pointerup')
 if(stage==='pressed')return up.length===0
 if(g.oldConnected||g.sameOld||g.otherConnected!==(kind==='same')||g.sameOther!==(kind==='same'))return false
 const enter=a.filter(e=>e.kind==='keydown'&&!e.repeat)
 if(!enter.some(e=>e.target===(kind==='same'?'old':'other')&&e.oldConnected&&e.otherConnected&&e.writes===writes))return false
 if(stage==='retired')return up.length===0
 return stage==='released'&&up.length===1&&!up[0].oldConnected&&up[0].writes===writes+1
}
export function focusRestoreSample(v,index){
 const o=v.rows.find(r=>r.index===index)?.star??{},r=o.outline??{}
 return {documentFocused:v.shell===true,modalOpen:v.modal===true,exactStar:o.present===true&&o.label==='Pin message (separate from reading bookmark)',starFocused:o.focused===true,starVisible:o.visible===true,starIcon:o.icon===true,starEnabled:o.disabled===false,focusVisible:o.focusVisible===true,outlineStyle:r.style===true,outlineWidth:r.width===true,outlineOffset:r.offset===true,outlineColor:r.color===true,outlineBounds:r.bounds===true,outlineSides:r.sides===true,outlineContrast:r.contrast===true}
}
const pinLabel='Pin message (separate from reading bookmark)',managerLabel='Make room for pinned messages',chooseLabel='Choose a pinned message',managerChoose='Choose a pin to remove',unavailable='This pin cannot be verified in the loaded history.',limit='Device pin limit reached. Remove a selected stored pin to make room.',invalidMsg='Pin storage is damaged or unsupported. Nothing was changed.'
export function rowTextSample(r,expected){
 const p=r?.body?.plain
 const exact=typeof expected==='string'&&expected.length>0
 return {ownedPlain:p?.owned===true,paragraphInnerText:exact&&p?.paragraphInnerText===expected,paragraphTextContent:exact&&p?.paragraphTextContent===expected,containerTextContent:exact&&p?.containerTextContent===expected,containerInnerText:exact&&(r?.body?.text===expected||r?.body?.text===expected+'\n'),paragraphLayout:p?.layout===true,paragraphContrast:p?.contrast===true}
}
export function readerSample(v,f,partial){
 const rows=v.rows,full=rows.length===f.entries.length,checks=rows.map(r=>rowTextSample(r,f.entries[r.index]?.text)),all=k=>full&&checks.every(c=>c[k]===true)
 return {documentFocused:v.shell===true,zeroTerminals:v.terminalPanes===0,activeProject:v.activeProject.includes(f.project),projectPaths:equal(v.projectPaths,[f.project]),modalOpen:v.modal===true,modalValid:v.valid===true,titleExact:v.title.text===f.row.title,pathExact:v.path.text===f.row.filePath,rowCount:full,orderedIndices:full&&rows.every((r,i)=>r.index===i&&r.hasExactIndex===true),row0:rows.some(r=>r.index===0),row1:rows.some(r=>r.index===1),roleCategory:full&&rows.every(r=>r.role===f.entries[r.index]?.role&&r.category==='dialogue'),ownedPlain:all('ownedPlain'),paragraphInnerText:all('paragraphInnerText'),paragraphTextContent:all('paragraphTextContent'),containerTextContent:all('containerTextContent'),containerInnerText:all('containerInnerText'),paragraphLayout:all('paragraphLayout'),paragraphContrast:all('paragraphContrast'),ownedStars:full&&rows.every(r=>partial?r.star.ownedCount===0&&r.star.present===false:r.star.ownedCount===1&&r.star.ownedButton===true&&r.star.present===true&&r.star.label===pinLabel&&['true','false'].includes(r.star.pressed)),starCount:v.starCount===(partial?0:f.entries.length)}
}
export async function exercise(host,exe,f,record,recordRestore=()=>{},recordReader=()=>{}){
 const M='.transcript-panel',O='.workspace-continuation button[aria-label="Read history: Reference fixture"]',I=M+' input[aria-label="Search history"]',Q=M+' .transcript-reference-bar select',L=M+' .transcript-reference-label',J=M+' .transcript-reference-bar button.button.secondary',R=M+' button[aria-label="Remove selected pin"]',Row=i=>M+' article[data-virtual-index="'+i+'"]',S=i=>Row(i)+' .transcript-reference-pin'
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),ipc=()=>E('window.__pinProof.read()'),storage=()=>E('window.__pinStorage.read()'),gesture=()=>E('window.__pinProof.gesture()')
 const paint=async()=>{await E('(()=>{window.__pinFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__pinFrames=2));return true})()');await until('reference-pin-paint',()=>E('window.__pinFrames===2'))}
 const wait=(tag,pred)=>until('reference-pin-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const transport=async pred=>until('reference-pin-transport',async()=>{const t=await ipc();ck(t?.installed,'transport');ck(t.bad===0,'ipc-'+(t.fault??'unknown-command'));return pred(t)&&t},20000)
 const project=v=>v.shell&&v.terminalPanes===0&&v.activeProject.includes(f.project)&&equal(v.projectPaths,[f.project])
 const row=(v,i)=>v.rows.find(r=>r.index===i),pin=(v,i)=>row(v,i)?.star
 let raw=null,writes=0,seeds=0,calls=0
 const clean=async(can=1)=>{await paint();await transport(t=>t.ready&&t.calls===calls&&t.done===calls&&t.canaries===can);ck(cleanStorage(await storage(),raw,writes,seeds),'storage');await f.verify()}
 const canary=async(n)=>{ck(await E('window.__pinProof.canary()'),'transport');await transport(t=>t.ready&&t.canaries===n)}
 const show=async s=>{ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'focus');await paint()}
 const click=async s=>{await show(s);ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'focus');await host.click(s)}
 const tabTo=async(s,tag,pred)=>{
  for(let n=0;n<64;n++){
   if(await E('document.activeElement===document.querySelector('+JSON.stringify(s)+')')){await show(s);await wait(tag,pred);return}
   await host.key('Tab');await paint()
  }
  throw Error('reference-pin-focus')
 }
 const keyFocus=async(s,pred)=>{await click(I);await tabTo(s,'focus',pred)}
 const rowText=(v,i)=>{const r=row(v,i);return Object.values(rowTextSample(r,f.entries[i].text)).every(Boolean)&&r?.body?.plain?.viewport===true&&r?.body?.glyph===true}
 const rowVisible=async(i)=>{await show(Row(i)+' .markdown-content');await wait('glyph',v=>rowText(v,i)&&row(v,i)?.body.visible)}
 const starVisible=async(i,pressed)=>{await show(S(i));await wait('glyph',v=>pin(v,i)?.icon&&pin(v,i).visible&&pin(v,i).label===pinLabel&&pin(v,i).pressed===String(pressed))}
 const starFocus=async(i,pressed)=>{await show(S(i));await wait('focus',v=>{const sample=focusRestoreSample(v,i);recordRestore(sample);return Object.values(sample).every(Boolean)&&pin(v,i).pressed===String(pressed)})}
 const armWrite=async(next)=>{const encoded=JSON.stringify(next);ck(await E('window.__pinStorage.arm('+JSON.stringify(encoded)+')'),'storage');raw=encoded;writes++}
 const committed=async()=>{await until('reference-pin-storage',async()=>cleanStorage(await storage(),raw,writes,seeds));await paint()}
 const read=async(name,partial=false,refresh=false)=>{
  ck(await E('window.__pinProof.arm('+JSON.stringify(name)+','+partial+')'),'ipc')
  await click(refresh?M+' button[title="Reread file"]':O);calls++
  await transport(t=>t.ready&&t.done===calls&&t.readTrace.at(-1)===name)
  await wait('reader',v=>{const sample=readerSample(v,f,partial);recordReader(name,sample);return Object.values(sample).every(Boolean)})
  await show(M+' #transcript-title');await wait('glyph',v=>v.title.glyph&&v.path.glyph);await clean()
 }
 const close=async(button=false)=>{if(button)await click(M+' .transcript-header button[title=\"Close\"]');else await host.key('Escape');await wait('close',v=>project(v)&&!v.modal);await clean()}
 const selectMark=async(index,all,manage=false)=>{
  await show(Q);await wait('chooser',v=>v.bar?.role==='group'&&v.bar?.name==='Pinned messages'&&v.bar.select?.visible&&v.bar.select.textPaint&&v.bar.select.label===(manage?managerChoose:chooseLabel)&&equal(v.bar.select.options.map(o=>o.value),['',...all.map(refKey)]))
  await tabTo(Q,'focus',v=>v.bar.select.focused&&v.bar.select.ink)
  const opt=refKey(all[index]);let found=false
  for(let i=0;i<all.length+1&&i<8;i++){const v=await state();if(v.bar.select.value===opt){found=true;break}const prev=v.bar.select.value,current=all.findIndex(m=>refKey(m)===prev);await host.key(current>index?'ArrowUp':'ArrowDown');await wait('chooser',v=>v.bar.select.value!==prev)}
  ck(found,'chooser');await wait('chooser',v=>v.bar.select.value===opt&&v.bar.select.options.some(o=>o.value===opt&&o.text.includes(all[index].entryId)))
 }
 const label=async(text)=>{await show(L);await wait('glyph',v=>v.bar?.label.text===text&&v.bar.label.glyph&&v.bar.label.visible)}
 const traceStart=async(i,j)=>ck(await E('window.__pinProof.gestureStart('+JSON.stringify(S(i))+','+JSON.stringify(S(j))+')'),'gesture')
 const traceStop=async()=>ck(await E('window.__pinProof.gestureStop()'),'gesture')
 const doPin=async(i,pressed,next,key='Enter')=>{
  await keyFocus(S(i),v=>pin(v,i)?.focused&&pin(v,i).ink&&pin(v,i).icon&&pin(v,i).pressed===String(!pressed))
  await armWrite(next);await host.key(key);await committed();await starFocus(i,pressed);await clean()
 }
 await foreground(host,exe);await host.resize(1200,940)
 await wait('home',v=>project(v)&&!v.modal&&v.opener.text==='Read')
 await until('reference-pin-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='reference-pin-metadata')return false;throw e}},20000)
 ck(await E('('+observeStorage+')('+JSON.stringify({legacy:f.legacy,cap:f.cap,invalid:f.invalid})+')'),'storage')
 ck(await E('('+observe+')('+JSON.stringify({project:f.project,row:f.row,entries:f.entries})+',('+transcriptBody+'))'),'transport')
 await canary(1);await clean();record('transport-before')
 // Actual ordinary complete reader; legacy v1 remains byte-exact.
 await read('initial');await rowVisible(0);await rowVisible(1);await starVisible(0,false);await starVisible(1,false)
 await wait('legacy',v=>row(v,2)?.legacy.present&&row(v,2).legacy.pressed==='true'&&v.legacyBar.visible&&v.legacyBar.glyph)
 await doPin(0,true,[f.marks[0]]);await doPin(1,true,[f.marks[0],f.marks[1]],'Space');await label('Pinned messages (2)');record('two-pins')
 // Ordinary same-star mouse-down, a genuine keyboard Enter unpins while held.
 // The unrelated B stays exactly the existing DOM node.
 await keyFocus(S(0),v=>pin(v,0)?.focused&&pin(v,0).ink);await traceStart(0,1);let once=false,before=writes
 await host.holdMouse(S(0),async()=>{
  if(once)return false;once=true;await until('reference-pin-gesture',async()=>validGesture(await gesture(),'same','pressed',calls,before))
  await armWrite([f.marks[1]]);await host.key('Enter');await committed();await starFocus(0,false)
  ck(validGesture(await gesture(),'same','retired',calls,before),'gesture');return true
 })
 await until('reference-pin-gesture',async()=>validGesture(await gesture(),'same','released',calls,before));await clean();await traceStop();await starVisible(1,true);record('mixed-old-release-no-write')
 await doPin(0,true,[f.marks[1],f.marks[0]],'Space');await close();await read('reopen');await label('Pinned messages (2)');await rowVisible(0);await starVisible(0,true);await starVisible(1,true)
 // The actual loaded chooser jumps to the exact pinned source record, no IO.
 await click(I);await selectMark(1,[f.marks[1],f.marks[0]]);await wait('chooser',v=>v.bar.select.title.includes('pin-a')&&v.bar.select.title.includes(f.entries[0].text))
 await tabTo(J,'focus',v=>v.bar.jump.focused&&v.bar.jump.ink&&v.bar.jump.glyph);await host.key('Enter');await wait('jump',v=>row(v,0)?.rowFocused&&rowText(v,0));await clean();record('reopen-jump-no-read')
 await click(I);await selectMark(0,[f.marks[1],f.marks[0]]);await tabTo(R,'focus',v=>v.bar.remove.focused&&v.bar.remove.ink&&v.bar.remove.icon)
 await armWrite([f.marks[0]]);await host.key('Enter');await committed();await label('Pinned messages (1)');await starVisible(1,false);await clean();record('explicit-remove')
 // Real malformed physical journal refresh, preserved five-field metadata,
 // no eligible pin targets; the held source data is not fabricated.
 await f.damage();await read('partial-refresh',true,true);await label('Pinned messages (1)');await click(I);await selectMark(0,[f.marks[0]])
 await show(M+' .transcript-reference-bar [role="status"]');await wait('partial',v=>v.starCount===0&&v.bar.jump.disabled&&v.bar.status.text===unavailable&&v.bar.status.glyph&&v.bar.status.visible);await clean();record('actual-partial-no-pin')
 await close(true);await f.restore();ck(await E('window.__pinStorage.seed("invalid")'),'storage');raw=f.invalid;seeds++;await clean();await read('malformed-storage')
 await click(S(0));await wait('invalid',v=>v.toast.some(x=>x.text===invalidMsg&&x.glyph&&x.visible)&&pin(v,0).pressed==='false');await clean();record('malformed-storage-unchanged')
 await close();ck(await E('window.__pinStorage.seed("capacity")'),'storage');raw=JSON.stringify(f.cap);seeds++;await clean();await read('capacity')
 // Cross-star old physical pointer and distinct keyboard manager origin.
 // Removing the explicitly selected stored pin retires both old DOM nodes;
 // releasing the old physical pointer is not a new activation.
 await keyFocus(S(0),v=>pin(v,0)?.focused&&pin(v,0).ink);await traceStart(0,1);once=false;before=writes
 await host.holdMouse(S(0),async()=>{
  if(once)return false;once=true;await until('reference-pin-gesture',async()=>validGesture(await gesture(),'cross','pressed',calls,before))
  await tabTo(S(1),'focus',v=>pin(v,1)?.focused&&pin(v,1).ink);await host.key('Enter')
  await label(managerLabel);await wait('manager',v=>v.bar?.select.focused&&v.bar.select.visible&&v.bar.status.text===limit&&v.bar.status.glyph&&v.bar.status.visible)
  ck((await gesture()).oldConnected===false&&(await gesture()).otherConnected===false,'gesture');await clean()
  await selectMark(0,f.cap,true);await show(M+' .transcript-reference-identity');await wait('manager',v=>v.bar.identity.text===f.cap[0].path+' · '+f.cap[0].cwd+' · '+f.cap[0].sessionId+' · '+f.cap[0].createdAt+' · '+f.cap[0].entryId&&v.bar.identity.glyph)
  await tabTo(R,'focus',v=>v.bar.remove.focused&&v.bar.remove.ink&&v.bar.remove.icon)
  await armWrite(f.cap.slice(1));await host.key('Enter');await committed();await wait('manager',v=>!v.bar);await starFocus(1,false)
  ck(validGesture(await gesture(),'cross','retired',calls,before),'gesture');return true
 })
 await until('reference-pin-gesture',async()=>validGesture(await gesture(),'cross','released',calls,before));await clean();await traceStop();await starVisible(0,false);await starFocus(1,false);record('cross-star-cap-release-no-write')
 // Only a new deliberate, trusted keyboard activation fills the freed slot.
 await armWrite([...f.cap.slice(1),f.marks[1]]);await host.key('Enter');await committed();await starFocus(1,true);await label('Pinned messages (1)');await starVisible(0,false);await clean();record('fresh-pin-once')
 await close();await canary(2);await clean(2)
 const t=await ipc(),s=await storage();ck(equal(t.readTrace,['initial','reopen','partial-refresh','malformed-storage','capacity'])&&writes===7&&seeds===2&&calls===5,'ipc')
 record('transport-after')
 return {witnessBackendAcl:true,transportCanaries:2,actualTranscriptReads:5,exactCompleteSourceIds:true,exactExplicitMetadataWrites:7,v2SeedOperations:2,legacyV1FixtureSeed:true,legacyV1ByteIdentical:true,metadataOnly:true,twoPins:true,reopenAndExactJump:true,partialNoPin:true,malformedStorageNoWrite:true,sameStarMixedOldReleaseNoWrite:true,crossStarCapReleaseNoWrite:true,capacity127ThenFresh128:true,newStarFocusedVisibleContrast:true,unrelatedStarStable:true,fixtureReadOnlyExceptControlledPartial:true,unexpectedRouteIpc:0,reminderNoops:s.reminderNoops}
}
