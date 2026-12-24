import {lstat,mkdir,readFile,readdir,realpath,utimes,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('batches-'+c)}
export const mark='# isolated synthetic journal batch contract\n'
const hash=b=>createHash('sha256').update(b).digest('hex')
const same=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
async function file(path){
 const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture')
 return [s.dev,s.ino,s.size,s.mtimeNs,hash(await readFile(path))].join(':')
}
export const metadataAudit=(log,loaded)=>loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(log):log===''
const editText='Literal old edit <journal-17>'
export const capPaths=Array.from({length:25},(_,i)=>'cap/'+String(i+1).padStart(2,'0')+'/cap.ts')
export async function makeFixture(root,settings){
 // Accepted #599 native naming, original literal path and SHA-256 changes.jsonl revision.
 const workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log'),history=[]
 const base=Date.UTC(2026,2,8,5)
 for(let i=0;i<17;i++){
  const id='345678ab-ff02-7000-aabb-'+String(i+1).padStart(12,'0'),createdAt=new Date(base-60000*i).toISOString(),
   stem=createdAt.replace(/[:.]/g,'-')+'_'+id,title='Journal '+(i+1),path=join(sessions,stem+'.jsonl'),side=join(sessions,stem)
  await mkdir(side,{mode:0o700});ck(same(await realpath(side),side),'fixture')
  const rows=[{type:'session',version:3,id,timestamp:createdAt,cwd:workspace,title,titleSource:'user'},
    {type:'message',id:'a5980001',parentId:null,timestamp:createdAt,message:{role:'user',content:[{type:'text',text:'Synthetic project journal witness'}],timestamp:Date.parse(createdAt)}}]
  await writeFile(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n',{flag:'wx'})
  const t=new Date(createdAt);await utimes(path,t,t)
  const rel=i===0?capPaths:i===16?['src/a.ts']:['src/unrelated.ts']
  const entries=rel.map((p,n)=>({type:'change',at:10000-i*100-n,path:join(workspace,...p.split('/')),edit:[[0,0,[i===16?editText:title+'-'+p+'-<literal>']]]}))
  const journal=join(side,'changes.jsonl'),bytes=Buffer.from(entries.map(x=>JSON.stringify(x)).join('\n')+'\n')
  await writeFile(journal,bytes,{flag:'wx'})
  history.push({title,request:{path,id,cwd:workspace,createdAt},journal,entries,sessionStamp:await file(path),journalStamp:await file(journal),stem,revision:hash(bytes)})
 }
 const summary=i=>{const h=history[i];return {cmd:'read_recorded_file_changes',args:{request:h.request},body:{files:h.entries.map(e=>({path:e.path,changes:1,lastChangeAt:e.at})),omittedPaths:0,skippedRecords:0,revision:h.revision}}}
 const h=history[16],e=h.entries[0],edit={cmd:'read_recorded_file_edits',args:{request:h.request,literalPath:e.path,expectedRevision:h.revision},body:{writes:[{at:e.at,preview:{kind:'inline',hunks:[{originalLine:1,removedLines:0,insertedLines:1,insertedText:editText,shortened:false}],omittedHunks:0}}],omittedWrites:0}}
 const st=await file(settings),config=await file(cfg)
 async function verify(loaded=true){
  ck(equal((await readdir(sessions)).sort(),history.flatMap(h=>[h.stem,h.stem+'.jsonl']).sort()),'history')
  for(const h of history)ck(await file(h.request.path)===h.sessionStamp&&equal(await readdir(join(sessions,h.stem)),['changes.jsonl'])&&await file(h.journal)===h.journalStamp,'history')
  ck(await file(settings)===st&&await file(cfg)===config,'settings')
  ck(equal(await readdir(workspace),['.omp'])&&equal(await readdir(join(workspace,'.omp')),['agents'])&&!(await readdir(join(workspace,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'history')
  const s=await lstat(log);ck(s.isFile()&&s.nlink===1&&s.size<=128&&same(await realpath(log),log)&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 return {workspace,history,first:Array.from({length:8},(_,i)=>summary(i)),second:Array.from({length:8},(_,i)=>summary(i+8)),last:[summary(16)],edit,cancel:[{...summary(8),hold:true}],verify}
}
// Actual original Rust bodies, exact successive request identities. Only armed
// summary/edit requests forwarded; block unknown IPC before dispatch.
export function observe(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='journal-batches-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__batchesProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,active=null,pending=0,summary=0,edits=0,done=0,holding=false,release,keys=[],keyFault=null
 const fail=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const root='.project-file-journal',q=root+' input',older=root+' > div > button[type=button]'
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(active?.stage!=='older-hold'||e.key!=='Enter')return
  const input=document.querySelector(q),button=document.querySelector(older),target=e.target===input?'query':e.target===button&&button?.textContent.trim()==='Search older sessions'?'older':null
  if(!e.isTrusted||!document.hasFocus()||!target||document.activeElement!==e.target||keys.length>=512){
   bad++;keyFault??=!e.isTrusted?'trust':!document.hasFocus()||document.activeElement!==e.target?'focus':'order';return
  }
  keys.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',target,committed:document.querySelector(root+' [role=status]')?.innerText.includes('Sessions 9–16 of 17 eligible, newest first.')===true&&input?.readOnly===false})
 },true)
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(safe.has(cmd)){try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>fail())}catch{return fail()}}
  if(!active||pending||!active.todo.length)return fail()
  const op=active.todo[0];if(cmd!==op.cmd||!['read_recorded_file_changes','read_recorded_file_edits'].includes(cmd))return fail()
  let args;try{if(typeof a[1].body!=='string')return fail();args=JSON.parse(a[1].body)}catch{return fail()}
  if(!equal(args,op.args))return fail()
  active.todo.shift();pending++;cmd==='read_recorded_file_changes'?summary++:edits++
  let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return fail()}
  return p.then(r=>{
   if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(',')[0]!=='application/json'){pending--;return fail()}
   const orig=r.json.bind(r);let used=false
   r.json=async()=>{
    if(used){bad++;return null}used=true
    try{const data=await orig(),valid=equal(data,op.body);if(!valid)bad++
     if(op.hold&&valid){holding=true;await new Promise(r=>release=r);holding=false}
     return data
    }catch{bad++;return null}
    finally{pending--;done++}
   }
   return r
  },()=>{pending--;return fail()})
 }
 window.fetch=intercepted;window.console.warn=guard
 window.__batchesProof=Object.freeze({
  arm(stage,plans){if(active||bad||pending||!Array.isArray(plans)||!plans.length)return false;active={stage,todo:[...plans]};keys=[];keyFault=null;return true},
  finish(stage){if(active?.stage!==stage||active.todo.length||bad||pending||holding)return false;active=null;return true},
  release(){if(!holding||!release)return false;const r=release;release=undefined;r();return true},
  read(){return {installed:window.fetch===intercepted&&window.console.warn===guard,bad,pending,remaining:active?.todo.length??0,active:active?.stage??null,summary,edits,done,holding,keys:[...keys],keyFault}}
 })
 return true
}
export function ready(t,s,e,stage=null){return t?.installed===true&&t.bad===0&&t.pending===0&&t.remaining===0&&!t.holding&&t.active===stage&&t.summary===s&&t.edits===e&&t.done===s+e}
export function heldProgress(t,released){
 if(t?.keyFault==='trust')throw Error('batches-held-trust')
 if(t?.keyFault==='focus')throw Error('batches-held-focus')
 if(t?.keyFault==='order')throw Error('batches-held-order')
 if(t?.installed!==true||t.bad!==0||t.active!=='older-hold'||t.summary<8||t.summary>16||t.edits!==0||t.done>16)throw Error('batches-held-ipc')
 const k=t.keys
 if(!Array.isArray(k)||k.length>512)throw Error('batches-held-order')
 if(!k.length)return false
 if(k[0].kind!=='down'||k[0].target!=='older')throw Error('batches-held-order')
 const up=k.findIndex(x=>x.kind==='up')
 if(up!==-1&&(!released||up!==k.length-1||k[up].target!=='query'))throw Error('batches-held-order')
 const middle=k.slice(1,up===-1?undefined:up)
 // Product moves focus from older action to query; it may never move back
 // within this physical key hold. Capture trusted repeated keydown after commit.
 let moved=false
 for(const x of middle){if(x.kind!=='repeat'||(x.target!=='older'&&x.target!=='query')||(moved&&x.target!=='query'))throw Error('batches-held-order');if(x.target==='query')moved=true}
 if(!ready(t,16,0,'older-hold'))return false
 const committed=middle.some(x=>x.target==='query'&&x.committed===true)
 if(released&&up===-1)return false
 if(released&&!committed)throw Error('batches-held-repeat')
 return committed
}
export function visibleText591(selector, expected) {
  if (!document.hasFocus() || document.fonts.status !== 'loaded') return false
  const hits=[...document.querySelectorAll(selector)].filter(n=>n.innerText===expected)
  if(hits.length!==1 || hits[0].disabled)return false
  const el=hits[0]
  // The shipped fixture uses solid sRGB theme colors. Accept only an opaque
  // resolved ink color on the actual text container. A transparent inline code
  // still owns hit tests and a text rect, even when all of its glyphs disappear.
  const opaque = s => /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i.test(s) ||
    /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*1(?:\.0+)?\s*\)$/i.test(s)
  const show = (node) => {
    const walk = document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
    let text, seen = false
    while ((text = walk.nextNode())) {
      if (!text.textContent.trim()) continue
      const style = getComputedStyle(text.parentElement)
      const fill = style.getPropertyValue('-webkit-text-fill-color').trim().toLowerCase()
      if (!opaque(style.color) || (fill !== '' && fill !== 'currentcolor' && !opaque(fill))) return false
      for (let ancestor = text.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor)
        if (css.visibility !== 'visible' || Number(css.opacity) !== 1 || css.display === 'none' || css.filter !== 'none') return false
      }
      const range = document.createRange()
      let offset=0
      // Test printed glyph centers, not just the edges of a text container.
      for (const ch of text.textContent) {
        const start=offset; offset+=ch.length
        if(!ch.trim())continue
        range.setStart(text,start);range.setEnd(text,offset)
        const rects=[...range.getClientRects()]
        if(!rects.length)return false
        for(const r of rects){
          if(r.width<=0 || r.height<=0 || r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight ||
            !text.parentElement.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)))return false
        }
      }
      seen = true
    }
    return seen
  }
  return show(el)
}
export function surface(){
 const p=document.querySelector('.project-file-journal'),toggle=p?.querySelector('h2 button'),body=p?.querySelector(':scope > div'),q=p?.querySelector('form input'),older=body?.querySelector(':scope > button[type=button]')
 const ink=e=>{if(!e||!e.getClientRects().length)return false;for(let v=e;v;v=v.parentElement){const s=getComputedStyle(v);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)===0)return false}const c=getComputedStyle(e);return c.color!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\)/.test(c.color)}
 const visible=e=>{if(!ink(e)||e.disabled)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
 const rows=[...(p?.querySelectorAll('ul.recorded-files-list > li')??[])].map(li=>{const t=li.querySelector(':scope > strong'),path=li.querySelector(':scope > code'),b=li.querySelector(':scope > button'),pane=li.querySelector(':scope > .recorded-edits-preview'),pre=pane?.querySelector('pre');return {
  title:t?.textContent??null,path:path?.textContent??null,ink:ink(t)&&ink(path),label:b?.getAttribute('aria-label')??null,expanded:b?.getAttribute('aria-expanded')==='true',pane:!!pane,pre:pre?.textContent??null,parsed:!!pre?.querySelector('journal-17')
 }})
 return {shell:document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready')&&!document.querySelector('.xterm,.terminal-tab,.app-session-warnings'),title:toggle?.innerText??null,
  open:toggle?.getAttribute('aria-expanded')==='true'&&body?.hidden===false,closed:toggle?.getAttribute('aria-expanded')==='false'&&body?.hidden===true,
  query:q?.value??null,queryFocus:document.activeElement===q,queryVisible:visible(q),readOnly:q?.readOnly??null,
  status:body?.querySelector(':scope > [role=status]')?.textContent?.trim().replace(/\s+/g,' ')??null,
  texts:[...(body?.querySelectorAll(':scope > p')??[])].filter(ink).map(e=>e.innerText.trim()),
  older:older?.textContent?.trim()??null,olderVisible:visible(older),rows,panes:p?.querySelectorAll('.recorded-edits-preview').length??0}
}
const status=(a,b)=>'Sessions '+a+'–'+b+' of 17 eligible, newest first. Sessions checked: '+(b-a+1)+'. Journals unavailable: 0; partial: 0.'
export function batchOK(v,a,b,query,count){
 return v?.shell&&v.open&&v.query===query&&!v.readOnly&&v.status===status(a,b)&&v.rows.length===count&&
  (b<17?v.older==='Search older sessions'&&v.texts.includes('Older eligible sessions not checked: '+(17-b)+'.'):v.older===null&&!v.texts.some(x=>x.startsWith('Older eligible sessions not checked:')))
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
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('batches-foreground')}
}
export async function exercise(host,exe,f,record){
 const P='.project-file-journal',toggle=P+' h2 button',input=P+' form input',find=P+' form button[type=submit]',older=P+' > div > button[type=button]',button=P+' .recorded-edits-button',pre=P+' .recorded-edits-hunk pre',q=s=>'document.querySelector('+JSON.stringify(s)+')'
 const E=s=>host.evaluate(s),state=()=>E('('+surface+')()'),trace=()=>E('window.__batchesProof.read()')
 const paint=async()=>{await E('(()=>{window.__batchFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__batchFrames=2));return true})()');await until('batches-paint',()=>E('window.__batchFrames===2'))}
 const wait=(tag,pred,ms=20000)=>until('batches-'+tag,async()=>{const v=await state();return pred(v)&&v},ms)
 const arm=async(n,ops)=>ck(await E('window.__batchesProof.arm('+JSON.stringify(n)+','+JSON.stringify(ops)+')'),'arm')
 const clean=async(s,e)=>{await paint();ck(ready(await trace(),s,e),'ipc');await f.verify()}
 const finish=async(n,s,e,pred,tag)=>{
  await until('batches-body',async()=>ready(await trace(),s,e,n),20000)
  await wait(tag,pred);await paint();ck(ready(await trace(),s,e,n)&&pred(await state())&&await E('window.__batchesProof.finish('+JSON.stringify(n)+')'),'body');await clean(s,e)
 }
 const fill=async v=>{await host.click(input);ck(await E('(()=>{const e='+q(input)+';if(document.activeElement!==e||typeof e.select!=="function")return false;e.select();return true})()'),'focus');await host.text(v);await wait('focus',x=>x.open&&x.query===v&&x.queryFocus)}
 const focus=async s=>{ck(await E('(()=>{const e='+q(s)+';if(!e)return false;e.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});e.focus();return document.hasFocus()&&document.activeElement===e})()'),'focus');await paint()}
 const none=(a,b)=>v=>batchOK(v,a,b,'a.ts',0)&&v.texts.includes('No matches in the records checked.')&&v.panes===0
 const first=none(1,8),second=v=>none(9,16)(v)&&v.queryFocus&&v.queryVisible
 const last=v=>batchOK(v,17,17,'a.ts',1)&&v.rows[0].title==='Journal 17'&&v.rows[0].path==='src/a.ts'&&v.rows[0].ink&&v.rows[0].label==='View edits: Journal 17 · src/a.ts'&&v.rows[0].expanded===false&&!v.panes&&v.queryFocus&&v.queryVisible
 const edited=v=>batchOK(v,17,17,'a.ts',1)&&v.rows[0].title==='Journal 17'&&v.rows[0].path==='src/a.ts'&&v.rows[0].expanded&&v.panes===1&&v.rows[0].pre===editText&&!v.rows[0].parsed
 const capped=v=>batchOK(v,1,8,'cap.ts',24)&&v.texts.includes('Showing the first 24 matches in this batch. Use a more specific path.')&&v.panes===0&&v.rows.every((r,i)=>r.title==='Journal 1'&&r.path===capPaths[i]&&r.ink&&r.label==='View edits: Journal 1 · '+r.path&&!r.expanded&&!r.pane)
 const idle=v=>v.shell&&v.open&&v.query==='cap.ts'&&!v.readOnly&&v.status===null&&v.older===null&&v.rows.length===0&&v.panes===0
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home',v=>v.shell&&v.title==='Where was a file changed?'&&v.closed)
 await until('batches-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='batches-metadata')return false;throw e}},20000)
 ck(await E('('+observe+')()'),'ipc');await host.click(toggle);await fill('a.ts');await clean(0,0)
 await arm('first',f.first);await host.click(find);await finish('first',8,0,first,'first');record('first-eight')
 await arm('older-hold',f.second);await focus(older)
 await host.holdEnter(async()=>heldProgress(await trace(),false)&&second(await state()))
 await until('batches-held-keyup',async()=>{
  const r=await trace(),complete=heldProgress(r,true)
  ck(await E('document.hasFocus() && document.activeElement==='+q(input)),'held-focus')
  return complete&&second(await state())
 },5000)
 ck(heldProgress(await trace(),true),'held-order');await finish('older-hold',16,0,second,'second');record('held-older-eight')
 await arm('final',f.last);await focus(older);await host.key('Space');await finish('final',17,0,last,'final');record('final-one')
 await arm('edit',[f.edit]);await host.click(button);await finish('edit',17,1,edited,'edit')
 // Scroll the actual pane into view, then verify the exact printed literal glyphs.
 ck(await E('(()=>{const e='+q(pre)+';if(!e)return false;e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'edit');await paint()
 ck(await E('('+visibleText591+')('+JSON.stringify(pre)+','+JSON.stringify(editText)+')'),'edit');await clean(17,1);record('old-edit')
 await fill('cap.ts');await wait('cap',idle);await clean(17,1)
 await arm('cap',f.first);await host.click(find);await finish('cap',25,1,capped,'cap');record('cap-twenty-four')
 // Controlled late actual summary result: collapse invalidates the batch,
 // reopen is idle, delivering the already-validated body cannot read #10.
 await arm('cancel',f.cancel);await host.click(older)
 await until('batches-cancel',async()=>{const r=await trace();return r.installed&&r.bad===0&&r.active==='cancel'&&r.holding&&r.pending===1&&r.summary===26&&r.edits===1&&r.done===26},20000)
 await host.click(toggle);await wait('cancel',v=>v.closed&&v.rows.length===0);await host.click(toggle);await wait('cancel',idle)
 ck(await E('window.__batchesProof.release()'),'cancel');await finish('cancel',26,1,idle,'cancel')
 await new Promise(r=>setTimeout(r,500));await clean(26,1);record('cancelled-pending')
 return {actualRustJournals:true,eligibleSessions:17,explicitBatchSizes:[8,8,1],summaryReads:26,editReads:1,
 exactSessionPathLiteralRevision:true,rangeAndRemaining:true,heldOlderSingleBatch:true,trustedRepeatAfterCommit:true,freshSpaceFinalBatch:true,finalFocusQuery:true,
 oldestOnlyMatch:true,visibleExactLiteral:true,restartReplacesResults:true,cap24of25:true,collapseCancelsSuccessor:true,settingsHistoryUnchanged:true,
 projectFilesOpened:0,transcriptsOpened:0,ptyStarted:0,configWrites:0}
}
