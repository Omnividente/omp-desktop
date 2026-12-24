import {createHash,randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,open,readFile,readdir,realpath,utimes,writeFile} from 'node:fs/promises'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {until,windows,ps} from './host.mjs'
const ck=(b,c)=>{if(!b)throw Error('parts-'+c)}
export const mark='# isolated synthetic transcript part search contract\n'
const unit=1024*1024,total=22
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&(windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b)
const hash=b=>createHash('sha256').update(b).digest('hex')
const stamp=(s,ctime=true)=>[s.dev,s.ino,s.size,s.mtimeNs,...(ctime?[s.ctimeNs]:[])].join(':')
async function info(path){const s=await lstat(path,{bigint:true});ck(s.isFile()&&s.nlink===1n&&same(await realpath(path),path),'fixture');return s}
async function hashFile(path){const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex')}
export function metadataAudit(log,loaded){return loaded?['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'].includes(log):log===''}
export async function makeFixture(root,settings){
 const workspace=join(root,'workspace'),dir=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),log=join(root,'receipt.log')
 const path=join(dir,'target-parts.jsonl'),other=join(dir,'other-parts.jsonl'),ms=Date.UTC(2026,1,16,12),id=randomUUID(),createdAt=new Date(ms).toISOString(),title='Part search archive'
 const markers=Array.from({length:total},(_,i)=>'Numbered part '+(i+1))
 markers[0]='Overview witness';markers[4]='Local [HERE]. <literal> current';markers[9]='Target NEEDLE [KEY]. <literal> trailing context';markers[21]='History tail'
 const line=o=>JSON.stringify(o)+'\n',header=(id,time,title)=>line({type:'session',version:3,id,timestamp:time,cwd:workspace,title,titleSource:'user'})
 const msg=(i,text)=>line({type:'message',id:'message'+i,parentId:null,timestamp:createdAt,message:{role:'user',timestamp:ms,content:[{type:'text',text}]}})
 const slotStart='{"type":"fixture","pad":"',slotEnd='"}\n'
 const slot=prefix=>{const a=Buffer.from(prefix+slotStart),z=Buffer.from(slotEnd);return Buffer.concat([a,Buffer.alloc(unit/16-a.length-z.length,120),z])}
 const tail=Buffer.concat(Array(15).fill(slot(''))),h=await open(path,'wx'),digest=createHash('sha256')
 try{for(let i=0;i<total;i++){const block=Buffer.concat([slot((i===0?header(id,createdAt,title):'')+msg(i,markers[i])),tail]);await h.writeFile(block);digest.update(block)}}finally{await h.close()}
 const otherBytes=Buffer.from(header(randomUUID(),new Date(ms-60000).toISOString(),'Other archive')+msg(0,'Other text'))
 await writeFile(other,otherBytes,{flag:'wx'})
 await utimes(path,ms/1000,ms/1000);await utimes(other,ms/1000-60,ms/1000-60)
 const original=await info(path),originalHash=digest.copy().digest('hex'),appendedHash=digest.update('\n').digest('hex'),otherStamp=stamp(await info(other)),settingsStamp=stamp(await info(settings),false),cfgStamp=stamp(await info(cfg))
 const settingsHash=await hashFile(settings),cfgHash=await hashFile(cfg)
 ck(original.size===BigInt(total*unit)&&original.mtimeNs===BigInt(ms)*1000000n,'fixture')
 let changed=null
 async function verify(loaded=true){
  ck(equal((await readdir(dir)).sort(),['other-parts.jsonl','target-parts.jsonl'])&&stamp(await info(other))===otherStamp&&await hashFile(other)===hash(otherBytes)&&
   stamp(await info(path))===stamp(changed??original)&&await hashFile(path)===(changed?appendedHash:originalHash),'history')
  ck(stamp(await info(settings),false)===settingsStamp&&await hashFile(settings)===settingsHash&&stamp(await info(cfg))===cfgStamp&&await hashFile(cfg)===cfgHash,'settings')
  ck(equal(await readdir(workspace),['.omp'])&&equal(await readdir(join(workspace,'.omp')),['agents'])&&!(await readdir(join(workspace,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'history')
  const s=await info(log);ck(s.size<=128n&&metadataAudit(await readFile(log,'utf8'),loaded),'metadata')
 }
 async function mutate(){
  await verify();ck(!changed,'mutation');const h=await open(path,'r+')
  try{ck(stamp(await h.stat({bigint:true}))===stamp(original),'mutation');const result=await h.write(Buffer.from('\n'),0,1,Number(original.size));ck(result.bytesWritten===1,'mutation');await h.utimes(ms/1000,ms/1000)}finally{await h.close()}
  changed=await info(path);ck(changed.dev===original.dev&&changed.ino===original.ino&&changed.size===original.size+1n&&changed.mtimeNs===original.mtimeNs&&await hashFile(path)===appendedHash,'mutation')
  await verify();return changed
 }
 return {workspace,path,ms,id,createdAt,title,markers,original,verify,mutate}
}
export function expectedSnapshot591(path,s,onWindows) {
  const mask=0xffffffffn,idx=BigInt.asUintN(64,s.ino)
  const birth=s.birthtimeNs/100n+116444736000000000n
  const identity=onWindows?[s.dev & mask,idx>>32n,idx & mask,birth>>32n,birth & mask]:
    [s.dev,s.ino,s.ctimeNs/1000000000n,s.ctimeNs%1000000000n]
  const bytes=Buffer.alloc(24)
  bytes.writeBigUInt64LE(s.size);bytes.writeBigUInt64LE(BigInt.asUintN(64,s.mtimeNs),8)
  bytes.writeBigUInt64LE(s.mtimeNs>>64n,16)
  return createHash('sha256').update(path).update(Buffer.from([0])).update(identity.join(':')).update(bytes).digest('hex')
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
// Initial overview and all page IPC are actual Rust responses. Only armed exact requests pass.
// A single queued response can be held after body consumption/validation; no data substituted.
export function observe(f,onWindows){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='parts-search-probe'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__partsProof)return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),comparable=p=>typeof p==='string'?(onWindows?p.replaceAll(String.fromCharCode(92),'/').toLowerCase():p):null
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,active=null,pending=0,overview=0,pages=0,done=0,holding=false,release,wire=null,keys=[],keyFault=null
 const fail=()=>{bad++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|set_progress_bar','plugin:window|is_focused','plugin:app|version'])
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const next='.transcript-part-search button[type=button]'
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(active?.stage!=='batch'||e.key!=='Enter')return
  const b=document.querySelector(next)
  if(!e.isTrusted||!document.hasFocus()||e.target!==b||document.activeElement!==b||keys.length>=512){
   bad++;keyFault??=!e.isTrusted?'trust':!document.hasFocus()||document.activeElement!==b?'focus':e.target!==b?'target':'overflow';return
  }
  keys.push({kind:type==='keyup'?'up':e.repeat?'repeat':'down',committed:document.querySelector('.transcript-part-search-result')?.innerText.includes('Checked parts: 5–9.')===true&&b.getAttribute('aria-disabled')==='false'})
 },true)
 const intercepted=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return fail()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return fail()}
  if(safe.has(cmd)){try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>fail())}catch{return fail()}}
  if(!active||pending||!active.todo.length)return fail()
  const op=active.todo[0];if(cmd!==op.cmd)return fail()
  let args;try{if(typeof a[1].body!=='string')return fail();args=JSON.parse(a[1].body)}catch{return fail()}
  if(cmd==='read_session_transcript'){
   if(!args||Object.keys(args).length!==1||comparable(args.path)!==comparable(f.path)||(wire&&args.path!==wire.path))return fail()
   overview++
  }else if(cmd==='read_transcript_page'){
   if(!equal(args,op.args))return fail();pages++
  }else return fail()
  active.todo.shift();pending++
  let p;try{p=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return fail()}
  return p.then(r=>{
   if(r?.headers?.get('Tauri-Response')!==(op.stale?'error':'ok')||(r.headers.get('content-type')||'').split(',')[0]!=='application/json'){pending--;return fail()}
   const orig=r.json.bind(r);let used=false
   r.json=async()=>{
    if(used){bad++;return null}used=true
    try{
     const data=await orig()
     let valid
     if(cmd==='read_session_transcript'){
      const s=data?.session
      valid=!!s&&s.id===f.id&&s.title===f.title&&s.createdAt===f.createdAt&&comparable(s.filePath)===comparable(f.path)&&
       comparable(s.cwd)===comparable(f.workspace)&&data.updatedAt===f.ms&&data.truncated===true&&data.malformedRecords===0&&data.incompleteLastRecord===false&&
       Array.isArray(data.entries)&&data.entries.some(e=>e.dialogueText===f.markers[0])&&!data.entries.some(e=>e.dialogueText?.includes('NEEDLE [KEY].'))
      if(valid){const found={path:s.filePath,id:s.id,cwd:s.cwd,createdAt:s.createdAt};if(wire&&!equal(found,wire))valid=false;else wire=found}
     }else valid=op.stale?data?.code==='transcript_page_read_failed':equal(data,op.body)
     if(!valid)bad++
     if(op.hold&&valid){holding=true;await new Promise(r=>release=r);holding=false}
     return data
    }catch{bad++;return null}
    finally{pending--;done++}
   }
   return r
  },()=>{pending--;return fail()})
 }
 window.fetch=intercepted;window.console.warn=guard
 window.__partsProof=Object.freeze({
  arm(stage,plans){if(active||bad||pending||!Array.isArray(plans)||!plans.length)return false;active={stage,todo:[...plans]};keys=[];keyFault=null;return true},
  finish(stage){if(active?.stage!==stage||active.todo.length||bad||pending||holding)return false;active=null;return true},
  release(){if(!holding||!release)return false;const r=release;release=undefined;r();return true},
  read(){return {installed:window.fetch===intercepted&&window.console.warn===guard,bad,pending,remaining:active?.todo.length??0,active:active?.stage??null,overview,pages,done,holding,wire,keys:[...keys],keyFault}}
 })
 return true
}
export function ready(t,o,p,stage=null){return t?.installed===true&&t.bad===0&&t.pending===0&&t.remaining===0&&!t.holding&&t.active===stage&&t.overview===o&&t.pages===p&&t.done===o+p}
export function heldBatch(t){const k=t?.keys;return t?.installed===true&&t.bad===0&&Array.isArray(k)&&k.length>=3&&k[0].kind==='down'&&k.at(-1).kind==='up'&&k.slice(1,-1).every(x=>x.kind==='repeat')&&k.slice(1,-1).some(x=>x.committed===true)}
// Browser dispatch/DOM evidence can lag the synchronous xdotool command. Poll
// the exact same event stream; no generated JS events or weaker PASS condition.
// Invalid input/IPC is terminal rather than something later polling can hide.
export function heldProgress(t,released){
 if(t?.keyFault==='trust')throw Error('parts-held-trust')
 if(t?.keyFault==='focus')throw Error('parts-held-focus')
 if(t?.keyFault==='target'||t?.keyFault==='overflow')throw Error('parts-held-order')
 if(t?.installed!==true||t.bad!==0||t.active!=='batch'||t.overview!==1||t.pages>5||t.done>6)throw Error('parts-held-ipc')
 const k=t.keys
 if(!Array.isArray(k)||k.length>512)throw Error('parts-held-order')
 if(!k.length)return false
 if(k[0].kind!=='down')throw Error('parts-held-order')
 const up=k.findIndex(x=>x.kind==='up')
 if(up!==-1&&(!released||up!==k.length-1))throw Error('parts-held-order')
 const middle=k.slice(1,up===-1?undefined:up)
 if(middle.some(x=>x.kind!=='repeat'))throw Error('parts-held-order')
 if(!ready(t,1,5,'batch'))return false
 if(released){
  // An up event with no committed repeat can never be repaired by later events.
  if(up===-1)return false
  if(!middle.some(x=>x.committed===true))throw Error('parts-held-repeat')
  return heldBatch(t)
 }
 return middle.some(x=>x.committed===true)
}

const literal=s=>"'"+s.replaceAll("'","''")+"'"
async function foreground(host,exe){
 if(windows)try{ps(`Add-Type -Name Window -Namespace Jump591 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Jump591.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Jump591.Window]::GetForegroundWindow() -ne $h) { [void][Jump591.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Jump591.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('parts-foreground')}
}
export async function exercise(host,exe,f,record){
 const P='.transcript-page-panel',overview='.transcript-panel:not(.transcript-page-panel)',read='.workspace-continuation-actions button:first-child',parts='.transcript-page-launch button',
 search=P+' .transcript-part-search input',next=P+' .transcript-part-search button[type=button]',counter=P+' .transcript-page-controls > span[role=status]',row=P+' .transcript-page-message p',res=P+' .transcript-part-search-result',match=P+' [data-part-search-match]',q=s=>'document.querySelector('+JSON.stringify(s)+')'
 const overviewQ=overview+' .transcript-search-field input',jump=P+' .transcript-part-jump input',go=P+' .transcript-part-jump button[type=submit]',back=P+' .transcript-header button',noTerminal="!document.querySelector('.terminal-tab,.xterm')"
 const E=s=>host.evaluate(s),trace=()=>E('window.__partsProof.read()')
 const paint=async()=>{await E('(()=>{window.__partsFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__partsFrames=2));return true})()');await until('parts-paint',()=>E('window.__partsFrames===2'))}
 const wait=(tag,pred,ms=20000)=>until('parts-'+tag,()=>E('('+noTerminal+') && ('+pred+')'),ms)
 const painted=(css,text)=>'('+visibleText591+')('+JSON.stringify(css)+','+JSON.stringify(text)+')'
 const page=(i,t=total)=>painted(counter,'Part '+(i+1)+' of '+t)+' && '+painted(row,f.markers[i])+' && !'+q(P+' [role=alert]')+' && '+q(search)+'?.readOnly===false && '+q(P+' .transcript-scroll')+'?.getAttribute("aria-busy")==="false"'
 const result=(range,text)=>q(res)+'?.innerText.includes('+JSON.stringify('Checked parts: '+range+'.')+') && '+q(res)+'?.innerText.includes('+JSON.stringify(text)+')'
 const focus=async s=>{ck(await E('(()=>{const e='+q(s)+';if(!e)return false;e.focus();return document.hasFocus()&&document.activeElement===e})()'),'focus');await paint()}
 const fill=async(s,value)=>{await host.click(s);ck(await E('(()=>{const e='+q(s)+';if(document.activeElement!==e||typeof e.select!=="function")return false;e.select();return true})()'),'focus');await host.text(value);await wait('focus',q(s)+'?.value==='+JSON.stringify(value)+' && document.activeElement==='+q(s))}
 const arm=async(n,ops)=>ck(await E('window.__partsProof.arm('+JSON.stringify(n)+','+JSON.stringify(ops)+')'),'arm')
 const clean=async(o,p)=>{await paint();ck(ready(await trace(),o,p),'ipc');await f.verify()}
 const finish=async(n,o,p,pred,tag='body')=>{
  await until('parts-body',async()=>ready(await trace(),o,p,n),20000)
  await wait(tag,pred);await paint();ck(ready(await trace(),o,p,n)&&await E(pred)&&await E('window.__partsProof.finish('+JSON.stringify(n)+')'),'body');await clean(o,p)
 }
 const ov={cmd:'read_session_transcript'}
 let wire,snapshot,stamp=f.original,t=total
 const request=(i,mode='ok')=>({
  cmd:'read_transcript_page',args:{request:{path:wire.path,expectedIdentity:{id:wire.id,cwd:wire.cwd,createdAt:wire.createdAt},overviewUpdatedAt:f.ms,continuation:i===null?null:{index:i,snapshot}}},
  body:{index:i??4,total:t,snapshot,dialogue:[{role:'user',text:f.markers[i??4]}],skippedLongRecord:false,unreadableRecords:0},
  stale:mode==='stale',hold:mode==='hold'
 })
 const exactOverview=q('#transcript-title')+'?.innerText==='+JSON.stringify(f.title)+' && '+q(parts)+'?.disabled===false'
 const backReady='!'+q(P)+' && '+q(overviewQ)+'?.value==="Overview witness" && document.activeElement==='+q(parts)
 await foreground(host,exe);await host.resize(1200,820)
 await wait('home','document.hasFocus() && '+q(read)+'?.getAttribute("aria-label")?.endsWith('+JSON.stringify(': '+f.title)+')')
 // Wait for the genuine initial metadata config snapshot (cold list, joined models/usage, text).
 await until('parts-metadata',async()=>{try{await f.verify();return true}catch(e){if(e.message==='parts-metadata')return false;throw e}},20000)
 ck(await E('('+observe+')('+JSON.stringify({workspace:f.workspace,path:f.path,ms:f.ms,id:f.id,createdAt:f.createdAt,title:f.title,markers:f.markers})+','+windows+')'),'ipc')
 await arm('overview',[ov]);await host.click(read);await finish('overview',1,0,exactOverview,'overview');wire=(await trace()).wire
 ck(wire&&same(wire.path,f.path)&&same(wire.cwd,f.workspace)&&wire.id===f.id&&wire.createdAt===f.createdAt,'overview')
 snapshot=expectedSnapshot591(wire.path,stamp,windows)
 await fill(overviewQ,'Overview witness');await clean(1,0)
 await arm('initial',[request(null)]);await host.click(parts);await finish('initial',1,1,page(4),'overview');record('overview')
 await fill(search,'local [here]. <literal>');await host.key('Enter')
 await wait('current-match',page(4)+' && '+result('5','First match in part 5.')+' && '+painted(match,'Local [HERE]. <literal>'))
 await clean(1,1);record('current-match')
 const far='needle [key].'
 await fill(search,far);await host.key('Enter');await wait('current-match',page(4)+' && '+result('5','No match in checked parts.'));await clean(1,1)
 const noMatch=page(4)+' && '+result('5–9','No match in checked parts.')+' && '+q(res)+'?.innerText.includes("Next search starts at part 10.") && document.activeElement==='+q(next)
 await arm('batch',[5,6,7,8].map(i=>request(i)));await focus(next)
 await host.holdEnter(async()=>heldProgress(await trace(),false)&&await E(noMatch))
 // xdotool's keyup completes before WebKit necessarily dispatches its DOM event.
 // Require the observed trusted release on the same focused action, not time alone.
 await until('parts-held-keyup',async()=>{
  const r=await trace()
  const complete=heldProgress(r,true)
  ck(await E('document.hasFocus() && document.activeElement==='+q(next)),'held-focus')
  return complete&&await E(noMatch)
 },5000)
 ck(heldBatch(await trace()),'held-enter');await finish('batch',1,5,noMatch,'first-batch');record('held-batch-no-match')
 await arm('match',[request(9)]);await host.click(next)
 const found=page(9)+' && '+result('5–10','First match in part 10.')+' && '+painted(match,'NEEDLE [KEY].')+' && '+painted(res+' mark','NEEDLE [KEY].')+' && !'+q(P+' literal')
 await finish('match',1,6,found,'far-match');record('far-match')
 await fill(jump,'5');await arm('jump',[request(4)]);await host.click(go)
 await finish('jump',1,7,page(4)+' && !'+q(res)+' && '+q(search)+'?.value==='+JSON.stringify(far),'number-jump')
 // Cancel after actual response body has been validated, before delivery back to the product.
 await arm('cancel',[request(5,'hold')]);await host.click(next)
 await until('parts-hold',async()=>{const r=await trace();return r.installed&&r.bad===0&&r.active==='cancel'&&r.holding&&r.pending===1&&r.pages===8&&r.done===8},20000)
 await host.click(back);await wait('back',backReady);ck(await E('window.__partsProof.release()'),'hold')
 await finish('cancel',1,8,backReady,'back');await new Promise(r=>setTimeout(r,500));await clean(1,8);record('back-cancelled')
 await arm('reopen',[request(null)]);await host.click(parts);await finish('reopen',1,9,page(4),'overview')
 await fill(search,far);await host.key('Enter');await wait('current-match',page(4)+' && '+result('5','No match in checked parts.'))
 const changed=await f.mutate()
 await arm('stale',[request(5,'stale')]);await host.click(next)
 const failed=painted(P+' [role=alert]','Could not open this part of the history. Go back and refresh the overview.')+' && !'+q(row)+' && !'+q(res)+' && '+q(search)+'?.readOnly===true && '+q(counter)+'?.textContent===""'
 await finish('stale',1,10,failed,'stale');record('stale-refused')
 await host.key('Escape');await wait('back',backReady)
 await arm('refresh',[ov]);await host.click('.transcript-header-actions button[title="Reread file"]');await finish('refresh',2,10,exactOverview,'overview')
 const fresh=expectedSnapshot591(wire.path,changed,windows);ck(fresh!==snapshot,'fresh');snapshot=fresh;t=total+1
 await arm('fresh',[request(null)]);await host.click(parts);await finish('fresh',2,11,page(4,t),'fresh')
 await fill(jump,'6');await arm('same-target',[request(5)]);await host.click(go);await finish('same-target',2,12,page(5,t),'fresh')
 await host.key('Escape');await wait('back',backReady);await clean(2,12);record('fresh-same-page')
 return {actualRustPaging:true,partsBefore:22,partsAfter:23,overviewReads:2,pageReads:12,currentPartExtraReads:0,heldEnterBatchReads:4,repeatAfterBatchCommit:true,adjacentExactCursors:true,
 noMatchRetainsCurrent:true,continuationReads:1,adoptedFetchedPageWithoutReread:true,visibleExactLiteral:true,manualNumberJump:true,backCancelsSuccessor:true,oldSnapshotRefused:true,freshSamePageAccepted:true,
 overviewQueryRetained:true,settingsOtherHistoryUnchanged:true,driverOnlyOneByteAppend:true,configWrites:0,projectFilesOpened:0,ptyStarted:0}
}
