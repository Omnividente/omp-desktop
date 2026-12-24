import {lstat,mkdir,readFile,readdir,realpath,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('template-draft-'+c)}
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const mark='# isolated synthetic project template draft contract\n'
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
export const sourceFile='team/проверка.md'
export const rawSource='---\ndescription: Preview\n---\n  {{ args[0] }} [not a link](https://example.test/) $1\nUnicode: Ревью 检查 e\u0301\n  '
export const otherSource='  Other project source $1 \n', oldA='Prior saved draft A',oldB='Prior saved draft B'
export const templates=Object.freeze({'blank.md':' \n  ','boundary.md':'😀'.repeat(8192),'large.md':'x'.repeat(16385),[sourceFile]:rawSource})
export function projectPlan(root){const r=join(root,'workspace');return {projects:['Alpha','Bravo'].map(group=>({name:'Project',path:join(r,group,'Project')}))}}
async function file(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')}
async function tree(root){const out=[];async function walk(path,rel=''){const s=await lstat(path);ck(s.isDirectory()&&!s.isSymbolicLink()&&same(await realpath(path),path),'fixture');out.push(['directory',rel]);const names=(await readdir(path)).sort();ck(names.length<=32&&out.length<=128,'fixture');for(const n of names){const p=join(path,n),r=rel+'/'+n,st=await lstat(p);ck(!st.isSymbolicLink(),'fixture');if(st.isDirectory())await walk(p,r);else out.push(['file',r,await file(p)])}}await walk(root);return out}
export async function makeFixture(root,settings){
 const {projects}=projectPlan(root),workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),log=join(root,'receipt.log')
 for(const [i,p] of projects.entries()){
  const parent=join(workspace,i===0?'Alpha':'Bravo');await mkdir(parent,{mode:0o700});await mkdir(p.path,{mode:0o700})
  for(const d of ['.omp','.omp/agents','.omp/prompts','.omp/prompts/team']){const path=join(p.path,...d.split('/'));await mkdir(path,{mode:0o700});ck(same(await realpath(path),path),'fixture')}
  const entries=i===0?Object.entries(templates):[[sourceFile,otherSource]]
  for(const [name,value] of entries){const path=join(p.path,'.omp','prompts',...name.split('/'));await writeFile(path,value,{flag:'wx',mode:0o600});ck(await readFile(path,'utf8')===value,'fixture')}
 }
 const settingsStamp=await file(settings),workspaceStamp=await tree(workspace),sessionStamp=await tree(sessions),agentStamp=await tree(agent)
 async function verify(loaded=true){ck(await file(settings)===settingsStamp,'settings');ck(equal(await tree(workspace),workspaceStamp)&&equal(await tree(agent),agentStamp)&&equal(await tree(sessions),sessionStamp),'files');const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')}
 return {projects,paths:Object.keys(templates).sort(),verify}
}
// Seed only two actual native WebView draft keys in the disposable profile.
// This is fixture preparation, not a product save or a replacement for Storage.
export function seedDrafts(paths,a,b){
 if(paths.length!==2||paths[0]===paths[1])return false
 const ls=window.localStorage,keys=paths.map(p=>'omp-desktop.project-prompt-draft.v1:'+JSON.stringify(p))
 if(keys.some(k=>ls.getItem(k)!==null))return false
 ls.setItem(keys[0],JSON.stringify(a));ls.setItem(keys[1],JSON.stringify(b))
 return ls.getItem(keys[0])===JSON.stringify(a)&&ls.getItem(keys[1])===JSON.stringify(b)
}
// Exact delegate-only Storage guard. No in-memory replacement, no fake Save.
// Assert full actual storage snapshot, not only the two observed draft keys.
export function observeStorage(paths,a,b,source){
 const ls=window.localStorage,p=Object.getPrototypeOf(ls),set=p.setItem,remove=p.removeItem,clear=p.clear,get=p.getItem,key=p.key
 if(window.__draftStorage||[set,remove,clear,get,key].some(x=>typeof x!=='function'))return false
 const keys=paths.map(x=>'omp-desktop.project-prompt-draft.v1:'+JSON.stringify(x)),old=[JSON.stringify(a),JSON.stringify(b)],next=JSON.stringify(source)
 const snapshot=()=>{if(ls.length>128)return null;const arr=[];let total=0;for(let i=0;i<ls.length;i++){const k=Reflect.apply(key,ls,[i]),v=Reflect.apply(get,ls,[k]);if(typeof k!=='string'||typeof v!=='string'||(total+=k.length+v.length)>250000)return null;arr.push([k,v])}return arr.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)}
 const initial=snapshot();if(!initial||keys.some((k,i)=>Reflect.apply(get,ls,[k])!==old[i]))return false
 const expected=initial.map(([k,v])=>[k,k===keys[0]?next:v])
 let armed=false,writes=0,bad=0
 const deny=()=>{bad++;throw Error('witness refused storage write')}
 const setter=function(k,v){if(this!==ls||!armed||writes!==0||k!==keys[0]||v!==next||JSON.stringify(snapshot())!==JSON.stringify(initial))return deny();armed=false;writes++;const r=Reflect.apply(set,this,[k,v]);if(JSON.stringify(snapshot())!==JSON.stringify(expected))bad++;return r}
 let reminderNoops=0
 // App render evaluates the OMP update reminder's expired/missing read. Only
 // the exact already absent synthetic-profile key can be delegated as a no-op;
 // never allow removal of an existing value or a second key.
 const remover=function(k){if(this!==ls||k!=='omp-desktop:omp-update-snoozed-until'||Reflect.apply(get,ls,[k])!==null||reminderNoops>=512)return deny();const before=JSON.stringify(snapshot());if(before!==JSON.stringify(writes?expected:initial))return deny();reminderNoops++;const r=Reflect.apply(remove,this,[k]);if(JSON.stringify(snapshot())!==before)bad++;return r}, clearer=function(){return deny()}
 p.setItem=setter;p.removeItem=remover;p.clear=clearer
 const installed=()=>p.setItem===setter&&p.removeItem===remover&&p.clear===clearer&&p.getItem===get&&p.key===key
 if(!installed())return false
 window.__draftStorage=Object.freeze({arm(){if(!installed()||bad||writes||armed||JSON.stringify(snapshot())!==JSON.stringify(initial))return false;armed=true;return true},read(){return {installed:installed(),bad,writes,armed,reminderNoops,original:JSON.stringify(snapshot())===JSON.stringify(initial),saved:JSON.stringify(snapshot())===JSON.stringify(expected),other:Reflect.apply(get,ls,[keys[1]])===old[1]}}})
 return true
}
export function cleanStorage(v,saved=false){return v?.installed===true&&v.bad===0&&v.writes===(saved?1:0)&&v.armed===false&&v.original===!saved&&v.saved===saved&&v.other===true&&Number.isSafeInteger(v.reminderNoops)&&v.reminderNoops>=0&&v.reminderNoops<=512}
// The actual compiled ACL rejects every native command outside the narrow
// bootstrap/metadata/list/read set irrespective of custom-protocol fallback.
export function observe(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='template-draft-proof'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__draftProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])),same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,background=0,canaryCalls=0,canaryDone=0,canaryPending=false,active=null,pending=0,calls=0,done=0,trace=null
 const deny=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(!trace||e.key!==trace.key)return
  if(!e.isTrusted||!document.hasFocus()||trace.events.length>=256){bad++;return}
  const panel=document.querySelector('.project-prompt-draft'),editor=panel?.querySelector('textarea')
  trace.events.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',oldTarget:e.target===trace.target,oldConnected:trace.target.isConnected,oldFocused:document.activeElement===trace.target,panel:!!panel,editorFocused:document.activeElement===editor,editorExact:!!editor&&editor.value===trace.value,done})
 },true)
 document.addEventListener('click',e=>{if(!trace||trace.key!=='Enter')return
  const panel=document.querySelector('.project-prompt-draft'),editor=panel?.querySelector('textarea')
  if(!e.isTrusted||!document.hasFocus()||trace.clicks.length>=4){bad++;return}
  trace.clicks.push({position:trace.events.length,target:e.target===trace.target||trace.target.contains(e.target),connected:trace.target.isConnected,focused:document.activeElement===trace.target,editorExact:!!editor&&editor.value===trace.value})
 },true)
 const interceptor=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return deny()}
  if(u===versionUri&&cmd==='plugin:app|version'){
   let v;try{v=JSON.parse(a[1].body)}catch{return deny()}
   if(!canaryPending||canaryCalls!==canaryDone||!same(v,{}))return deny();canaryCalls++
  }else if(safe.has(cmd)){if(++background>256)return deny()}
  else{
   if(!active||pending||active.cmd!==cmd)return deny();const op=active;let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
   if(!same(args,op.args))return deny();pending++;calls++
   let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return deny()}
   return p.then(r=>{
    if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny()}
    const orig=r.json.bind(r);let used=false
    r.json=async()=>{if(used){bad++;return null}used=true;try{const data=await orig();if(!same(data,op.body))bad++;return data}catch{bad++;return null}finally{pending--;done++;active=null}}
    return r
   },()=>{pending--;return deny()})
  }
  try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny())}catch{return deny()}
 }
 window.fetch=interceptor;window.console.warn=guard;if(window.fetch!==interceptor||window.console.warn!==guard)return false
 window.__draftProof=Object.freeze({
  canary(){if(canaryPending||bad||pending||active||canaryCalls!==canaryDone||canaryDone>=2||window.fetch!==interceptor||window.console.warn!==guard)return false;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canaryCalls!==canaryDone+1)bad++;else canaryDone++}catch{bad++}finally{canaryPending=false}})();return true},
  arm(op){if(bad||active||pending||calls!==done||calls>=8||canaryDone!==1||!['list_project_prompts','read_project_prompt'].includes(op?.cmd))return false;active=op;return true},
  armKey(key,selector,value){const target=document.querySelector(selector);if(bad||trace||!['Enter',' '].includes(key)||!target||document.activeElement!==target)return false;trace={key,target,value,events:[],clicks:[]};return true},
  stopKey(){if(bad||!trace)return false;trace=null;return true},
  read(){return {installed:window.fetch===interceptor&&window.console.warn===guard,bad,pending,active:active?.cmd??null,calls,done,canaryCalls,canaryDone,canaryPending,background,targetConnected:trace?.target.isConnected??null,targetFocused:trace?document.activeElement===trace.target:null,events:trace?[...trace.events]:null,clicks:trace?[...trace.clicks]:null}}
 })
 return true
}
export function cleanTransport(v,calls,canaries=1){return v?.installed===true&&v.bad===0&&v.pending===0&&v.active===null&&v.calls===calls&&v.done===calls&&v.canaryCalls===canaries&&v.canaryDone===canaries&&v.canaryPending===false&&Number.isSafeInteger(v.background)&&v.background>=0&&v.background<=256}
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
 const c=document.querySelector('.project-prompt-card'),p=c?.querySelector('.project-prompt-preview'),u=p?.querySelector('.project-prompt-use-draft'),q=p?.querySelector('textarea'),copy=p?.querySelector('.markdown-copy-button'),d=document.querySelector('.project-prompt-draft'),field=d?.querySelector('textarea'),replacement=d?.querySelector('.project-draft-source button'),save=d?.querySelector('.project-prompt-draft-actions button.primary'),keep=d?.querySelector('.project-prompt-draft-actions > button.button.secondary:nth-of-type(1)'),discard=d?.querySelector('.project-prompt-draft-actions > button.button.secondary:nth-of-type(2)'),current=document.activeElement,heading=p?.querySelector('h3'),reason=u?.getAttribute('aria-describedby')?document.getElementById(u.getAttribute('aria-describedby')):null
 const ink=e=>{if(!e)return false;const s=getComputedStyle(e);return e.matches(':focus-visible')&&s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0&&nontransparent(s.outlineColor)}
 const control=e=>{if(!visible(e))return false;const s=getComputedStyle(e);return nontransparent(s.color)&&nontransparent(s.webkitTextFillColor||s.color)}
 const owner=(e,view=false)=>({text:e?.innerText??null,glyph:glyph(e,view),visible:visible(e),focused:current===e,ink:ink(e),disabled:e?.disabled??null})
 const project=d?.querySelectorAll('.project-prompt-draft-identity bdi'),source=d?.querySelector('.project-draft-template-source'),srcFile=source?.querySelector('bdi'),label=d?.querySelector('.project-prompt-draft-body label'),status=d?.querySelector('.project-prompt-draft-body [role=status]'),alert=d?.querySelector('.project-prompt-draft-body [role=alert]')
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),terminalPanes:document.querySelectorAll('.terminal-pane').length,activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1]),
  card:!!c,files:[...(c?.querySelectorAll('.project-prompt-file')??[])].map(e=>owner(e)),heading:owner(heading,true),preview:q?{value:q.value,readOnly:q.readOnly,visible:control(q),focused:current===q}:null,use:owner(u,true),copy:owner(copy,true),reason:reason?owner(reason,true):null,
  modal:d?{valid:d.getAttribute('role')==='dialog'&&d.getAttribute('aria-modal')==='true',title:owner(d.querySelector('h2'),true),projectName:owner(project?.[0],true),projectPath:owner(project?.[1],true),source:owner(source,true),sourceFile:owner(srcFile,true),label:{...owner(label,true),associated:!!label&&!!field&&typeof field.id==="string"&&field.id.length>0&&label.htmlFor===field.id&&label.control===field&&field.labels?.length===1&&field.labels[0]===label},replace:replacement?owner(replacement,true):null,save:owner(save,true),keep:keep?owner(keep,true):null,discard:discard?owner(discard,true):null,status:status?owner(status,true):null,alert:alert?owner(alert,true):null,editor:field?{value:field.value,visible:control(field),focused:current===field,ink:ink(field),invalid:field.getAttribute('aria-invalid'),start:field.selectionStart,end:field.selectionEnd}:null}:null}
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
export function deferredKey(v,released=false){
 if(v?.installed!==true||v.bad!==0||!Array.isArray(v.events)||v.events.length>256)throw Error('template-draft-key-trust')
 const k=v.events;if(!k.length)return false
 if(k[0].kind!=='down'||!k[0].oldTarget||!k[0].oldFocused||!k[0].oldConnected||!k[0].panel||!k[0].editorExact)throw Error('template-draft-key-order')
 const up=k.findIndex(x=>x.kind==='up');if(up!==-1&&(!released||up!==k.length-1))throw Error('template-draft-key-order')
 if(k.slice(1,up===-1?undefined:up).some(x=>x.kind!=='repeat'||!x.oldTarget||!x.oldFocused||!x.oldConnected||!x.panel||!x.editorExact))throw Error('template-draft-key-order')
 if(released&&up===-1)return false
 if(up!==-1&&(!k[up].oldTarget||!k[up].oldFocused||!k[up].oldConnected||!k[up].panel||!k[up].editorExact))throw Error('template-draft-key-order')
 return k.slice(1,up===-1?undefined:up).some(x=>x.kind==='repeat')
}
export function mixedProgress(v,released=false){
 if(!deferredKey(v,released))return false
 const c=v.clicks;if(!Array.isArray(c)||c.length>1)throw Error('template-draft-mixed-key')
 if(!c.length)return false
 const click=c[0]
 if(!Number.isSafeInteger(click.position)||click.position<2||click.position>v.events.length||!click.target||!click.connected||!click.focused||!click.editorExact)throw Error('template-draft-mixed-key')
 return v.events.slice(click.position).some(x=>x.kind==='repeat'&&x.oldTarget&&x.oldConnected&&x.oldFocused&&x.editorExact)
}
export function staleKey(v,before,after,released=false){
 if(v?.installed!==true||v.bad!==0||!Array.isArray(v.events)||v.events.length>256)throw Error('template-draft-key-trust')
 const k=v.events;if(!k.length)return false
 if(k[0].kind!=='down'||!k[0].oldTarget||!k[0].oldFocused||!k[0].oldConnected||k.some(x=>x.panel)||k[0].done!==before)throw Error('template-draft-key-order')
 const up=k.findIndex(x=>x.kind==='up');if(up!==-1&&(!released||up!==k.length-1))throw Error('template-draft-key-order')
 if(k.slice(1,up===-1?undefined:up).some(x=>x.kind!=='repeat'))throw Error('template-draft-key-order')
 if(released&&up===-1)return false
 const mid=k.slice(1,up===-1?undefined:up)
 return mid.some(x=>x.oldConnected&&x.oldTarget&&x.oldFocused&&x.done===before)&&mid.some(x=>!x.oldConnected&&!x.oldFocused&&x.done===after)&&v.targetConnected===false&&v.targetFocused===false
}
export async function exercise(host,exe,f,record){
 const D='.project-prompt-card',P=D+' .project-prompt-preview',U=P+' .project-prompt-use-draft',Q=P+' textarea',C=P+' .markdown-copy-button',M='.project-prompt-draft',Edi=M+' textarea',R=M+' .project-draft-source button',Save=M+' .project-prompt-draft-actions button.primary',Keep=M+' .project-prompt-draft-actions > button.button.secondary:nth-of-type(1)',Discard=M+' .project-prompt-draft-actions > button.button.secondary:nth-of-type(2)',A=f.projects[0],B=f.projects[1]
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),ipc=()=>E('window.__draftProof.read()'),storage=()=>E('window.__draftStorage.read()')
 const paint=async()=>{await E('(()=>{window.__draftFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__draftFrames=2));return true})()');await until('template-draft-paint',()=>E('window.__draftFrames===2'))}
 const wait=(tag,pred)=>until('template-draft-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const sameProject=v=>v.shell&&v.terminalPanes===0&&v.activeProject.includes(A.path)&&equal([...v.projectPaths].sort(),[A.path,B.path].sort())
 let calls=0,saved=false
 const clean=async(c=1)=>{await paint();ck(cleanTransport(await ipc(),calls,c),'ipc');ck(cleanStorage(await storage(),saved),'storage');await f.verify()}
 const canary=async(n)=>{ck(await E('window.__draftProof.canary()'),'transport');await until('template-draft-transport',async()=>cleanTransport(await ipc(),calls,n),10000)}
 const show=async sel=>{ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(sel)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()'),'focus');await paint()}
 const click=async sel=>{await show(sel);ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(sel)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'focus');await host.click(sel)}
 const arm=async (cmd,args,body)=>{ck(await E('window.__draftProof.arm('+JSON.stringify({cmd,args,body})+')'),'ipc');calls++}
 const row=name=>D+' .project-prompt-list > li:nth-child('+(f.paths.indexOf(name)+1)+') > button'
 const read=async name=>{ck(f.paths.includes(name),'fixture');await arm('read_project_prompt',{workspacePath:A.path,relativePath:name},templates[name]);await click(row(name));await wait('preview',v=>sameProject(v)&&v.preview?.value===templates[name]&&v.preview.readOnly&&v.heading.text===name&&v.use.text==='Use template source in draft');await clean()}
 const copyShown=v=>v.copy.text==='Copy source'&&v.copy.glyph&&v.copy.visible&&v.copy.disabled===false
 const labelShown=v=>v.modal?.label.text==='Prompt text'&&v.modal.label.associated===true&&v.modal.label.glyph&&v.modal.label.visible
 const focusUse=async()=>{await click(Q);await host.key('Tab');await show(C);await wait('copy-visible',v=>copyShown(v)&&v.copy.focused&&v.copy.ink);await host.key('Tab');await show(U);await wait('focus',v=>v.use.focused&&v.use.ink&&v.use.glyph&&!v.use.disabled)}
 const dialog=async(name,old)=>{await wait('dialog',v=>sameProject(v)&&v.modal?.valid&&v.modal.title.text==='Prompt draft'&&v.modal.projectName.text==='Project'&&v.modal.projectPath.text===A.path&&v.modal.sourceFile.text===name&&v.modal.source.text==='Loaded template source (arguments are not expanded): '+name&&v.modal.editor.value===old&&v.modal.save.disabled&&v.modal.replace?.text==='Use the template source in the editor')
  await show(M+' .project-prompt-draft-identity');await wait('glyph',v=>v.modal?.title.glyph&&v.modal.projectName.glyph&&v.modal.projectPath.glyph)
  await show(M+' .project-draft-template-source');await wait('glyph',v=>v.modal?.source.glyph&&v.modal.sourceFile.glyph)
  await show(M+' .project-prompt-draft-body label');await wait('label-visible',labelShown)
  await show(Edi);await wait('glyph',v=>v.modal?.editor.visible&&v.modal.editor.value===old)
  await clean()
 }
 const focusReplace=async()=>{await host.key('Tab');await wait('focus',v=>v.modal?.valid);await host.key('Tab');await show(R);await wait('focus',v=>v.modal?.replace?.focused&&v.modal.replace.ink&&v.modal.replace.glyph)}
 const held=async(sel,old,next,kind,mixed=false)=>{ck(await E('window.__draftProof.armKey("Enter",'+JSON.stringify(sel)+','+JSON.stringify(old)+')'),'key-order')
  let clicked=false
  await host.holdEnter(async()=>{
   const t=await ipc(),v=await state(),ok=deferredKey(t)&&v.modal?.editor.value===old&&v.modal[kind]?.focused&&cleanStorage(await storage(),saved)
   if(!ok)return false
   if(mixed&&!clicked){clicked=true;await click(sel);return false}
   if(!mixed){ck(t.clicks?.length===0,'mixed-key');return true}
   return mixedProgress(t)
  })
  await until('template-draft-keyup',async()=>{const t=await ipc();return (mixed?mixedProgress(t,true):deferredKey(t,true)&&t.clicks?.length===0)&&(await state()).modal?.editor.value===next},5000)
  ck(await E('window.__draftProof.stopKey()'),'key-order');await show(Edi);await wait('editor',v=>v.modal?.editor.value===next&&v.modal.editor.visible&&v.modal.editor.focused&&!v.modal.editor.invalid&&!v.modal[kind]);await clean()
 }
 const closeWarning=async()=>{await wait('discard',v=>v.modal?.alert?.text==='Close without saving changes?');await show(M+' .project-prompt-draft-body [role=alert]');await wait('close-warning',v=>v.modal?.alert?.text==='Close without saving changes?'&&v.modal.alert.glyph&&v.modal.alert.visible)}
 const discardDirty=async()=>{await host.key('Escape');await closeWarning();await show(Discard);await wait('discard',v=>v.modal?.discard?.glyph&&v.modal.discard.text==='Close without saving');await click(Discard);await show(U);await wait('close',v=>sameProject(v)&&!v.modal&&v.use.focused&&v.use.glyph);await clean()}
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>sameProject(v)&&v.card&&!v.modal)
 await until('template-draft-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='template-draft-metadata')return false;throw e}},20000)
 ck(await E('('+seedDrafts+')('+JSON.stringify([A.path,B.path])+','+JSON.stringify(oldA)+','+JSON.stringify(oldB)+')'),'storage')
 ck(await E('('+observeStorage+')('+JSON.stringify([A.path,B.path])+','+JSON.stringify(oldA)+','+JSON.stringify(oldB)+','+JSON.stringify(rawSource)+')'),'storage')
 ck(await E('('+observe+')()'),'ipc');await canary(1);await clean();record('transport-before')
 await arm('list_project_prompts',{workspacePath:A.path},{paths:f.paths,partial:false});await click(D+' .card-heading > button');await wait('catalog',v=>sameProject(v)&&equal(v.files.map(x=>x.text),f.paths)&&v.files.every(x=>x.glyph));await clean();record('catalog')
 await read(sourceFile);await show(Q);await wait('preview',v=>v.preview?.value===rawSource&&v.preview.readOnly&&v.preview.visible);await show(P+' h3');await wait('glyph',v=>v.heading.text===sourceFile&&v.heading.glyph);await focusUse();record('raw-preview')
 // Product R2 Enter release guard on explicit replacement (the textarea must
 // not receive the initial/repeating Enter). Real physical keys only.
 await host.key('Space');await dialog(sourceFile,oldA);await focusReplace();await held(R,oldA,rawSource,'replace');record('held-replace')
 const before=(await state()).modal.editor;ck(before.start===before.end&&Number.isInteger(before.start),'editor');const changed=rawSource.slice(0,before.start)+'\n'+rawSource.slice(before.end)
 await host.key('Enter');await wait('editor',v=>v.modal?.editor.value===changed&&v.modal.editor.focused);await clean()
 await host.key('Escape');await wait('discard',v=>v.modal?.keep?.text==='Keep editing'&&v.modal.alert?.text==='Close without saving changes?');await closeWarning()
 await host.key('Tab');await show(Keep);await wait('focus',v=>v.modal?.keep?.focused&&v.modal.keep.ink&&v.modal.keep.glyph)
 await held(Keep,changed,changed,'keep');await discardDirty();record('fresh-enter-keep-discard')
 // Fresh explicit open+replacement are distinct from the separate Save.
 await focusUse();await host.key('Space');await dialog(sourceFile,oldA);await click(R);await show(Edi);await wait('editor',v=>v.modal?.editor.value===rawSource&&v.modal.editor.focused&&v.modal.editor.visible&&!v.modal.save.disabled);await clean()
 await show(Save);await wait('glyph',v=>v.modal?.save.text==='Save draft'&&v.modal.save.glyph&&!v.modal.save.disabled);ck(await E('window.__draftStorage.arm()'),'storage');await click(Save);saved=true
 await wait('save',v=>v.modal?.editor.value===rawSource&&v.modal.save.disabled&&v.modal.status?.text==='Draft saved.');await show(M+' .project-prompt-draft-body [role=status]');await wait('glyph',v=>v.modal?.status?.glyph);await clean();await host.key('Escape');await show(U);await wait('close',v=>!v.modal&&v.use.focused);await clean()
 await click('.workspace-prompt-draft');await wait('dialog',v=>v.modal?.editor.value===rawSource&&v.modal.save.disabled&&!v.modal.replace);await show(M+' .project-prompt-draft-body label');await wait('label-visible',labelShown);await show(Edi);await wait('glyph',v=>v.modal?.editor.visible);await host.key('Escape');await wait('close',v=>!v.modal&&sameProject(v));await clean();record('explicit-save-reopen')
 for(const [name,reason] of [['blank.md','An empty template source cannot be used as a draft.'],['large.md','The source exceeds 16,384 UTF-16 code units. Copy it separately or shorten it.']]){
  await read(name);await show(P+' .project-prompt-note');await wait('disabled',v=>v.use.disabled&&v.reason?.text===reason&&v.reason.glyph&&v.preview?.value===templates[name]);await show(C);await wait('copy-visible',v=>copyShown(v)&&v.use.disabled);await clean()
 }
 record('blank-large-disabled')
 await read('boundary.md');await focusUse();await host.key('Space');await dialog('boundary.md',rawSource);await focusReplace();await held(R,rawSource,templates['boundary.md'],'replace',true);await wait('editor',v=>v.modal?.editor.value.length===16384&&!v.modal.editor.invalid&&!v.modal.save.disabled);await discardDirty();record('boundary-held-replace')
 await read(sourceFile);await focusUse();const count=calls;ck(await E('window.__draftProof.armKey(" ",'+JSON.stringify(U)+',"")'),'key-order');let refreshed=false
 await host.holdSpace(async()=>{
  const t=await ipc();ck(t.bad===0,'ipc')
  if(!refreshed&&t.events?.some(x=>x.kind==='repeat'&&x.oldConnected&&x.oldTarget&&x.oldFocused&&x.done===count)){refreshed=true;await read(sourceFile)}
  if(!refreshed)return false
  const v=await state();return staleKey(t,count,count+1)&&!v.modal&&v.preview?.value===rawSource&&cleanStorage(await storage(),true)
 })
 await until('template-draft-keyup',async()=>staleKey(await ipc(),count,count+1,true)&&!(await state()).modal,5000);ck(await E('window.__draftProof.stopKey()'),'key-order');await clean();record('stale-space-no-open')
 await focusUse();await host.key('Space');await dialog(sourceFile,rawSource);await host.key('Escape');await show(U);await wait('close',v=>!v.modal&&v.use.focused);await canary(2);await clean(2);record('transport-after')
 return {witnessBackendAcl:true,transportCanaries:2,reminderNoops:(await storage()).reminderNoops,actualTemplateCatalog:true,actualTemplateReads:calls-1,rawLiteralSource:true,explicitDraftStage:true,heldReplacementEnterRelease:true,freshEditorEnterOnce:true,heldKeepEditingRelease:true,discardPreserved:true,explicitSaveOnly:1,exactProjectDraftStorage:true,otherProjectUnchanged:true,blankDisabled:true,overlimitDisabled:true,boundary16384HeldRelease:true,mixedPointerEnterDeferred:true,staleHeldSpaceNoOpen:true,visibleLabelsAndTextarea:true,visibleCopyAndAssociatedEditorLabel:true,visibleCloseConfirmation:true,keyboardFocusVisible:true,noClipboard:true,noUnexpectedIpc:true,settingsTemplatesUnchanged:true}
}
