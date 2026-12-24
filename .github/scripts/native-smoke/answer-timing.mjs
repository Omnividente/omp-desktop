import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
import {focusRestorePass} from './answer-timing-receipt.mjs'
const ck=(b,c)=>{if(!b)throw Error('answer-timing-'+c)}
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const mark='# isolated synthetic saved answer timing contract\n'
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
const created='2026-12-01T10:00:00Z',timestamp='2026-12-02T10:00:00Z'
export const staleError={code:'session_answers_read_failed',message:'Не удалось прочитать сохранённый ответ',details:'Сохранённая сессия больше не соответствует выбранной'}
export function projectPlan(root){return {projects:[{name:'Comparison',path:join(root,'workspace','Comparison')}]}}
const keyFor=p=>windows?p.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():p.replaceAll('\\','/').replace(/\/+$/,'')
export const answers=[
 {id:'answer-a',file:'answer-a.jsonl',title:'Recorded answer A',text:'Exact selected answer A',provider:'provider-a',model:'model-a',usage:{input:11123,cacheRead:499000,cacheWrite:0,output:17},duration:1234.5,ttft:250.25,timing:{requestMs:1234.5,firstTokenMs:250.25},timingUi:['250.3 ms','1.2 s'],tokensUi:['510,123','499,000','0','17'],partial:false},
 {id:'answer-b',file:'answer-b.jsonl',title:'Recorded answer B',text:'Exact selected answer B',provider:'provider-b',model:'model-b',usage:{input:20,cacheRead:30,cacheWrite:4,output:7},duration:5200,ttft:6000,timing:{requestMs:5200},timingUi:['Not recorded','5.2 s'],tokensUi:['54','30','4','7'],partial:false},
 {id:'answer-c',file:'answer-c.jsonl',title:'Recorded answer C',text:'Exact selected answer C',provider:'provider-c',model:'model-c',usage:{input:3,cacheRead:0,cacheWrite:2,output:11},ttft:80,timing:null,timingUi:['Not recorded','Not recorded'],tokensUi:['5','0','2','11'],partial:true}
]
export function expectedBody(r){return {body:r.text,timestamp,authorModel:{id:r.model,provider:r.provider},recordedTokens:r.usage,recordedTiming:r.timing,partial:r.partial,cropped:false}}
export function expectedArgs(r){return {path:r.filePath,expectedId:r.id,expectedProjectKey:r.projectKey,expectedCreatedAt:r.createdAt}}
const reply=(text,provider,model,duration,ttft,usage,reason='stop')=>({type:'message',timestamp,duration:999999,message:{role:'assistant',content:[{type:'text',text}],model,provider,stopReason:reason,duration,ttft,usage}})
const previousUsage={input:99,cacheRead:100,cacheWrite:37,output:42}
function journal(r){
 const header={type:'session',version:3,id:r.id,cwd:r.cwd,timestamp:r.createdAt,title:r.title,titleSource:'user'}
 const user={type:'message',timestamp,message:{role:'user',content:[{type:'text',text:'Synthetic comparison question'}]}}
 const prior=Array.from({length:r.id==='answer-a'?21:1},(_,i)=>reply('Prior longer answer '+i,'prior-provider','prior-model',15000+i*100,2000+i,previousUsage))
 const selected=reply(r.text,r.provider,r.model,r.duration,r.ttft,r.usage)
 const later=[{type:'model_change',model:'later-provider/later-model'},reply('Unfinished later answer','later-provider','later-model',88000,77000,previousUsage,'aborted'),{type:'message',message:{role:'assistant',stopReason:'toolUse',duration:44000,ttft:33000,content:[{type:'toolCall',name:'fixture'}]}}]
 return [header,user,...prior,selected,...later].map(x=>JSON.stringify(x)).join('\n')+'\n'+(r.partial?'{malformed synthetic record}\n':'')
}
async function file(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')}
async function tree(root){const out=[];async function walk(path,rel=''){const s=await lstat(path);ck(s.isDirectory()&&!s.isSymbolicLink()&&same(await realpath(path),path),'fixture');out.push(['directory',rel]);const names=(await readdir(path)).sort();ck(names.length<=32&&out.length<=128,'fixture');for(const n of names){const p=join(path,n),r=rel+'/'+n,st=await lstat(p);ck(!st.isSymbolicLink(),'fixture');if(st.isDirectory())await walk(p,r);else out.push(['file',r,await file(p)])}}await walk(root);return out}
export async function makeFixture(root,settings){
 const {projects}=projectPlan(root),project=projects[0],workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),log=join(root,'receipt.log')
 await mkdir(project.path,{mode:0o700});await mkdir(join(project.path,'.omp'),{mode:0o700});await mkdir(join(project.path,'.omp','agents'),{mode:0o700})
 ck(same(await realpath(project.path),project.path),'fixture')
 const base=Date.UTC(2026,11,24,12),rows=answers.map((a,i)=>({...a,cwd:project.path,projectKey:keyFor(project.path),createdAt:created,filePath:join(sessions,a.file),updatedAt:base-i*2000}))
 for(const row of rows){await writeFile(row.filePath,journal(row),{flag:'wx',mode:0o600});const t=new Date(row.updatedAt);await utimes(row.filePath,t,t)}
 const settingsStamp=await file(settings),workspaceStamp=await tree(workspace),agentStamp=await tree(agent);let sessionStamp=await tree(sessions),replaced=false
 async function verify(loaded=true){ck(await file(settings)===settingsStamp,'settings');ck(equal(await tree(workspace),workspaceStamp)&&equal(await tree(agent),agentStamp)&&equal(await tree(sessions),sessionStamp),'files');const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')}
 const replacement={...rows[0],id:'replacement-a',createdAt:'2026-12-03T10:00:00Z',title:'Replacement A',text:'Replacement not selected',duration:3210,ttft:99,timing:{requestMs:3210,firstTokenMs:99},updatedAt:base+10000}
 async function replace(){ck(!replaced,'fixture');await verify();const a=rows[0],before=await file(a.filePath);await writeFile(a.filePath,journal(replacement));await utimes(a.filePath,new Date(replacement.updatedAt),new Date(replacement.updatedAt));const changed=await file(a.filePath);ck(before!==changed,'files');const expected=sessionStamp.map(x=>x[0]==='file'&&x[1]==='/'+a.file?['file',x[1],changed]:x);ck(equal(await tree(sessions),expected),'files');sessionStamp=expected;replaced=true;await verify()}
 return {projects,rows,replacement,verify,replace}
}
// Exact generated app ACL is mandatory before opening the native window.
// Each pair admits only its two distinct strict identities; consumed native
// success/error bodies must match the specific selected fixture records.
export function observe(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='answer-timing-proof'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__answerProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])),same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,background=0,canaryCalls=0,canaryDone=0,canaryPending=false,pair=null,pending=0,calls=0,done=0,errors=0
 const deny=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const interceptor=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return deny()}
  if(u===versionUri&&cmd==='plugin:app|version'){
   let v;try{v=JSON.parse(a[1].body)}catch{return deny()}
   if(!canaryPending||canaryCalls!==canaryDone||!same(v,{}))return deny();canaryCalls++
  }else if(safe.has(cmd)){if(++background>256)return deny()}
  else{
   if(cmd!=='read_saved_answer_preview'||!pair||pending>=2)return deny();let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
   const op=pair.find(x=>!x.sent&&same(args,x.args));if(!op)return deny();op.sent=true;pending++;calls++
   let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return deny()}
   return p.then(r=>{
    if(r?.headers?.get('Tauri-Response')!==(op.error?'error':'ok')||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny()}
    const orig=r.json.bind(r);let used=false
    r.json=async()=>{if(used){bad++;return null}used=true;try{const data=await orig();if(!same(data,op.body))bad++;else if(op.error)errors++;return data}catch{bad++;return null}finally{pending--;done++;op.done=true;if(pair.every(x=>x.done))pair=null}}
    return r
   },()=>{pending--;return deny()})
  }
  try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny())}catch{return deny()}
 }
 window.fetch=interceptor;window.console.warn=guard;if(window.fetch!==interceptor||window.console.warn!==guard)return false
 window.__answerProof=Object.freeze({
  canary(){if(canaryPending||bad||pending||pair||canaryCalls!==canaryDone||canaryDone>=2||window.fetch!==interceptor||window.console.warn!==guard)return false;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canaryCalls!==canaryDone+1)bad++;else canaryDone++}catch{bad++}finally{canaryPending=false}})();return true},
  arm(ops){if(bad||pair||pending||calls!==done||calls>=6||canaryDone!==1||!Array.isArray(ops)||ops.length!==2||same(ops[0].args,ops[1].args))return false;pair=ops.map(op=>({...op,sent:false,done:false}));return true},
  read(){return {installed:window.fetch===interceptor&&window.console.warn===guard,bad,pending,armed:!!pair,calls,done,errors,canaryCalls,canaryDone,canaryPending,background}}
 })
 return true
}
export function cleanTransport(v,calls,errors=0,canaries=1){return v?.installed===true&&v.bad===0&&v.pending===0&&v.armed===false&&v.calls===calls&&v.done===calls&&v.errors===errors&&v.canaryCalls===canaries&&v.canaryDone===canaries&&v.canaryPending===false&&Number.isSafeInteger(v.background)&&v.background>=0&&v.background<=256}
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
    const st=getComputedStyle(v);if(st.visibility!=='visible'||st.display==='none'||!(Number(st.opacity)>0))return false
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
 const ink=e=>{if(!e)return false;const s=getComputedStyle(e);return e.matches(':focus-visible')&&s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0&&nontransparent(s.outlineColor)}
 // The scoped R3 CSS intentionally paints this opener even when WebKit's
 // programmatically restored focus has no :focus-visible pseudo-state.
 const outline=e=>{
  const none={style:false,width:false,offset:false,color:false,bounds:false,sides:false}
  if(!e||!e.isConnected)return none
  const s=getComputedStyle(e),b=e.getBoundingClientRect(),width=parseFloat(s.outlineWidth),offset=parseFloat(s.outlineOffset),extent=width+offset
  const style=s.outlineStyle==='solid',two=width===2,off=offset===2
  // The isolated app uses the stock dark theme; never infer a ring from color alone.
  const col=s.outlineColor.replace(/\s+/g,'').toLowerCase(),accent=s.getPropertyValue('--accent').trim().toLowerCase()
  const color=nontransparent(s.outlineColor)&&accent==='#b9f27c'&&['rgb(185,242,124)','rgba(185,242,124,1)'].includes(col)
  let finite=[b.left,b.right,b.top,b.bottom,b.width,b.height,extent].every(Number.isFinite)&&b.width>0&&b.height>0&&extent>0
  const clip={left:0,right:innerWidth,top:0,bottom:innerHeight},clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
  let ordinaryClip=true
  for(let v=e;v;v=v.parentElement){
   const st=getComputedStyle(v)
   // A clip-path can hide the whole outside stroke while all hit samples
   // return an ancestor. The stock opener route uses no such clipping.
   if([st.clipPath,st.webkitClipPath].some(x=>typeof x==='string'&&x.trim()!==''&&x.trim()!=='none'))ordinaryClip=false
   if(v===e)continue
   const x=clipped(st.overflowX),y=clipped(st.overflowY)
   if(x||y){const r=v.getBoundingClientRect(),l=r.left+v.clientLeft,t=r.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
  }
  const bounds=finite&&ordinaryClip&&b.left-extent>=clip.left-1&&b.right+extent<=clip.right+1&&b.top-extent>=clip.top-1&&b.bottom+extent<=clip.bottom+1
  // The actual nontransparent computed stroke must have unoccluded middle
  // samples on all four sides. Hit-test cannot prove raster pixels; it rejects
  // a covered or out-of-viewport side rather than equating a CSS rule with ink.
  const delta=offset+width/2,x=(b.left+b.right)/2,y=(b.top+b.bottom)/2
  const sides=finite&&delta>0&&[[x,b.top-delta],[x,b.bottom+delta],[b.left-delta,y],[b.right+delta,y]].every(([px,py])=>{
   if(px<clip.left||px>=clip.right||py<clip.top||py>=clip.bottom)return false
   const hit=document.elementFromPoint(px,py)
   return !!hit&&(hit===e||e.contains(hit)||hit.contains(e))
  })
  return {style,width:two,offset:off,color,bounds,sides}
 }
 const control=e=>{if(!visible(e))return false;const s=getComputedStyle(e);return nontransparent(s.color)&&nontransparent(s.webkitTextFillColor||s.color)}
 const owner=e=>({text:e?.innerText??null,glyph:glyph(e,true),visible:visible(e),focused:active===e,ink:ink(e),disabled:e?.disabled??null})
 const group=(s,selector)=>{const dl=s.querySelector(selector);if(!dl)return null;const p=document.getElementById(dl.getAttribute('aria-labelledby')??'');return {label:owner(p),associated:!!p&&p.parentElement===dl.parentElement&&p.id===dl.getAttribute('aria-labelledby'),rows:[...dl.children].map(d=>({dt:owner(d.querySelector('dt')),dd:owner(d.querySelector('dd'))}))}}
 const sides=[...(modal?.querySelectorAll('.answer-comparison-side')??[])].map(s=>{const sel=s.querySelector('select'),head=s.querySelector('h3'),model=s.querySelector('.answer-comparison-model'),body=s.querySelector('pre');return {heading:owner(head),select:{value:sel?.value??null,visible:control(sel),focused:active===sel,ink:ink(sel),disabled:sel?.disabled??null,associated:!!head&&head.id===sel?.getAttribute('aria-labelledby')&&head.id===s.getAttribute('aria-labelledby'),options:[...(sel?.options??[])].map(o=>({value:o.value,text:o.textContent,disabled:o.disabled}))},path:owner(s.querySelector('bdi.answer-comparison-path')),model:owner(model),modelExact:owner(model?.querySelector('bdi')),tokens:group(s,'.answer-comparison-tokens'),timings:group(s,'.answer-comparison-timings'),body:owner(body),bodyLabel:body?.getAttribute('aria-label')??null,statuses:[...s.querySelectorAll('[role=status]')].map(owner)}})
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),documentFocused:document.hasFocus(),homeReady:!!document.querySelector('.runtime-pill.is-ready'),terminalPanes:document.querySelectorAll('.terminal-pane').length,activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1]),opener:{...owner(opener),focusVisible:opener?.matches(':focus-visible')===true,outline:outline(opener)},modal:!!modal,valid:modal?.getAttribute('role')==='dialog'&&modal.getAttribute('aria-modal')==='true',title:owner(modal?.querySelector('h2')),project:owner(modal?.querySelector('.settings-header bdi')),help:help.map(owner),filter:owner(filter),filterAssociated:!!filter&&filter.closest('label')?.contains(search)===true,search:{focused:active===search,visible:control(search)},submit:owner(submit),sides}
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('template-draft-foreground')}
}

const timingLabels=['First token','Full request'],tokensLabels=['Input including cache','Cache read','Cache write','Output']
const timingScope='Measurements saved by OMP for loaded completed answers. The first token may not be the first visible text. Request time is not total turn time.'
const partialLabel='The history was only partially read. A newer answer may not be shown.'
const unavailable='The session could not be read or is no longer available.'
export function exactGroup(g,label,terms,values){
 return g?.associated===true&&g.label?.text===label&&Array.isArray(g.rows)&&g.rows.length===terms.length&&g.rows.every((r,i)=>r.dt?.text===terms[i]&&r.dd?.text===values[i])
}
export function glyphGroup(g){return g?.label?.glyph===true&&g.label.visible===true&&g.rows.every(r=>r.dt?.glyph===true&&r.dt.visible===true&&r.dd?.glyph===true&&r.dd.visible===true)}
export function exactSide(s,r,side){
 return s?.heading?.text===side&&s.select?.associated===true&&s.select.value===r.filePath&&s.path?.text===r.filePath&&s.model?.text==='Model for this answer: '+r.provider+' / '+r.model&&s.modelExact?.text===r.provider+' / '+r.model&&s.body?.text===r.text&&s.bodyLabel===side&&exactGroup(s.tokens,'Tokens recorded by OMP (not a quota):',tokensLabels,r.tokensUi)&&exactGroup(s.timings,'Timings recorded by OMP:',timingLabels,r.timingUi)&&equal(s.statuses.map(x=>x.text),r.partial?[partialLabel]:[])
}
export function focusRestoreSample(v,projectIdentity,afterScroll){
 const o=v.opener??{},r=o.outline??{}
 return {afterScroll:afterScroll===true,documentFocused:v.documentFocused===true,homeReady:v.homeReady===true,projectIdentity:projectIdentity===true,modalClosed:v.modal===false,openerFocused:o.focused===true,openerVisible:o.visible===true,openerGlyph:o.glyph===true,openerEnabled:o.disabled===false,outlineStyle:r.style===true,outlineWidth:r.width===true,outlineOffset:r.offset===true,outlineColor:r.color===true,outlineBounds:r.bounds===true,outlineSides:r.sides===true,focusVisible:o.focusVisible===true}
}
export async function exercise(host,exe,f,record,recordRestore=()=>{}){
 const M='.answer-comparison-panel',O='.workspace-recent-heading button[aria-haspopup="dialog"]',I=M+' .answer-comparison-filter input',Read=M+' footer button',side=i=>M+' .answer-comparison-grid > .answer-comparison-side:nth-child('+(i+1)+')',sel=i=>side(i)+' select',group=(i,which)=>side(i)+' .answer-comparison-usage:has(.answer-comparison-'+which+')',[A,B,C]=f.rows
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),ipc=()=>E('window.__answerProof.read()')
 const paint=async()=>{await E('(()=>{window.__answerFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__answerFrames=2));return true})()');await until('answer-timing-paint',()=>E('window.__answerFrames===2'))}
 const wait=(tag,pred)=>until('answer-timing-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const projectIdentity=v=>v.terminalPanes===0&&v.activeProject.includes(f.projects[0].path)&&equal(v.projectPaths,[f.projects[0].path])
 const sameProject=v=>v.shell&&projectIdentity(v)
 let calls=0,errors=0
 const clean=async(c=1)=>{await paint();ck(cleanTransport(await ipc(),calls,errors,c),'ipc');await f.verify()}
 const canary=async(n)=>{ck(await E('window.__answerProof.canary()'),'transport');await until('answer-timing-transport',async()=>cleanTransport(await ipc(),calls,errors,n),10000)}
 const show=async s=>{ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()'),'focus');await paint()}
 const click=async s=>{await show(s);ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(s)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'focus');await host.click(s)}
 const focusSelect=async i=>{await click(I);let v=await wait('selection-focus',x=>x.search.focused&&x.search.visible)
  const marker=()=>E('(()=>[...document.querySelectorAll(".answer-comparison-panel button,.answer-comparison-panel input,.answer-comparison-panel select,.answer-comparison-panel pre")].indexOf(document.activeElement))()')
  for(let n=0;n<6&&!v.sides[i]?.select.focused;n++){const before=await marker();await host.key('Tab');await until('answer-timing-selection-focus',async()=>await marker()!==before,5000);v=await state()}
  await show(sel(i));await wait('selection-focus',x=>x.sides[i]?.select.focused&&x.sides[i].select.ink&&x.sides[i].select.visible&&x.sides[i].select.associated)}
 const selectNext=async(i,r)=>{await focusSelect(i);await host.key('ArrowDown');await wait('selection',v=>sameProject(v)&&v.sides[i]?.select.value===r.filePath&&v.sides.every(s=>s.body.text===null&&s.timings===null&&s.tokens===null));await show(side(i)+' > bdi.answer-comparison-path');await wait('glyph',v=>v.sides[i].path.text===r.filePath&&v.sides[i].path.glyph);await clean()}
 const armPair=async(a,b,stale=false)=>{const ops=[{args:expectedArgs(a),body:stale?staleError:expectedBody(a),error:stale},{args:expectedArgs(b),body:expectedBody(b),error:false}];ck(await E('window.__answerProof.arm('+JSON.stringify(ops)+')'),'ipc');calls+=2;if(stale)errors++}
 const openRead=async(a,b,stale=false)=>{await show(Read);await wait('glyph',v=>v.submit.text==='Read answers'&&v.submit.glyph&&v.submit.visible&&v.submit.disabled===false);await armPair(a,b,stale);await click(Read)}
 const viewScope=async()=>{await show(M+' > p.field-help:nth-of-type(2)');await wait('scope',v=>v.help.length===2&&v.help[1].text===timingScope&&v.help[1].glyph&&v.help[1].visible)}
 const viewSide=async(i,r)=>{const name=i===0?'First session':'Second session'
  await wait('answer',v=>sameProject(v)&&exactSide(v.sides[i],r,name))
  await show(side(i)+' > h3');await wait('glyph',v=>v.sides[i].heading.text===name&&v.sides[i].heading.glyph)
  await show(side(i)+' > bdi.answer-comparison-path');await wait('glyph',v=>v.sides[i].path.glyph&&v.sides[i].path.text===r.filePath)
  await show(side(i)+' .answer-comparison-model');await wait('glyph',v=>v.sides[i].model.glyph&&v.sides[i].modelExact.glyph)
  await show(group(i,'tokens'));await wait('tokens',v=>exactGroup(v.sides[i].tokens,'Tokens recorded by OMP (not a quota):',tokensLabels,r.tokensUi)&&glyphGroup(v.sides[i].tokens))
  await show(group(i,'timings'));await wait('timing',v=>exactGroup(v.sides[i].timings,'Timings recorded by OMP:',timingLabels,r.timingUi)&&glyphGroup(v.sides[i].timings))
  await show(side(i)+' .answer-comparison-text');await wait('glyph',v=>v.sides[i].body.text===r.text&&v.sides[i].body.glyph&&v.sides[i].body.visible)
  if(r.partial){await show(side(i)+' > p[role=status]');await wait('partial',v=>v.sides[i].statuses.length===1&&v.sides[i].statuses[0].text===partialLabel&&v.sides[i].statuses[0].glyph)}
 }
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>sameProject(v)&&!v.modal&&v.opener.text==='Compare saved answers')
 await until('answer-timing-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='answer-timing-metadata')return false;throw e}},20000)
 ck(await E('('+observe+')()'),'ipc');await canary(1);await clean();record('transport-before')
 await show(O);await wait('glyph',v=>v.opener.glyph&&v.opener.visible);await click(O)
 await wait('modal',v=>sameProject(v)&&v.modal&&v.valid&&v.title.text==='Compare saved answers'&&v.project.text==='Comparison'&&v.submit.disabled&&v.sides.length===2&&v.sides.every((s,i)=>s.heading.text===(i===0?'First session':'Second session')&&s.select.associated&&s.select.value===''&&equal(s.select.options.map(o=>o.value),['',A.filePath,B.filePath,C.filePath])&&equal(s.select.options.map(o=>o.text),['Choose a session',...f.rows.map(r=>r.title+' · '+r.file)])&&s.body.text===null&&s.timings===null))
 await show(M+' .settings-header');await wait('glyph',v=>v.title.glyph&&v.project.glyph)
 await show(M+' > p.field-help');await wait('glyph',v=>v.help.length===1&&v.help[0].text==='Choose two sessions in this project. The last completed answer found in each is shown. No terminals are started.'&&v.help[0].glyph)
 await show(M+' .answer-comparison-filter span');await wait('glyph',v=>v.filter.text==='Filter by title, model or path'&&v.filter.glyph&&v.filterAssociated)
 await clean();record('modal-zero-read')
 await selectNext(0,A);await wait('selection',v=>v.sides[1].select.options.find(o=>o.value===A.filePath)?.disabled===true)
 await selectNext(1,B);await wait('selection',v=>v.sides[0].select.options.find(o=>o.value===B.filePath)?.disabled===true&&!v.submit.disabled);record('pair-selected-zero-read')
 await openRead(A,B);await wait('answer',v=>exactSide(v.sides[0],A,'First session')&&exactSide(v.sides[1],B,'Second session'));await clean();await viewScope();await viewSide(0,A);await viewSide(1,B);await clean();record('pair-ab-recorded')
 // A new selection clears both prior results before any new request.
 await selectNext(1,C);record('changed-selection-cleared')
 await openRead(A,C);await wait('answer',v=>exactSide(v.sides[0],A,'First session')&&exactSide(v.sides[1],C,'Second session'));await clean();await viewScope();await viewSide(0,A);await viewSide(1,C);await clean();record('pair-ac-unknown-partial')
 // Isolated deliberate same-path journal replacement only. No catalog refresh
 // or synthetic event: the actual reader must refuse the old captured header.
 await f.replace();await clean();await openRead(A,C,true)
 await wait('stale',v=>sameProject(v)&&v.sides[0].path.text===A.filePath&&v.sides[0].body.text===null&&v.sides[0].model.text===null&&v.sides[0].tokens===null&&v.sides[0].timings===null&&equal(v.sides[0].statuses.map(x=>x.text),[unavailable])&&exactSide(v.sides[1],C,'Second session'))
 await clean();await show(side(0)+' > p[role=status]');await wait('stale',v=>v.sides[0].statuses[0].text===unavailable&&v.sides[0].statuses[0].glyph);await viewSide(1,C);await clean();record('stale-header-refused')
 // Keep the original pointer Read → actual Escape path. Never add a
 // modality-changing Tab workaround. Store only fixed boolean predicates.
 await host.key('Escape');await paint()
 const remember=(v,afterScroll)=>{const sample=focusRestoreSample(v,projectIdentity(v),afterScroll);recordRestore(sample);return focusRestorePass(sample)}
 remember(await state(),false);await show(O)
 await wait('close',v=>remember(v,true));record('focus-restored')
 await canary(2);await clean(2);ck(remember(await state(),true),'close');record('transport-after')
 return {witnessBackendAcl:true,transportCanaries:2,actualExplicitPairs:3,actualPreviewReads:6,zeroSelectionReads:true,exactASelectedTiming:true,invalidTtftUnknown:true,missingBothUnknown:true,recordedModelTokensAndBody:true,visibleTimingLabelsValuesAndScope:true,actualPartialDisclosure:true,selectionClearsBoth:true,actualStaleHeaderRefused:true,staleNoTiming:true,exactFixtureReplacementOnly:true,settingsOtherFilesUnchanged:true,keyboardSelectAndEscapeFocus:true,unexpectedRouteIpc:0}
}
