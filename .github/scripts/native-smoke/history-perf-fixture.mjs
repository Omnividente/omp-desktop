import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize,sep} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './history-perf-host.mjs'
const ck=(b,c)=>{if(!b)throw Error('other-history-'+c)}
export const mark='# isolated synthetic other-project history contract\n'
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const hash=b=>createHash('sha256').update(b).digest('hex')
export const metadataAudit=(s,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(s):s===''
export const oldId='exact-old-session-id',newId='exact-new-session-id',oldText='Exact old history witness',newText='Exact new history witness',model='provider/recorded-model'
export function projectPlan(root){const r=join(root,'workspace'),names=['Fixture','Alpha','Bravo','Child'];const projects=names.map((name,i)=>({name,path:i===3?join(r,'Alpha','Child'):join(r,name)}));return {projects,hidden:join(r,'Hidden')}}
async function file(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')}
async function tree(root){const out=[];async function walk(path,rel=''){const s=await lstat(path);ck(s.isDirectory()&&!s.isSymbolicLink()&&same(await realpath(path),path),'fixture');out.push(['directory',rel]);const names=(await readdir(path)).sort();ck(names.length<=64&&out.length<=800,'fixture');for(const n of names){const p=join(path,n),r=rel+'/'+n,st=await lstat(p);ck(!st.isSymbolicLink(),'fixture');if(st.isDirectory())await walk(p,r);else out.push(['file',r,await file(p)])}}await walk(root);return out}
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
 // 512 deliberately lower-activity, real saved journal distractors.
 const distractor=[]
 for(let group=0;group<16;group++){
  const folder=join(sessions,'archive-'+group);await mkdir(folder,{mode:0o700})
  for(let n=0;n<32;n++){const i=group*32+n;distractor.push(await add(projects[1+i%2],'archive-'+i,'Synthetic catalogue record '+i,join(folder,'history-'+i+'.jsonl'),-1000-i*1000))}
 }
 const last=distractor.at(-1)
 const stamps={settings:await file(settings),workspace:await tree(workspace),agent:await tree(agent),sessions:await tree(sessions)}
 const sessionFiles=stamps.sessions.filter(x=>x[0]==='file')
 ck(sessionFiles.length===rows.length&&distractor.length===512,'fixture-count')
 const beforeDigest=hash(JSON.stringify(stamps))
 async function verify(){
  const actual={settings:await file(settings),workspace:await tree(workspace),agent:await tree(agent),sessions:await tree(sessions)}
  ck(equal(actual,stamps),'fixture-changed');return hash(JSON.stringify(actual))
 }
 async function verifySettings(){ck(await file(settings)===stamps.settings,'settings-changed')}
 return {projects,hidden,rows,target,neighbor,newer,shared:[sharedA,sharedB],distractor,last,verify,verifySettings,beforeDigest}
}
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
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready'),terminalPanes:document.querySelectorAll('.terminal-pane').length,activeProject:document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1]),details:!!d,open:d?.open===true,summary:summary?.innerText??null,summaryFocused:active===summary,projectCounts:[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>({path:e.title.split('\n')[1],label:e.getAttribute('aria-label')})),summaryVisible:glyph(summary,true),query:q?.value??null,queryLabel:q?.getAttribute('aria-label')??null,queryVisible:visible(q),queryFocused:active===q,clearFocused:active===d?.querySelector('button[aria-label="Clear"]'),invalid:q?.getAttribute('aria-invalid')??null,status:status?.innerText??null,statusVisible:status?.textContent.trim()?glyph(status,true):false,results:rows,firstVisible:rowGlyph(first,true)&&visible(first),firstFocused:active===first,focusVisible:first?.matches(':focus-visible')===true&&focusInk,panel:!!panel,witnessVisible}
}
export function exactRows(state,rows,searching){
 if(!Array.isArray(state?.results)||state.results.length!==rows.length)return false
 return rows.every((r,i)=>{const a=state.results[i];return a.layout===true&&a.title===r.title&&a.projectDate?.startsWith(r.project+' · ')&&a.projectPath===r.projectPath&&a.buttonTitle===(searching?r.filePath:r.projectPath)&&a.read==='Read'&&(searching?a.file===r.filePath&&a.id===r.id&&a.model===r.model&&a.fileLabel==='History file: '+r.filePath&&a.idLabel==='Session ID: '+r.id&&a.modelLabel===(r.model?'Saved model: '+r.model:null):a.file===null&&a.id===null&&a.model===null)})
}
const literal=s=>"'"+s.replaceAll("'","''")+"'"
export async function foreground(host,exe){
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
