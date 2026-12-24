import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize,sep} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('schedules-'+c)}
export const mark='# isolated synthetic saved schedules contract\n'
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
export function projectPlan(root){
 const workspace=join(root,'workspace')
 const projects=Array.from({length:24},(_,i)=>{const n=i+1,name=n===13||n===24?'Shared':'Project-'+String(n).padStart(2,'0'),path=n===13?join(workspace,'same-a',name):n===24?join(workspace,'same-b',name):join(workspace,name);return {n,name,path,missing:n===23}})
 return {projects,hidden:join(workspace,'Hidden-project')}
}
async function file(path){
 const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture')
 return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')
}
async function directorySnapshot(root){
 const dest=[]
 async function walk(path,rel=''){
  const st=await lstat(path);ck(st.isDirectory()&&!st.isSymbolicLink()&&same(await realpath(path),path),'fixture')
  dest.push(['directory',rel]);const names=(await readdir(path)).sort();ck(names.length<=64&&dest.length<=192,'fixture')
  for(const name of names){const next=join(path,name),r=rel+'/'+name,s=await lstat(next);ck(!s.isSymbolicLink(),'fixture');if(s.isDirectory())await walk(next,r);else dest.push(['file',r,await file(next)])}
 }
 await walk(root);return dest
}
export function scheduleSnapshot(due,count=1){
 return {type:'custom',customType:'scheduled_prompts',data:{nextId:count+1,prompts:Array.from({length:count},(_,i)=>({id:i+1,dueAt:due+i*60000,createdAt:due-24*3600000,text:'PRIVATE_UNSENT_SYNTHETIC_'+(i+1)})).reverse()}}
}
export async function makeFixture(root,settings){
 const {projects,hidden}=projectPlan(root),workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),log=join(root,'receipt.log')
 for(const d of [join(workspace,'same-a'),join(workspace,'same-b'),hidden,...projects.filter(p=>!p.missing).map(p=>p.path)]){await mkdir(d,{mode:0o700});ck(same(await realpath(d),d),'fixture')}
 for(const d of [hidden,...projects.filter(p=>!p.missing).map(p=>p.path)]){await mkdir(join(d,'.omp'),{mode:0o700});await mkdir(join(d,'.omp','agents'),{mode:0o700})}
 const base=Date.UTC(2027,0,2,12),id=n=>'456789ab-ff02-7000-aabb-'+String(n).padStart(12,'0'),rows=[];let ordinal=0
 async function add(project,title,sessionId,due,count=1,{noMessages=false,tail=null,cwd=project.path}={}){
  const createdAt=new Date(Date.UTC(2026,11,1,0,ordinal++)).toISOString(),path=join(sessions,createdAt.replace(/[:.]/g,'-')+'_'+sessionId+'.jsonl')
  const lines=[{type:'session',version:3,id:sessionId,timestamp:createdAt,cwd,title,titleSource:'user'}]
  if(!noMessages)lines.push({type:'message',id:'a5980001',parentId:null,timestamp:createdAt,message:{role:'user',content:[{type:'text',text:'Synthetic saved schedule history marker'}],timestamp:Date.parse(createdAt)}})
  if(due!==null)lines.push(scheduleSnapshot(due,count));if(tail)lines.push(tail)
  await writeFile(path,lines.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx',mode:0o600});const t=new Date(createdAt);await utimes(path,t,t)
  const row={title,project:project.name,projectPath:project.path,filePath:path,sessionId,createdAt,cwd,due,count,noMessages};rows.push(row);return row
 }
 const eligible=[]
 for(const p of projects)eligible.push(await add(p,'Schedule '+p.n,id(p.n===24?1:p.n),base+(25-p.n)*60000,p.n===24?3:1,{noMessages:p.n===24}))
 await add({name:'Hidden-project',path:hidden},'Hidden queue',id(100),base-100000)
 // The actual Rust path_key canonicalizes this literal alias to the same
 // folder key, but the original cwd differs. No symlink/reparse fixture.
 const alias=projects[2].path+sep+'.';ck(alias!==projects[2].path&&same(await realpath(alias),projects[2].path),'fixture')
 await add(projects[2],'Wrong folder alias',id(101),base-200000,1,{cwd:alias})
 await add(projects[1],'Duplicate ID A',id(102),base-300000)
 await add(projects[1],'Duplicate ID B',id(102),base-400000)
 await add(projects[3],'Cancelled queue',id(103),base-500000,1,{tail:scheduleSnapshot(base,0)})
 await add(projects[4],'Invalid latest queue',id(104),base-600000,1,{tail:{type:'custom',customType:'scheduled_prompts',data:{nextId:2,prompts:[{id:1,dueAt:'invalid',createdAt:base,text:'PRIVATE_UNSENT_SYNTHETIC_invalid'}]}}})
 await add(projects[5],'Unknown queue',id(105),null)
 const settingsStamp=await file(settings),workspaceStamp=await directorySnapshot(workspace),historyStamp=await directorySnapshot(sessions),agentStamp=await directorySnapshot(agent)
 async function verify(loaded=true){
  ck(await file(settings)===settingsStamp,'settings');ck(equal(await directorySnapshot(workspace),workspaceStamp)&&equal(await directorySnapshot(sessions),historyStamp)&&equal(await directorySnapshot(agent),agentStamp),'history')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 return {projects,hidden,eligible:eligible.sort((a,b)=>a.due-b.due),rows,verify}
}
// Actual compiled AppManifest/capability denies all unsafe native commands
// even if Wry falls back. After startup, observe actual custom protocol only;
// no bootstrap/config reload/session reads/project change/terminal calls.
export function observe(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='schedule-observer'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__schedulesProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused'])
 let bad=0,background=0,canaryCalls=0,canaryDone=0,pending=false
 const deny=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const interceptor=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return deny()}
  if(u===versionUri&&cmd==='plugin:app|version'){
   let v;try{v=JSON.parse(a[1].body)}catch{return deny()}
   if(!pending||canaryCalls!==canaryDone||!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length)return deny()
   canaryCalls++
  }else if(!safe.has(cmd)||++background>512)return deny()
  try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny())}catch{return deny()}
 }
 window.fetch=interceptor;window.console.warn=guard
 if(window.fetch!==interceptor||window.console.warn!==guard)return false
 window.__schedulesProof=Object.freeze({
  canary(){
   if(pending||bad||canaryCalls!==canaryDone||canaryDone>=2||window.fetch!==interceptor||window.console.warn!==guard)return false
   pending=true;void (async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!=='0.11.10'||canaryCalls!==canaryDone+1)bad++;else canaryDone++}catch{bad++}finally{pending=false}})();return true
  },
  read(){return {installed:window.fetch===interceptor&&window.console.warn===guard,bad,pending,canaryCalls,canaryDone,background}}
 })
 return true
}
export function cleanTransport(v,n){return v?.installed===true&&v.bad===0&&v.pending===false&&v.canaryCalls===n&&v.canaryDone===n&&Number.isSafeInteger(v.background)&&v.background>=0&&v.background<=512}
export function surface(dueValues){
 const trigger=document.querySelector('button[aria-label="Scheduled prompts"]'),d=document.querySelector('.scheduled-sessions-panel'),select=d?.querySelector('select'),region=d?.querySelector('.scheduled-sessions-scroll'),rows=[...(region?.querySelectorAll('ol > li')??[])],active=document.activeElement
 const visible=(e,within=null)=>{
  if(!e||!e.getClientRects().length)return false;for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return false}
  const r=e.getBoundingClientRect(),b=within?.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2
  return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&(!b||y>=b.top&&y<=b.bottom&&x>=b.left&&x<=b.right)&&e.contains(document.elementFromPoint(x,y))
 }
 const label=select?.labels?.length===1?select.labels[0]:null,f=new Intl.DateTimeFormat('en',{dateStyle:'medium',timeStyle:'short'}),projects=[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')]
 // Actual text-node owners: layout/style evidence for every row, including
 // offscreen middle rows; stronger viewport/clipping/hit evidence for first
 // and last at their intended checkpoints. No synthetic CSS or DOM text.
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
 const all=select?.value==='all',rowGlyph=(row,viewport=false)=>{
  if(!row)return false
  const title=row.querySelector(':scope > strong'),summary=row.querySelector(':scope > span'),path=row.querySelector(':scope > small:last-child'),project=row.querySelector(':scope > small.scheduled-project-path')
  if(!title||!summary||!path||path===project||all!==!!project)return false
  if(all&&project.querySelectorAll(':scope > bdi').length!==2)return false
  return [title,summary,path,...(all?[project]:[])].every(e=>glyph(e,viewport,region))
 }
 const heading=d?.querySelector('h2'),labelText=label?.querySelector('span'),status=region?.querySelector('[role=status]'),header=region?.querySelector(':scope > strong'),help=region?.querySelector('.field-help'),currentPath=region?.querySelector(':scope > small')
 const chromeGlyphs=!!d&&glyph(heading,true)&&glyph(labelText,true)&&[status,header,help,...(!all?[currentPath]:[])].every(e=>glyph(e,false,region))
 const rowLayouts=rows.length>0&&rows.every(r=>rowGlyph(r,false))
 const firstGlyphs=visible(rows[0],region)&&rowGlyph(rows[0],true)&&glyph(status,true,region)&&glyph(header,true,region)
 const lastGlyphs=visible(rows.at(-1),region)&&rowGlyph(rows.at(-1),true)

 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),triggerPresent:!!trigger,triggerFocused:active===trigger,triggerVisible:visible(trigger),terminalPanes:document.querySelectorAll('.terminal-pane').length,
  activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:projects.map(e=>e.title.split('\n')[1]),missingPaths:projects.filter(e=>e.getAttribute('aria-label')?.includes('Folder not found')).map(e=>e.title.split('\n')[1]),
  dialog:!!d,modal:d?.getAttribute('aria-modal')==='true',heading:d?.querySelector('h2')?.innerText??null,focus:active===d?'panel':active===select?'scope':active===region?'region':active===d?.querySelector('header button')?'close':'other',scopeVisible:visible(select),nativeLabel:label?.querySelector('span')?.innerText??null,
  scope:select?.value??null,options:[...(select?.options??[])].map(o=>[o.value,o.textContent]),status:region?.querySelector('[role=status]')?.innerText??null,header:region?.querySelector(':scope > strong')?.innerText??null,currentPath:region?.querySelector(':scope > small')?.textContent??null,
  help:region?.querySelector('.field-help')?.textContent??null,privateBody:!!d?.textContent.includes('PRIVATE_UNSENT_SYNTHETIC_'),chromeGlyphs,rowLayouts,firstVisible:firstGlyphs,lastVisible:lastGlyphs,scrollTop:region?.scrollTop??0,
  rows:rows.map(r=>({title:r.querySelector(':scope > strong')?.innerText??null,project:r.querySelector(':scope > small.scheduled-project-path bdi:first-child')?.textContent??null,projectPath:r.querySelector(':scope > small.scheduled-project-path bdi:last-child')?.textContent??null,summary:r.querySelector(':scope > span')?.innerText??null,filePath:r.querySelector(':scope > small:last-child')?.textContent??null})),times:dueValues.map(v=>f.format(v))}
}
export function exactRows(state,fixtureRows,all){
 if(!Array.isArray(state?.rows)||!Array.isArray(state.times)||state.times.length!==fixtureRows.length||state.privateBody!==false||state.rowLayouts!==true||state.chromeGlyphs!==true||state.rows.length!==fixtureRows.length)return false
 return fixtureRows.every((e,i)=>equal(state.rows[i],{title:e.title,project:all?e.project:null,projectPath:all?e.projectPath:null,summary:e.count+' saved · next '+state.times[i],filePath:e.filePath}))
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('schedules-foreground')}
}
export async function exercise(host,exe,f,record){
 const trigger='button[aria-label="Scheduled prompts"]',all=f.eligible,current=all.filter(x=>x.projectPath===f.projects[0].path),E=s=>host.evaluate(s)
 const state=(rows=[])=>E('('+surface+')('+JSON.stringify(rows.map(r=>r.due))+')'),ipc=()=>E('window.__schedulesProof.read()')
 const paint=async()=>{await E('(()=>{window.__scheduleFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__scheduleFrames=2));return true})()');await until('schedules-paint',()=>E('window.__scheduleFrames===2'))}
 const wait=(tag,pred,rows=[])=>until('schedules-'+tag,async()=>{const v=await state(rows);return pred(v)&&v},20000)
 const sameProject=v=>v.shell&&v.terminalPanes===0&&v.activeProject.includes(f.projects[0].path)&&equal([...v.projectPaths].sort(),f.projects.map(p=>p.path).sort())&&equal(v.missingPaths,[f.projects.find(p=>p.missing).path])
 const valid=(v,wantAll,rows)=>sameProject(v)&&v.dialog&&v.modal&&v.heading==='Scheduled prompts'&&v.nativeLabel==='View scope'&&equal(v.options,[['project','Current project'],['all','All visible projects']])&&v.scope===(wantAll?'all':'project')&&v.status==='Sessions shown with saved queues: '+rows.length+'.'&&v.help?.includes('not live delivery status')&&v.help.includes('An absent entry does not establish an empty queue.')&&v.header===(wantAll?'All visible projects':f.projects[0].name)&&v.currentPath===(wantAll?null:f.projects[0].path)&&exactRows(v,rows,wantAll)
 const clean=async(n=1)=>{await paint();ck(cleanTransport(await ipc(),n),'ipc');await f.verify()}
 const canary=async n=>{ck(await E('window.__schedulesProof.canary()'),'transport');await until('schedules-transport',async()=>cleanTransport(await ipc(),n),10000)}
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>sameProject(v)&&v.triggerPresent&&v.triggerVisible&&!v.dialog)
 await until('schedules-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='schedules-metadata')return false;throw e}},20000)
 ck(await E('('+observe+')()'),'ipc');await canary(1);await f.verify();record('transport-before')
 // The toolbar button is already visibly hit-testable; actual native pointer click.
 await host.click(trigger);await wait('current',v=>valid(v,false,current)&&v.firstVisible&&v.focus==='panel',current);await clean();record('current')
 await host.key('Tab');await wait('focus',v=>v.focus==='close');await host.key('Tab');await wait('focus',v=>v.focus==='scope'&&v.scopeVisible)
 await host.key('ArrowDown');await wait('all',v=>valid(v,true,all)&&v.focus==='scope'&&v.scopeVisible&&v.firstVisible,all);await clean();record('all-visible')
 await host.key('Escape');await paint();ck(valid(await state(all),true,all)&&(await state(all)).focus==='scope','focus')
 // Native keyboard scroll makes the last saved row actually reachable.
 await host.key('Tab');await wait('focus',v=>v.focus==='region');await host.key('End');await wait('last',v=>valid(v,true,all)&&v.focus==='region'&&v.lastVisible&&v.scrollTop>0,all);await clean();record('last-reachable')
 await host.key('Tab');await wait('focus',v=>v.focus==='close');await host.key('Tab');await wait('focus',v=>v.focus==='scope'&&v.scopeVisible)
 await host.key('Home');await wait('current',v=>valid(v,false,current)&&v.focus==='scope'&&v.firstVisible,current);await clean();record('current-reset')
 await host.key('Tab');await wait('focus',v=>v.focus==='region');await host.key('Escape');await wait('close',v=>sameProject(v)&&!v.dialog&&v.triggerFocused&&v.triggerVisible);await clean();record('escape-restore')
 await host.key('Space');await wait('current',v=>valid(v,false,current)&&v.firstVisible&&v.focus==='panel',current);await clean();record('reopen-current')
 await host.key('Escape');await wait('close',v=>sameProject(v)&&!v.dialog&&v.triggerFocused);await canary(2);await clean(2);record('transport-after')
 return {witnessBackendAcl:true,transportCanaries:2,visibleProjects:24,currentRows:1,allRows:24,exactDueOrderCountPaths:true,earliestScheduleOnly:true,distinctSameNameProjects:true,independentSharedId:true,visibleMissingDirectory:true,hiddenAliasAmbiguousCancelledInvalidUnknownOmitted:true,promptBodiesAbsent:true,allRowTextLayoutPresent:true,firstLastGlyphsVisible:true,nativeLabelTextVisible:true,lastRowReachable:true,nativeLabelAndFocus:true,escapeFromSelectKeepsModal:true,currentResetAndReopen:true,escapeRestoresTrigger:true,unexpectedRouteIpc:0,additionalBootstrapOrSessionReads:0,projectSwitches:0,settingsHistoryUnchanged:true}
}
