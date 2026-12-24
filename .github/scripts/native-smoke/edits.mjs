import {lstat,mkdir,readFile,readdir,realpath,utimes,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('edits-'+c)}
export const mark='# isolated synthetic steering contract\n'
const hash=b=>createHash('sha256').update(b).digest('hex')
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
async function file(path){
 const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture-file')
 return {signature:[s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':'),size:Number(s.size),inode:String(s.ino)}
}
const stamp='2026-03-08T05:00:00.000Z'
export async function makeFixture(root,settings){
 const workspace=join(root,'workspace'),sessions=join(root,'sessions'),history=[]
 const paths=[join(workspace,'src','unit.ts'),join(workspace,'docs','unit.ts')],rel=['src/unit.ts','docs/unit.ts']
 for(const [i,title] of ['Alpha','Beta'].entries()){
  const id='345678ab-ff02-7000-aabb-'+String(i+1).padStart(12,'0'),stem=stamp.replace(/[:.]/g,'-')+'_'+id
  const path=join(sessions,stem+'.jsonl'),side=join(sessions,stem)
  await mkdir(side,{mode:0o700});ck(same(await realpath(side),side),'fixture-directory')
  const rows=[{type:'session',version:3,id,timestamp:stamp,cwd:workspace,title,titleSource:'user'},
    {type:'message',id:'a5980001',parentId:null,timestamp:stamp,message:{role:'user',content:[{type:'text',text:'Synthetic project edit witness'}],timestamp:Date.parse(stamp)}}]
  await writeFile(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n',{flag:'wx'})
  const t=new Date(Date.parse(stamp)+1000*(2-i));await utimes(path,t,t)
  const journal=join(side,'changes.jsonl'),entries=paths.map((path,n)=>({type:'change',at:300-i*20-n,path,edit:[[0,0,[title+'-'+rel[n]+'-<literal>']]]}))
  const bytes=Buffer.from(entries.map(x=>JSON.stringify(x)).join('\n')+'\n')
  await writeFile(journal,bytes,{flag:'wx'})
  history.push({title,request:{path,id,cwd:workspace,createdAt:stamp},journal,bytes,entries,sessionStamp:await file(path),journalStamp:await file(journal),stem})
 }
 const fresh=Buffer.from(history[1].bytes.toString('utf8').replaceAll('Beta-','Next-'));ck(fresh.length===history[1].bytes.length&&hash(fresh)!==hash(history[1].bytes),'synthetic-revision')
 const revision=history.map(h=>hash(h.bytes)),freshRev=hash(fresh)
 const summary=(i,newRev=false)=>{
  const h=history[i];return {cmd:'read_recorded_file_changes',args:{request:h.request},body:{files:h.entries.map(e=>({path:e.path,changes:1,lastChangeAt:e.at})),omittedPaths:0,skippedRecords:0,revision:newRev?freshRev:revision[i]}}
 }
 const edit=(i,n,mode='old')=>{
  const h=history[i],e=h.entries[n],body=mode==='stale'?null:{writes:[{at:e.at,preview:{kind:'inline',hunks:[{originalLine:1,removedLines:0,insertedLines:1,insertedText:mode==='fresh'?'Next-'+rel[n]+'-<literal>':e.edit[0][2][0],shortened:false}],omittedHunks:0}}],omittedWrites:0}
  return {cmd:'read_recorded_file_edits',args:{request:h.request,literalPath:e.path,expectedRevision:mode==='fresh'?freshRev:revision[i]},body}
 }
 const plans={search:[summary(0),summary(1)],hold:[edit(1,0)],reopen:[edit(1,0)],other:[edit(0,1)],stale:[edit(1,0,'stale')],searchAgain:[summary(0),summary(1,true)],fresh:[edit(1,0,'fresh')]}
 const st=await file(settings),config=await file(join(root,'agent','config.yml'))
 let changed=false
 async function verify(){
  ck(equal((await readdir(sessions)).sort(),history.flatMap(h=>[h.stem,h.stem+'.jsonl']).sort()),'history-shape')
  for(const [i,h] of history.entries()){
   ck(equal(await file(h.request.path),h.sessionStamp)&&equal(await readdir(join(sessions,h.stem)),['changes.jsonl']),'history')
   const actual=await file(h.journal)
   ck(actual.inode===h.journalStamp.inode&&actual.size===h.journalStamp.size&&hash(await readFile(h.journal))===(i===1&&changed?freshRev:revision[i]),'journal')
   if(i===0)ck(equal(actual,h.journalStamp),'read-only-journal')
  }
  ck(equal(await file(settings),st)&&equal(await file(join(root,'agent','config.yml')),config),'settings')
  ck(equal(await readdir(workspace),['.omp'])&&equal(await readdir(join(workspace,'.omp')),['agents'])&&!(await readdir(join(workspace,'.omp','agents'))).length,'no-project-files')
  const log=await readFile(join(root,'receipt.log'),'utf8');ck(!log.includes('unexpected'),'no-cli-pty')
 }
 async function mutate(next){
  ck(changed!==next,'journal-phase');await verify()
  await writeFile(history[1].journal,next?fresh:history[1].bytes,{flag:'r+'});changed=next;await verify()
 }
 return {workspace,history,paths,plans,verify,mutate,restore:async()=>{if(changed)await mutate(false)}}
}

// Restrict real Tauri custom-protocol IPC on the synthetic Home. Only exact
// explicitly armed journal requests are forwarded. The Rust reply is unchanged.
export function observe(plans){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='edits-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__editsProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),usedStages=new Set(),completed=[],keys=[]
 let bad=0,active=null,summary=0,edits=0,pending=0
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 const fail=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
   if(e.key==='Enter'&&e.target.matches('.project-file-journal .recorded-edits-button')){
    if(!e.isTrusted||!document.hasFocus()||keys.length>=128)bad++;else keys.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',target:e.target.getAttribute('aria-label'),
       loaded:e.target.getAttribute('aria-expanded')==='true'&&!!e.target.closest('li')?.querySelector('.recorded-edits-preview pre')})
   }
 },true)
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(safe.has(cmd)){
   try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>fail())}catch{return fail()}
  }
  if(!['read_recorded_file_changes','read_recorded_file_edits'].includes(cmd)||!active)return fail()
  let req;try{if(typeof a[1].body!=='string')return fail();req=JSON.parse(a[1].body)}catch{return fail()}
  const op=active.todo.find(o=>o.cmd===cmd&&same(o.args,req))
  if(!op)return fail()
  active.todo.splice(active.todo.indexOf(op),1);pending++;cmd==='read_recorded_file_changes'?summary++:edits++
  let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return fail()}
  return p.then(r=>{
    if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(',')[0]!=='application/json'){pending--;return fail()}
    const orig=r.json.bind(r);let consumed=false
    r.json=async()=>{
     if(consumed){bad++;return null}consumed=true
     try{const data=await orig();if(!same(data,op.body))bad++;return data}
     catch{bad++;return null}
     finally{pending--;completed.push(cmd)}
    }
    return r
  },()=>{pending--;return fail()})
 }
 window.console.warn=guard;window.fetch=intercepted
 window.__editsProof=Object.freeze({
  arm(stage){
   if(active||pending||bad||usedStages.has(stage)||!Object.hasOwn(plans,stage))return false
   usedStages.add(stage);active={stage,todo:[...plans[stage]]};return true
  },
  finish(stage){if(!active||active.stage!==stage||active.todo.length||pending||bad)return false;active=null;return true},
  read(){return {installed:window.fetch===intercepted&&window.console.warn===guard,bad,pending,remaining:active?.todo.length??0,active:active?.stage??null,
     summary,edits,completed:completed.length,keys:[...keys],stages:[...usedStages]}}
 })
 return true
}
export function ready(t,s,e,stage=null){
 return t?.installed===true&&t.bad===0&&t.pending===0&&t.remaining===0&&t.active===stage&&t.summary===s&&t.edits===e&&t.completed===s+e
}
export function surface(){
 const p=document.querySelector('.project-file-journal'),toggle=p?.querySelector('h2 button'),input=p?.querySelector('form input')
 const ink=e=>{if(!e||!e.getClientRects().length)return false;for(let v=e;v;v=v.parentElement){const s=getComputedStyle(v);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)===0)return false}const c=getComputedStyle(e);return c.color!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\)/.test(c.color)}
 const visible=e=>{if(!ink(e))return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
 const rows=[...(p?.querySelectorAll('ul.recorded-files-list > li')??[])].map(li=>{
   const title=li.querySelector(':scope > strong'),path=li.querySelector(':scope > code'),b=li.querySelector(':scope > button'),panel=li.querySelector(':scope > .recorded-edits-preview')
   if(!ink(title)||!ink(path)||!b||!ink(b)||b.disabled||b.tabIndex<0||b.innerText.trim()!=='View edits'||b.getAttribute('aria-label')!=='View edits: '+title.textContent+' · '+path.textContent||!['true','false'].includes(b.getAttribute('aria-expanded')))return null
   const pre=panel?.querySelector('pre');if(pre&&!ink(pre))return null
   return {title:title.textContent,path:path.textContent,expanded:b.getAttribute('aria-expanded')==='true',pane:!!panel,pre:pre?.textContent??null,
     parsedLiteral:!!pre?.querySelector('literal'),status:panel?.querySelector('[role=status]')?.textContent??null,
     focused:document.activeElement===b,visibleAction:visible(b)}
 })
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready')&&!document.querySelector('.xterm,.terminal-tab,.app-session-warnings'),
  open:toggle?.getAttribute('aria-expanded')==='true',toggleLabel:toggle?.innerText??null,input:input?.value??null,rows,
  panes:p?.querySelectorAll('.recorded-edits-preview').length??0,summary:p?.querySelector(':scope > div > [role=status]')?.textContent??null}
}
export function resultRows(v){
 return !!v?.shell&&v.open&&v.input==='unit.ts'&&v.summary==='Sessions checked: 2. Journals unavailable: 0; partial: 0.'&&v.rows.length===4&&!v.rows.includes(null)&&
   equal(v.rows.map(r=>r.title+':'+r.path).sort(),['Alpha:docs/unit.ts','Alpha:src/unit.ts','Beta:docs/unit.ts','Beta:src/unit.ts'])
}
export function chosen(v,title,path,text,focused=false,status=null){
 if(!resultRows(v)||v.panes!==1)return false
 const r=v.rows.find(x=>x.title===title&&x.path===path)
 return !!r&&r.expanded&&r.pane&&r.pre===text&&r.status===status&&!r.parsedLiteral&&(!focused||r.focused&&r.visibleAction)&&
  v.rows.filter(x=>x.expanded).length===1&&v.rows.filter(x=>x.pane).length===1
}
const q=s=>'document.querySelector('+JSON.stringify(s)+')'
export async function exercise(host,exe,f,record){
 const P='.project-file-journal',toggle=P+' h2 button',input=P+' form input'
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),trace=()=>E('window.__editsProof.read()')
 const paint=async()=>{await E('(()=>{window.__editFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__editFrames=2));return true})()');await until('edits-paint',()=>E('window.__editFrames===2'))}
 const wait=(tag,pred)=>until('edits-'+tag,async()=>{const v=await state();return pred(v)&&v},20000)
 const arm=async n=>ck(await E('window.__editsProof.arm('+JSON.stringify(n)+')'),'arm')
 const finish=async(n,s,e,pred)=>{
  await until('edits-transport',async()=>ready(await trace(),s,e,n),20000)
  const v=await wait('dom-commit',pred);await paint()
  ck(ready(await trace(),s,e,n)&&pred(await state())&&await E('window.__editsProof.finish('+JSON.stringify(n)+')'),'commit')
  ck(ready(await trace(),s,e),'completion');return v
 }
 const row=(v,title,path)=>{const index=v.rows.findIndex(r=>r.title===title&&r.path===path);ck(index>=0,'row');return P+' ul.recorded-files-list > li:nth-child('+(index+1)+') > button'}
 const focus=async s=>{ck(await E('(()=>{const e='+q(s)+';if(!e)return false;e.focus();return document.hasFocus()&&document.activeElement===e})()'),'focus');await paint()}
 const none=v=>resultRows(v)&&v.panes===0&&v.rows.every(r=>!r.expanded&&!r.pane&&!r.pre)
 const stableNone=async(s,e)=>{await wait('collapsed-row',none);await paint();ck(ready(await trace(),s,e),'unexpected-read')}
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>v.shell&&v.toggleLabel==='Where was a file changed?'&&!v.open)
 ck(await E('('+observe+')('+JSON.stringify(f.plans)+')'),'observer')
 await f.verify();ck(ready(await trace(),0,0),'initial-read')
 await host.click(toggle);await wait('open-search',v=>v.shell&&v.open&&v.rows.length===0)
 await host.click(input);await host.text('unit.ts');await wait('typed',v=>v.input==='unit.ts'&&v.rows.length===0)
 await paint();ck(ready(await trace(),0,0),'implicit-read')
 await arm('search');await host.key('Enter');let v=await finish('search',2,0,none)
 record('search-results')
 let beta=row(v,'Beta','src/unit.ts'),alpha=row(v,'Alpha','docs/unit.ts')
 await focus(beta);await arm('hold');await host.holdEnter()
 v=await finish('hold',2,1,v=>chosen(v,'Beta','src/unit.ts','Beta-src/unit.ts-<literal>',true))
 const presses=(await trace()).keys,target='View edits: Beta · src/unit.ts'
 ck(presses[0]?.kind==='down'&&presses.at(-1)?.kind==='up'&&presses.slice(1,-1).length>=1&&
   presses.every(k=>k.target===target)&&presses.slice(1,-1).every(k=>k.kind==='repeat')&&
   presses.slice(1,-1).some(k=>k.loaded===true),'held-enter-repeat')
 record('held-enter')
 // Fresh Enter after the recorded key-up must close without reading.
 await host.key('Enter');await stableNone(2,1)
 const after=(await trace()).keys;ck(equal(after.slice(-2).map(k=>[k.kind,k.target]),[['down',target],['up',target]]),'fresh-enter')
 await arm('reopen');await host.key('Enter')
 v=await finish('reopen',2,2,v=>chosen(v,'Beta','src/unit.ts','Beta-src/unit.ts-<literal>',true))
 await arm('other');await host.click(alpha)
 v=await finish('other',2,3,v=>chosen(v,'Alpha','docs/unit.ts','Alpha-docs/unit.ts-<literal>'))
 record('one-current-pane')
 try{
  await f.mutate(true)
  await arm('stale');await host.click(beta)
  v=await finish('stale',2,4,v=>chosen(v,'Beta','src/unit.ts',null,false,'Edits unavailable. If the journal changed, search again.'))
  record('stale-refused')
  await host.click(input);await arm('searchAgain');await host.key('Enter')
  v=await finish('searchAgain',4,4,none);beta=row(v,'Beta','src/unit.ts')
  await arm('fresh');await host.click(beta)
  await finish('fresh',4,5,v=>chosen(v,'Beta','src/unit.ts','Next-src/unit.ts-<literal>'))
  await focus(beta);await host.key('Space');await stableNone(4,5)
  await f.verify();record('fresh-result')
 }finally{await f.restore()}
 await f.verify()
 return {actualRustJournals:true,sessions:2,pathsPerSession:2,searchMatches:4,summaryReads:4,editReads:5,exactRequestPathLiteralAndRevision:true,explicitOnly:true,heldEnterOneRead:true,trustedRepeatObserved:true,repeatAfterRenderedEdits:true,freshEnterCollapseWithoutRead:true,oneCurrentPane:true,staleSameLengthRefused:true,freshSearchNewRevision:true,literalMarkup:true,projectFilesOpened:0,transcriptsOpened:0,ptyStarted:0,settingsHistoryUnchanged:true}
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('edits-foreground')}
}
