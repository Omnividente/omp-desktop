import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize,sep} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('other-history-'+c)}
export const mark='# isolated synthetic other-project history contract\n'
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
export const oldId='exact-old-session-id',newId='exact-new-session-id',oldText='Exact old history witness',newText='Exact new history witness',model='provider/recorded-model'
export function projectPlan(root){const r=join(root,'workspace'),names=['Fixture','Alpha','Bravo','Child'];const projects=names.map((name,i)=>({name,path:i===3?join(r,'Alpha','Child'):join(r,name)}));return {projects,hidden:join(r,'Hidden')}}
async function file(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')}
async function tree(root){const out=[];async function walk(path,rel=''){const s=await lstat(path);ck(s.isDirectory()&&!s.isSymbolicLink()&&same(await realpath(path),path),'fixture');out.push(['directory',rel]);const names=(await readdir(path)).sort();ck(names.length<=64&&out.length<=192,'fixture');for(const n of names){const p=join(path,n),r=rel+'/'+n,st=await lstat(p);ck(!st.isSymbolicLink(),'fixture');if(st.isDirectory())await walk(p,r);else out.push(['file',r,await file(p)])}}await walk(root);return out}
function journal(r){const rows=[{type:'session',version:3,id:r.id,timestamp:r.createdAt,cwd:r.cwd,title:r.title,titleSource:'user'}];if(r.model)rows.push({type:'model_change',id:'a5980001',parentId:null,model:r.model,timestamp:r.createdAt});if(r.hasMessages)rows.push({type:'message',id:'a5980002',parentId:r.model?'a5980001':null,timestamp:r.createdAt,message:{role:'user',content:[{type:'text',text:r.text}],timestamp:Date.parse(r.createdAt)}});return rows.map(x=>JSON.stringify(x)).join('\n')+'\n'}
export async function makeFixture(root,settings){
 const {projects,hidden}=projectPlan(root),workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),log=join(root,'receipt.log')
 for(const d of [...projects.map(p=>p.path),hidden]){await mkdir(d,{mode:0o700});ck(same(await realpath(d),d),'fixture');await mkdir(join(d,'.omp'),{mode:0o700});await mkdir(join(d,'.omp','agents'),{mode:0o700})}
 // Actual long literal path within ordinary Windows path limits, no reparse
 // or symlink. Independent NFC/NFD filenames with identical visible spelling.
 const name='résumé.jsonl',pad=230-sessions.length-name.length-2;ck(pad>=16&&pad<=200,'fixture')
 const d=join(sessions,'Long-'+ 'a'.repeat(pad-5));await mkdir(d,{mode:0o700});ck(same(await realpath(d),d),'fixture')
 const path=join(d,name),neighborPath=join(d,'re\u0301sume\u0301.jsonl');ck(path.length>200&&path.length<=240&&neighborPath.length<=244&&path!==neighborPath,'fixture')
 const day=Date.UTC(2026,11,24,12),rows=[];let ordinal=0
 async function add(project,id,title,filename,stamp,options={}){
  const r={project:project.name,projectPath:project.path,cwd:options.cwd??project.path,id,title,filePath:filename,createdAt:new Date(Date.UTC(2026,11,1,0,ordinal++)).toISOString(),updatedAt:day+stamp,model:options.model??null,text:options.text??'Synthetic other-project history',hasMessages:options.hasMessages??true}
  await writeFile(r.filePath,journal(r),{flag:'wx',mode:0o600});const t=new Date(r.updatedAt);await utimes(r.filePath,t,t);rows.push(r);return r
 }
 const target=await add(projects[1],oldId,'Repeated review',path,1000,{model,text:oldText}),neighbor=await add(projects[1],'unicode-neighbor','Repeated review',neighborPath,2000,{model,text:'Unicode neighbor synthetic history'})
 ck(await realpath(target.filePath)!==await realpath(neighbor.filePath),'fixture')
 const newer=[];for(let i=0;i<22;i++)newer.push(await add(projects[1+i%2],'newer-'+i,'Repeated review '+oldId,join(sessions,'newer-'+i+'.jsonl'),100000-i*1000))
 const sharedA=await add(projects[1],'shared-id','Shared review',join(sessions,'shared-a.jsonl'),4000),sharedB=await add(projects[2],'shared-id','Shared review',join(sessions,'shared-b.jsonl'),3000)
 await add(projects[3],'child-id','Child other history',join(sessions,'child.jsonl'),500)
 await add(projects[0],'current-id','Current history',join(sessions,'current.jsonl'),200000)
 await add({name:'Hidden',path:hidden},'hidden-id','Hidden history',join(sessions,'hidden.jsonl'),201000)
 const alias=projects[1].path+sep+'.';ck(alias!==projects[1].path&&same(await realpath(alias),projects[1].path),'fixture');await add(projects[1],'alias-id','Alias history',join(sessions,'alias.jsonl'),202000,{cwd:alias})
 await add(projects[2],'service-only','Service-only history',join(sessions,'service.jsonl'),203000,{hasMessages:false})
 const replacement={...target,id:newId,createdAt:'2026-12-02T00:00:00.000Z',updatedAt:day+300000,text:newText}
 const settingsStamp=await file(settings),workspaceStamp=await tree(workspace),agentStamp=await tree(agent);let historyStamp=await tree(sessions),replaced=false
 async function verify(loaded=true){ck(await file(settings)===settingsStamp,'settings');ck(equal(await tree(workspace),workspaceStamp)&&equal(await tree(agent),agentStamp)&&equal(await tree(sessions),historyStamp),'history');const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')}
 async function replace(){ck(!replaced,'fixture');await verify(true);const original=await file(target.filePath);await writeFile(target.filePath,journal(replacement));await utimes(target.filePath,new Date(replacement.updatedAt),new Date(replacement.updatedAt));const changed=await file(target.filePath);ck(original!==changed,'history');const actual=await tree(sessions),rel='/'+d.split(sep).at(-1)+'/'+name,expected=historyStamp.map(x=>x[0]==='file'&&x[1]===rel?['file',rel,changed]:x);ck(equal(actual,expected),'history');historyStamp=expected;replaced=true;await verify(true)}
 return {projects,hidden,rows,target,neighbor,newer,shared:[sharedA,sharedB],replacement,verify,replace}
}
// Actual compiled AppManifest/capability denies all unsafe native commands
// even on Wry fallback. The exact original native transcript/refresh bodies
// are checked as consumed, with one intentional held refresh body only.
export function observe(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='other-history-proof'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__otherProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])),same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,background=0,canaryCalls=0,canaryDone=0,canaryPending=false,active=null,pending=0,reads=0,done=0,refreshes=0,refreshDone=0,holding=false,release,keys=[],keyMode=null,keyTarget=null,keyFault=null
 const matches=(a,b)=>a?.id===b.id&&a?.cwd===b.cwd&&a?.createdAt===b.createdAt&&a?.filePath===b.filePath&&a?.model===b.model&&a?.title===b.title
 const deny=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(!keyMode||e.key!==(keyMode==='space'?' ':'Enter'))return
  if(!e.isTrusted||!document.hasFocus()||keys.length>=512){bad++;keyFault??=!e.isTrusted?'trust':!document.hasFocus()?'focus':'order';return}
  keys.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',targetOld:e.target===keyTarget,oldConnected:keyTarget?.isConnected===true,oldFocused:document.activeElement===keyTarget,reads,done,refreshDone,holding,panel:!!document.querySelector('.transcript-panel')})
 },true)
 const interceptor=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return deny()}
  if(u===versionUri&&cmd==='plugin:app|version'){
   let v;try{v=JSON.parse(a[1].body)}catch{return deny()}
   if(!canaryPending||canaryCalls!==canaryDone||!same(v,{}))return deny();canaryCalls++
  }else if(safe.has(cmd)){if(++background>512)return deny()}
  else{
   if(!active||pending||active.cmd!==cmd)return deny();const op=active;let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
   if(!same(args,op.args))return deny();pending++;cmd==='bootstrap'?refreshes++:reads++
   let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return deny()}
   return p.then(r=>{
    if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny()}
    const orig=r.json.bind(r);let used=false
    r.json=async()=>{
     if(used){bad++;return null}used=true
     try{
      const data=await orig();let good
      if(cmd==='bootstrap'){
       const found=data?.sessions?.filter(s=>s.filePath===op.row.filePath);good=found?.length===1&&matches(found[0],op.row)&&data.workspaces?.some(w=>w.path===op.row.cwd)
       if(good){holding=true;await new Promise(r=>release=r);holding=false}
      }else good=matches(data?.session,op.row)&&data.truncated===false&&data.malformedRecords===0&&data.incompleteLastRecord===false&&Array.isArray(data.entries)&&data.entries.filter(e=>e.category==='dialogue').length===1&&data.entries.some(e=>e.category==='dialogue'&&e.role==='user'&&e.dialogueText===op.row.text)
      if(!good)bad++;return data
     }catch{bad++;return null}
     finally{pending--;cmd==='bootstrap'?refreshDone++:done++;active=null}
    };return r
   },()=>{pending--;return deny()})
  }
  try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny())}catch{return deny()}
 }
 window.fetch=interceptor;window.console.warn=guard;if(window.fetch!==interceptor||window.console.warn!==guard)return false
 window.__otherProof=Object.freeze({
  canary(){if(canaryPending||bad||pending||active||canaryCalls!==canaryDone||canaryDone>=2||window.fetch!==interceptor||window.console.warn!==guard)return false;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canaryCalls!==canaryDone+1)bad++;else canaryDone++}catch{bad++}finally{canaryPending=false}})();return true},
  armRead(row){if(bad||active||pending||reads!==done||reads>=2||canaryDone!==1)return false;active={cmd:'read_session_transcript',row,args:{path:row.filePath,expectedIdentity:{id:row.id,cwd:row.cwd,createdAt:row.createdAt}}};return true},
  armRefresh(row){if(bad||active||pending||reads!==1||done!==1||refreshes!==0||canaryDone!==1)return false;active={cmd:'bootstrap',row,args:{}};return true},
  release(){if(bad||!holding||!release)return false;const r=release;release=undefined;r();return true},
  armKey(mode){if(bad||keyMode||!['enter','space'].includes(mode))return false;const b=document.querySelector('.other-project-history-list .recent-resume');if(!b||document.activeElement!==b)return false;keyMode=mode;keyTarget=b;keys=[];keyFault=null;return true},
  stopKey(){if(bad||!keyMode)return false;keyMode=null;keyTarget=null;return true},
  read(){return {installed:window.fetch===interceptor&&window.console.warn===guard,bad,pending,active:active?.cmd??null,reads,done,refreshes,refreshDone,holding,canaryCalls,canaryDone,canaryPending,background,keyMode,keyFault,oldConnected:keyTarget?.isConnected===true,oldFocused:document.activeElement===keyTarget,keys:[...keys]}}
 })
 return true
}
export function cleanTransport(v,reads,refreshes,canaries=1){return v?.installed===true&&v.bad===0&&v.pending===0&&v.active===null&&v.holding===false&&v.reads===reads&&v.done===reads&&v.refreshes===refreshes&&v.refreshDone===refreshes&&v.canaryCalls===canaries&&v.canaryDone===canaries&&v.canaryPending===false&&Number.isSafeInteger(v.background)&&v.background>=0&&v.background<=512}
export function keyProgress(v,mode,released=false){
 if(v?.installed!==true||v.bad!==0||v.keyMode!==mode||v.keyFault)throw Error('other-history-key-trust')
 const k=v.keys;if(!Array.isArray(k)||k.length>512)throw Error('other-history-key-order');if(!k.length)return false
 if(k[0].kind!=='down'||!k[0].targetOld||!k[0].oldFocused||!k[0].oldConnected||k[0].panel)throw Error('other-history-key-order')
 if(mode==='enter'?(k[0].reads!==0||k.some(x=>x.reads>1)):(k.some(x=>x.reads!==1||x.panel)||!k[0].holding||k[0].refreshDone!==0))throw Error('other-history-key-read')
 const up=k.findIndex(x=>x.kind==='up');if(up!==-1&&(!released||up!==k.length-1))throw Error('other-history-key-order')
 const mid=k.slice(1,up===-1?undefined:up);if(mid.some(x=>x.kind!=='repeat'))throw Error('other-history-key-order')
 if(released&&up===-1)return false
 const committed=mode==='enter'?mid.some(x=>x.done===1&&x.panel):mid.some(x=>x.holding)&&mid.some(x=>x.refreshDone===1&&!x.oldConnected&&!x.oldFocused)
 if(released&&!committed)throw Error('other-history-key-repeat');return committed
}

export function armOversizePaste(expected){
 // Observer only: no synthetic event, DOM value or clipboard mutation.
 if(window.__otherPaste||expected!=='x'.repeat(4096)+'!')return false
 const q=document.querySelector('.other-project-history input')
 if(!q||!q.isConnected||q.disabled||q.readOnly||document.activeElement!==q||!document.hasFocus()||q.value!=='')return false
 let paste=0,input=0,bad=0
 const isTarget=e=>e.isTrusted&&e.target===q&&q.isConnected&&document.activeElement===q&&document.hasFocus()
 const onPaste=e=>{paste++;if(!isTarget(e)||paste!==1||input!==0||e.clipboardData?.getData('text/plain')!==expected)bad++}
 const onInput=e=>{input++;if(!isTarget(e)||paste!==1||input!==1||e.inputType!=='insertFromPaste'||q.value!==expected)bad++}
 document.addEventListener('paste',onPaste,true);document.addEventListener('input',onInput,true)
 window.__otherPaste=Object.freeze({
  read:()=>({paste,input,bad,exact:q.isConnected&&q.value===expected,focused:document.hasFocus()&&document.activeElement===q}),
  finish(){const r=this.read();document.removeEventListener('paste',onPaste,true);document.removeEventListener('input',onInput,true);delete window.__otherPaste;return r}
 })
 return true
}
export function pasteDelivered(v){return v?.paste===1&&v.input===1&&v.bad===0&&v.exact===true&&v.focused===true}

export function surface(witness){
 const d=document.querySelector('.other-project-history'),summary=d?.querySelector('summary'),q=d?.querySelector('input'),status=d?.querySelector('[role=status]'),results=[...(d?.querySelectorAll('.other-project-history-list > li > button.recent-resume')??[])],active=document.activeElement,panel=document.querySelector('.transcript-panel')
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
 const rowGlyph=(b,viewport=false)=>{const copy=b?.querySelector('.recent-copy'),read=b?.querySelector('.other-project-history-read'),owners=[...(copy?.children??[])];return !!copy&&owners.length>=3&&!!read&&[...owners,read].every(e=>glyph(e,viewport))}
 const rows=results.map(b=>{const copy=b.querySelector('.recent-copy'),sm=[...(copy?.querySelectorAll(':scope > small')??[])],bd=sm.slice(2).map(x=>x.querySelector('bdi')?.textContent??null);return {title:copy?.querySelector('strong')?.innerText??null,projectDate:sm[0]?.innerText??null,projectPath:sm[1]?.textContent??null,file:bd[0]??null,id:bd[1]??null,model:bd[2]??null,fileLabel:sm[2]?.textContent??null,idLabel:sm[3]?.textContent??null,modelLabel:sm[4]?.textContent??null,buttonTitle:b.title,read:b.querySelector('.other-project-history-read')?.innerText??null,layout:rowGlyph(b,false)}})
 const first=results[0],style=first?getComputedStyle(first):null,focusInk=!!style&&style.outlineStyle!=='none'&&parseFloat(style.outlineWidth)>0&&nontransparent(style.outlineColor)
 let witnessVisible=false;if(panel&&witness){const nodes=[];for(const entry of panel.querySelectorAll('.transcript-entry')){const walk=document.createTreeWalker(entry,NodeFilter.SHOW_TEXT);for(let n=walk.nextNode();n;n=walk.nextNode())if(n.nodeValue.trim()===witness)nodes.push(n.parentElement)}witnessVisible=nodes.length===1&&glyph(nodes[0],true)}
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),terminalPanes:document.querySelectorAll('.terminal-pane').length,activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1]),details:!!d,open:d?.open===true,summary:summary?.innerText??null,summaryVisible:glyph(summary,true),query:q?.value??null,queryLabel:q?.getAttribute('aria-label')??null,queryVisible:visible(q),queryFocused:active===q,clearFocused:active===d?.querySelector('button[aria-label="Clear"]'),invalid:q?.getAttribute('aria-invalid')??null,status:status?.innerText??null,statusVisible:status?.textContent.trim()?glyph(status,true):false,results:rows,firstVisible:rowGlyph(first,true)&&visible(first),firstFocused:active===first,focusVisible:first?.matches(':focus-visible')===true&&focusInk,panel:!!panel,witnessVisible}
}
export function exactRows(state,rows,searching){
 if(!Array.isArray(state?.results)||state.results.length!==rows.length)return false
 return rows.every((r,i)=>{const a=state.results[i];return a.layout===true&&a.title===r.title&&a.projectDate?.startsWith(r.project+' · ')&&a.projectPath===r.projectPath&&a.buttonTitle===(searching?r.filePath:r.projectPath)&&a.read==='Read'&&(searching?a.file===r.filePath&&a.id===r.id&&a.model===r.model&&a.fileLabel==='History file: '+r.filePath&&a.idLabel==='Session ID: '+r.id&&a.modelLabel===(r.model?'Saved model: '+r.model:null):a.file===null&&a.id===null&&a.model===null)})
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('other-history-foreground')}
}
export async function exercise(host,exe,f,record){
 const D='.other-project-history',Q=D+' input',R=D+' .recent-resume',S=D+' [role=status]',C=D+' button[aria-label="Clear"]',refresh='button[title="Refresh list"]'
 const E=s=>host.evaluate(s),state=(w='')=>E('('+surface+')('+JSON.stringify(w)+')'),ipc=()=>E('window.__otherProof.read()')
 const paint=async()=>{await E('(()=>{window.__otherFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__otherFrames=2));return true})()');await until('other-history-paint',()=>E('window.__otherFrames===2'))}
 const wait=(tag,pred,w='')=>until('other-history-'+tag,async()=>{const v=await state(w);return pred(v)&&v},20000)
 const sameProject=v=>v.shell&&v.terminalPanes===0&&v.activeProject.includes(f.projects[0].path)&&equal([...v.projectPaths].sort(),f.projects.map(p=>p.path).sort())
 const clean=async(r=0,b=0,c=1)=>{await paint();ck(cleanTransport(await ipc(),r,b,c),'ipc');await f.verify()}
 const canary=async(n,r=0,b=0)=>{ck(await E('window.__otherProof.canary()'),'transport');await until('other-history-transport',async()=>cleanTransport(await ipc(),r,b,n),10000)}
 const show=async sel=>{ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(sel)+');if(a.length!==1)return false;const e=a[0];e.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()'),'focus');await paint()}
 const click=async sel=>{await show(sel);ck(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(sel)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'focus');await host.click(sel)}
 const type=async text=>{const v=await state();if(v.query)await click(C);else await click(Q);await wait('focus',x=>x.query===''&&x.queryFocused)
  if(text==='x'.repeat(4096)+'!'){
   const ready=async()=>{const v=await state();return sameProject(v)&&v.query===''&&v.queryFocused&&v.queryVisible&&v.open&&!v.panel}
   ck(await ready()&&await E('('+armOversizePaste+')('+JSON.stringify(text)+')'),'paste-focus')
   await host.pasteOversize(text,ready,async()=>pasteDelivered(await E('window.__otherPaste.read()')))
   await paint();ck(pasteDelivered(await E('window.__otherPaste.read()')),'paste-delivery')
  }else await host.text(text)
  await wait('query',x=>x.query===text)
 }
 const result=async(query,rows,status=null)=>{await type(query);await wait('query',v=>sameProject(v)&&v.query===query&&v.open&&v.queryLabel==='Title, ID, model or path'&&exactRows(v,rows,true)&&(status===null||v.status===status));if(status){await show(S);await wait('query',v=>v.statusVisible)}await clean()}
 const focusResult=async()=>{await click(Q);await host.key('Tab');await wait('focus',v=>v.clearFocused);await host.key('Tab');await wait('focus',v=>v.firstFocused);await show(R);await wait('focus',v=>v.firstFocused&&v.firstVisible&&v.focusVisible)}
 const armRead=async row=>ck(await E('window.__otherProof.armRead('+JSON.stringify(row)+')'),'ipc')
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>sameProject(v)&&v.details&&!v.panel)
 await until('other-history-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='other-history-metadata')return false;throw e}},20000)
 ck(await E('('+observe+')()'),'ipc');await canary(1);await f.verify();record('transport-before')
 await show(D+' summary');await wait('focus',v=>v.summaryVisible);await click(D+' summary');await wait('default',v=>sameProject(v)&&v.open&&v.summary==='Recent history in other projects'&&v.queryLabel==='Title, ID, model or path'&&exactRows(v,f.newer.slice(0,8),false));await clean();record('default-eight')
 const target=f.target,neighbor=f.neighbor,quoted='"'+(windows?target.filePath.replaceAll('\\','/').replace(/^[a-z]:/i,d=>d[0]===d[0].toUpperCase()?d.toLowerCase():d.toUpperCase()):target.filePath)+'"'
 ck(quoted.length>200,'fixture');await result(quoted,[target]);await show(R);await wait('exact-file',v=>v.firstVisible&&exactRows(v,[target],true));record('exact-file')
 await result(target.filePath.replace('résumé','RÉSUMÉ'),[],'No matches in the discovered history of other projects.')
 const folder=f.projects[1].path+'/',alpha=f.newer.filter(r=>r.projectPath===f.projects[1].path).slice(0,8),more='Showing the first eight matches. Refine the query or paste an exact history file path.'
 await result(folder,alpha,more);await result(model,[neighbor,target]);await result(oldId,[target,...f.newer.slice(0,7)],more);record('metadata-routing')
 await result('shared-id',f.shared);await host.key('Enter');await clean();ck(!(await state()).panel,'ambiguous');record('ambiguous-id')
 const oversized='x'.repeat(4096)+'!';await result(oversized,[],'Query too long. Enter up to 4096 characters without truncation.');ck((await state()).invalid==='true','query');ck(pasteDelivered(await E('window.__otherPaste.finish()')),'paste-delivery');record('oversize')
 await result(target.filePath,[target]);await focusResult();await armRead(target);ck(await E('window.__otherProof.armKey("enter")'),'key-order')
 await host.holdEnter(async()=>keyProgress(await ipc(),'enter')&&(await state(oldText)).witnessVisible)
 await until('other-history-keyup',async()=>keyProgress(await ipc(),'enter',true)&&(await state(oldText)).witnessVisible,5000)
 ck(await E('window.__otherProof.stopKey()'),'key-order');await clean(1);record('held-enter-read')
 await host.key('Escape');await wait('close',v=>sameProject(v)&&!v.panel&&v.firstFocused&&v.firstVisible);await clean(1);record('read-close-focus')
 // Intentional isolated file replacement and one actual explicit read-only
 // refresh. Hold the original Rust response before React consumes it; old
 // result remains focused for real native Space keydown/repeat.
 await f.replace();await clean(1);ck(await E('window.__otherProof.armRefresh('+JSON.stringify(f.replacement)+')'),'ipc')
 await click(refresh);await until('other-history-refresh-held',async()=>{const t=await ipc();return t.installed&&t.bad===0&&t.holding&&t.refreshes===1&&t.refreshDone===0&&t.reads===1},20000);record('refresh-body-held')
 await wait('refresh-held',v=>exactRows(v,[target],true));await focusResult();ck(await E('window.__otherProof.armKey("space")'),'key-order')
 let releasedBody=false
 await host.holdSpace(async()=>{
  const t=await ipc();ck(t.bad===0&&t.reads===1&&!t.keyFault,'key-read')
  if(!releasedBody&&t.keys.some(k=>k.kind==='repeat'&&k.holding)){ck(t.keys[0].kind==='down'&&t.keys[0].targetOld&&t.keys[0].oldFocused,'key-order');ck(await E('window.__otherProof.release()'),'refresh-held');releasedBody=true}
  if(!releasedBody)return false
  const v=await state();return keyProgress(t,'space')&&t.refreshDone===1&&!t.oldConnected&&!t.oldFocused&&!v.panel&&sameProject(v)&&exactRows(v,[f.replacement],true)
 })
 await until('other-history-keyup',async()=>{const t=await ipc(),v=await state();return keyProgress(t,'space',true)&&t.refreshDone===1&&!t.oldConnected&&!t.oldFocused&&!v.panel&&sameProject(v)&&exactRows(v,[f.replacement],true)},5000)
 ck(await E('window.__otherProof.stopKey()'),'key-order');await clean(1,1);record('stale-space-no-read')
 await focusResult();await armRead(f.replacement);await host.key('Space');await wait('fresh-read',v=>sameProject(v)&&v.panel&&v.witnessVisible,newText);await clean(2,1);record('fresh-replacement-read')
 await host.key('Escape');await wait('close',v=>sameProject(v)&&!v.panel&&v.firstFocused&&v.firstVisible);await canary(2,2,1);await clean(2,1,2);record('transport-after')
 return {witnessBackendAcl:true,transportCanaries:2,defaultBoundedEight:true,olderExactFilePath:true,unicodeDistinct:true,folderExact:true,recordedModelMatches:true,exactIdRanked:true,ambiguousIdsExplicitOnly:true,oversize4097Rejected:true,trustedNativePaste:true,allResultTextLayoutPresent:true,selectedResultGlyphsVisible:true,keyboardFocusVisible:true,heldEnterReads:1,explicitRefreshes:1,staleHeldSpaceReads:0,replacementExactFreshReads:1,oldNodeDisconnected:true,visibleOriginalAndReplacementTranscript:true,escapeRestoresFocus:true,unexpectedRouteIpc:0,projectSwitches:0,fixtureMutationOnly:true,settingsOtherHistoryUnchanged:true}
}
