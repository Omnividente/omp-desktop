import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product591 = 'f87de707c2779b1c9540ba611bda4f50a5c6a2cf'
export const tree591 = 'ab95d3838fe4b16ffa4470a3a02d021881353c67'
export const witness591 = 'dot/proof-591-transcript-jump-native'
const model = 'fixture/ReasonCase'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function jump591Metadata(read, agent) {
  const path = value => windows ? normalize(value).toLowerCase() : normalize(value)
  const catalog = text => {
    const models = JSON.parse(text).models
    return Array.isArray(models) && models.length === 1 && models[0].provider === 'fixture' &&
      models[0].id === 'ReasonCase' && models[0].kind === 'chat' && models[0].reasoning === true &&
      Array.isArray(models[0].thinking) && models[0].thinking.join(',') === 'medium,high'
  }
  const checks = [
    ['version', ['--version'], text => text === '19.8.6'],
    ['agentPath', ['config','path'], text => isAbsolute(text) && path(text) === path(agent)],
    ['configJson', ['config','list','--json'], text => JSON.parse(text).modelRoles.default === model + ':medium'],
    ['configText', ['config','list'], text => text === 'modelRoles = ' + model + ':medium'],
    ['catalogList', ['models','--json','--kind','all'], catalog],
    ['catalogRefresh', ['models','refresh','--json','--kind','all'], catalog],
    ['usage', ['usage','--json'], text => text === '{}'],
    ['update', ['update','--check'], text => text === 'Fixture updates disabled'],
  ]
  return Object.fromEntries(checks.map(([name, args, valid]) => {
    let output
    try { output = read(args).trim() } catch { return [name, 'command-failed'] }
    try { return [name, valid(output) ? 'ok' : 'invalid-response'] }
    catch { return [name, 'invalid-response'] }
  }))
}

// Windows discovery may preserve different case/separator spelling than Node.
// This is comparison only; the receiver independently requires canonical paths.
function comparablePath(path, onWindows) {
  return typeof path !== 'string' ? null : onWindows ? path.replaceAll(String.fromCharCode(92), '/').toLowerCase() : path
}

async function hashFile(path) {
  const hash=createHash('sha256'); for await(const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
const stamp=(s,ctime=true)=>[s.dev,s.ino,s.size,s.mtimeNs,...(ctime?[s.ctimeNs]:[])].join(':')
const info=path=>lstat(path,{bigint:true})
async function entries(dir) {
  const es=await readdir(dir,{withFileTypes:true})
  requireThat(es.length===2 && es.every(e=>e.isFile()) &&
    es.map(e=>e.name).sort().join(',')==='other-591.jsonl,target-591.jsonl','jump-591-history-entries')
}
export async function seedBaseline591(settings,dir,f) {
  await entries(dir)
  const target=await info(f.path),other=await info(f.other)
  requireThat(target.isFile() && stamp(target)===stamp(f.original) && await hashFile(f.path)===f.originalHash &&
    await hashFile(f.other)===f.otherHash && other.mtimeNs===BigInt(f.ms-60000)*1000000n,'jump-591-seeded-files')
  return {settingsBytes:await readFile(settings),settingsStamp:stamp(await info(settings),false),otherStamp:stamp(other)}
}
export async function baselineUnchanged591(settings,dir,before,f,after=null) {
  await entries(dir)
  const set=await info(settings)
  requireThat(set.isFile() && stamp(set,false)===before.settingsStamp &&
    (await readFile(settings)).equals(before.settingsBytes),'jump-591-settings-changed')
  requireThat(stamp(await info(f.other))===before.otherStamp && await hashFile(f.other)===f.otherHash &&
    stamp(await info(f.path))===stamp(after??f.original) &&
    await hashFile(f.path)===(after?f.appendedHash:f.originalHash),'jump-591-history-changed')
}
// Change ONLY the newly seeded synthetic target, preserving every seeded byte,
// path, id and exact overview mtime. A rejection now distinguishes a stale cursor.
export async function stale591(f) {
  const prev=f.original
  requireThat((await info(f.path)).isFile() && await hashFile(f.path)===f.originalHash,'jump-591-mutation-precondition')
  const h=await open(f.path,'r+')
  try {
    requireThat(stamp(await h.stat({bigint:true}))===stamp(prev),'jump-591-mutation-identity')
    const {bytesWritten}=await h.write(Buffer.from('\n'),0,1,Number(prev.size))
    requireThat(bytesWritten===1,'jump-591-mutation-write')
    await h.utimes(f.ms/1000,f.ms/1000)
  } finally {await h.close()}
  const next=await info(f.path)
  requireThat(next.dev===prev.dev && next.ino===prev.ino && next.size===prev.size+1n && next.mtimeNs===prev.mtimeNs &&
    await hashFile(f.path)===f.appendedHash,'jump-591-mutation-proof')
  return next
}

export async function jump591({host,root,settings,exe,record,fixture,baseline}) {
  const wait = (code,expression) => until('jump-591-'+code,()=>host.evaluate(`(${origin}) && ${appTitle} && (${expression})`))
  requireThat(Number.isSafeInteger(host.pid) && host.pid > 0 &&
    host.engine === (windows ? 'WebView2' : 'WebKitGTK'), 'jump-591-owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Jump591 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Jump591.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Jump591.Window]::GetForegroundWindow() -ne $h) { [void][Jump591.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Jump591.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('jump-591-foreground')
    }
  }
  await host.resize(1040,710)
  const read='.workspace-continuation-actions button:first-child',parts='.transcript-page-launch button'
  const form='.transcript-part-jump',input=form+' input',go=form+' button[type=submit]'
  const counter='.transcript-page-controls > span[role=status]',row='.transcript-page-message p',alert='.transcript-page-panel [role=alert]'
  const painted=(css,text)=>`(${visibleText591})(${JSON.stringify(css)},${JSON.stringify(text)})`
  const noTerminal="!document.querySelector('.terminal-tab,.xterm')"
  await wait('fresh-home',`document.hasFocus() && ${noTerminal} &&
    (${comparablePath})(${q('.workspace-heading .workspace-path span')}?.textContent,${windows})===${JSON.stringify(comparablePath(fixture.workspace,windows))} &&
    ${q(read)}?.getAttribute('aria-label')?.endsWith(': '+${JSON.stringify(fixture.title)})`)
  const settingsAtHome=stamp(await info(settings)),dir=join(root,'sessions')
  const intact=async(after=null)=>{
    await baselineUnchanged591(settings,dir,baseline,fixture,after)
    requireThat(stamp(await info(settings))===settingsAtHome,'jump-591-settings-rewritten')
    requireThat(!(await readdir(root)).includes('unexpected-jump-pty'),'jump-591-terminal')
  }
  await intact()
  await wait('observer',`(${observe591})()`)
  let changed=null
  const trace=async count=>validateTrace591(await host.evaluate('window.__proof591Read?.()'),fixture,count,windows,changed)
  await host.click(read)
  await wait('overview',`${q('#transcript-title')}?.innerText===${JSON.stringify(fixture.title)} && ${q(parts)}?.disabled===false`)
  await trace(2)
  await host.click(parts)
  const page=async(n,marker,total=60)=>wait('part-'+n+'-of-'+total,`${noTerminal} && !${q(alert)} &&
    ${painted(counter,'Part '+n+' of '+total)} && ${painted(row,marker)} &&
    ${q('.transcript-page-panel h2')}?.innerText===${JSON.stringify(fixture.title)} &&
    document.querySelectorAll(${JSON.stringify(row)}).length===1 && ${q(input)}?.readOnly===false`)
  await page(5,fixture.marker5); await trace(4); record('jump-591-overview-to-fifth-part')
  const fill=async(value,invalid,disabled)=>{
    await host.click(input);await host.key('Control+a');await host.text(value)
    await wait('typed-'+value,`${q(input)}?.value===${JSON.stringify(value)} && document.activeElement===${q(input)} &&
      ${q(input)}?.getAttribute('aria-invalid')==='${invalid}' && ${q(go)}?.getAttribute('aria-disabled')==='${disabled}'`)
  }
  for(const [value,invalid,count] of [['61',true,5],['5',false,6]]) {
    await fill(value,invalid,true);await host.key('Enter');await delay(250)
    await page(5,fixture.marker5);await trace(count)
  }
  record('jump-591-out-of-range-and-current-no-read')
  await fill('45',false,false);await trace(6);await host.key('Enter')
  await page(45,fixture.marker45)
  await wait('cleared-field',`${q(input)}?.value==='' && !${q('.transcript-page-panel')}.innerText.includes(${JSON.stringify(fixture.marker5)})`)
  await delay(250);await trace(8);await intact();record('jump-591-one-exact-read-to-part-45')
  // Same index 44 and unchanged header identity in all three trials:
  // old file + old cursor works; changed file + old cursor fails; new cursor works.
  await fill('5',false,false);await host.click(go)
  await page(5,fixture.marker5);await trace(10)
  changed=await stale591(fixture)
  await fill('45',false,false);await host.click(go)
  const error='Could not open this part of the history. Go back and refresh the overview.'
  await wait('stale-refused',`${noTerminal} && ${painted(alert,error)} && !${q(row)} &&
    ${q(input)}?.readOnly===true && ${q(counter)}?.textContent==='' &&
    !${q('.transcript-page-panel')}.innerText.includes(${JSON.stringify(fixture.marker5)})`)
  await trace(12)
  await host.key('Escape')
  await wait('returned',`${noTerminal} && !${q('.transcript-page-panel')} && document.activeElement===${q(parts)}`)
  record('jump-591-same-mtime-stale-snapshot-refused-and-cleared')
  await host.click('.transcript-header-actions button[title="Reread file"]')
  await wait('fresh-overview',`window.__proof591Read().fulfilled>=6 && ${q('#transcript-title')}?.innerText===${JSON.stringify(fixture.title)} && ${q(parts)}?.disabled===false`)
  await trace(14);await host.click(parts)
  await page(5,fixture.marker5,61);await trace(16)
  await fill('45',false,false);await host.click(go)
  await page(45,fixture.marker45,61);await trace(18)
  await host.key('Escape')
  await wait('returned-again',`${noTerminal} && !${q('.transcript-page-panel')} && document.activeElement===${q(parts)}`)
  await delay(350);await intact(changed);await trace(18)
  record('jump-591-same-target-fresh-snapshot-works-after-change')
  return {status:'passed',initialPart:5,targetPart:45,totalBeforeChange:60,observedDirectContinuationReads:1,
    observedInvalidOrCurrentReads:0,nativeFileIdentityAndSnapshotMatched:true,visiblePartAndUniqueText:true,
    staleCursorRefusedAfterOneHarnessByte:true,sameTargetPassedBeforeAndAfterWithValidCursor:true,totalAfterChange:61,previousPageCleared:true,returnedToOverview:true,
    settingsOtherHistoryAndOriginalBytesPreserved:true,interactiveReceiverStarts:0,unexpectedObservedIpc:0}
}
const unit=1024*1024
export async function seedSessions591(workspace,dir) {
  const path=join(dir,'target-591.jsonl'),other=join(dir,'other-591.jsonl'),ms=Date.UTC(2026,1,16,12)
  const id=randomUUID(),createdAt=new Date(ms).toISOString(),title='Numbered archive'
  const tag=randomUUID().slice(0,8),marker5='Slice 05 '+tag,marker45='Slice 45 '+tag
  const line=obj=>JSON.stringify(obj)+'\n'
  const header=(id,timestamp,title)=>line({type:'session',version:3,id,timestamp,cwd:workspace,title,titleSource:'user'})
  const msg=(i,text)=>line({type:'message',id:'message'+i,parentId:null,timestamp:createdAt,
    message:{role:'user',timestamp:ms,content:[{type:'text',text}]}})
  // Sixty actual 1 MiB JSONL regions. Rows are short enough for Rust's 256 KiB
  // row cap and end on region boundaries (the reader never starts mid-record).
  const slotStart='{"type":"fixture","pad":"',slotEnd='"}\n'
  const slot=prefix=>{const a=Buffer.from(prefix+slotStart),z=Buffer.from(slotEnd)
    return Buffer.concat([a,Buffer.alloc(unit/16-a.length-z.length,120),z])}
  const tail=Buffer.concat(Array(15).fill(slot(''))),h=await open(path,'wx'),digest=createHash('sha256')
  try {
    for(let i=0;i<60;i++){
      const prefix=i===0?header(id,createdAt,title)+msg(i,'History overview'):
        i===4?msg(i,marker5):i===44?msg(i,marker45):i===59?msg(i,'History tail'):''
      const block=Buffer.concat([slot(prefix),tail]); await h.writeFile(block);digest.update(block)
    }
  } finally {await h.close()}
  const otherBytes=Buffer.from(header(randomUUID(),new Date(ms-60000).toISOString(),'Other archive')+msg(0,'Other text'))
  await writeFile(other,otherBytes,{flag:'wx'})
  await utimes(path,ms/1000,ms/1000);await utimes(other,ms/1000-60,ms/1000-60)
  const original=await info(path)
  requireThat(original.size===60n*BigInt(unit) && original.mtimeNs===BigInt(ms)*1000000n,'jump-591-fixture-size-time')
  return {workspace,path,other,ms,id,createdAt,title,marker5,marker45,original,
    originalHash:digest.copy().digest('hex'),appendedHash:digest.update('\n').digest('hex'),
    otherHash:createHash('sha256').update(otherBytes).digest('hex')}
}

// Match the pinned Rust reader's token using only our fixture's own metadata.
// Node 22 libuv exposes Windows volume serial, file index and FILETIME birth;
// Unix uses device/inode and ctime sec/nsec. Wire spelling of the path matters.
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

// Observe only after Home, during this single user journey. No invocation,
// replacement response, headers, keys or transport substitution. Positive
// genuine overview/page observations are mandatory (silent fallback is not proof).
export function observe591() {
  const api=window.__TAURI_INTERNALS__, original=window.fetch, sink=window.console, warn=sink?.warn
  if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__proof591Read)return false
  const marker='jump591route', template=api.convertFileSrc(marker,'ipc')
  if(!template.endsWith('/'+marker))return false
  const prefix=template.slice(0,-marker.length), events=[]
  const allowed=new Set(['sample_resource_health','desktop_update_status','plugin:event|listen','plugin:event|unlisten',
    'plugin:app|version','plugin:window|is_focused'])
  let bad=0, fulfilled=0, rejected=0, fallback=0
  // Tauri 2.13.1 ipc-protocol.js emits this fixed warning synchronously before
  // disabling fetch IPC and replaying via Wry postMessage, including JSON parse
  // failures AFTER a fulfilled fetch. Never look at the Error, headers or keys.
  const guardedWarn=function(...args){
    if(args[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')fallback++
    return Reflect.apply(warn,this,args)
  }
  sink.warn=guardedWarn
  if(sink.warn!==guardedWarn)return false
  const add=event=>{if(events.length<18)events.push(event);else bad++}
  document.addEventListener('click',e=>{
    const b=e.target?.closest?.('button')
    for(const [kind,selector] of [['overview','.workspace-continuation-actions button:first-child'],['parts','.transcript-page-launch button'],
      ['refresh','.transcript-header-actions button[title="Reread file"]']]) {
      if(b?.matches(selector)){if(e.isTrusted)add({kind});else bad++;break}
    }
  },true)
  document.addEventListener('submit',e=>{
    if(!e.target?.matches?.('form.transcript-part-jump'))return
    const input=e.target.querySelector('input'),b=e.target.querySelector('button[type=submit]')
    if(!e.isTrusted || !input || !b){bad++;return}
    add({kind:'submit',value:input.value,disabled:b.getAttribute('aria-disabled')})
  },true)
  const observed=function(...args){
    let monitored=false
    try{
      const url=typeof args[0]==='string'?args[0]:args[0]?.url
      if(typeof url==='string' && url.startsWith(prefix)){
        const cmd=decodeURIComponent(url.slice(prefix.length))
        if(cmd==='read_transcript_page'||cmd==='read_session_transcript'){
          monitored=true
          if(args[1]?.method!=='POST'||typeof args[1]?.body!=='string')bad++
          else add({kind:cmd==='read_transcript_page'?'page':'read',args:JSON.parse(args[1].body)})
        } else if(!allowed.has(cmd)) bad++
      }
    } catch {bad++}
    const result=Reflect.apply(original,this,args)
    if(monitored) {
      // Attach only a settlement observer; product receives the identical
      // Promise/Response. No reading, cloning, or replacing native responses.
      if(typeof result?.then!=='function')bad++
      else result.then(()=>{fulfilled++},()=>{rejected++})
    }
    return result
  }
  window.fetch=observed
  window.__proof591Read=()=>({bad,fulfilled,rejected,fallback,
    installed:window.fetch===observed && window.console===sink && sink.warn===guardedWarn,events})
  return window.fetch===observed
}

export function validateTrace591(r,f,count,onWindows,changed=null) {
  requireThat(r?.installed===true && r.bad===0 && r.rejected===0 && r.fallback===0,'jump-591-transport')
  const kinds=['overview','read','parts','page','submit','submit','submit','page','submit','page',
    'submit','page','refresh','read','parts','page','submit','page']
  requireThat(kinds.slice(0,count).join()===r.events.map(e=>e.kind).join() &&
    r.events.length===count && r.fulfilled===r.events.filter(e=>e.kind==='read'||e.kind==='page').length,'jump-591-event-order')
  const same=p=>typeof p==='string' && comparablePath(p,onWindows)===comparablePath(f.path,onWindows)
  for(const j of [1,13])if(j<count)requireThat(same(r.events[j].args?.path),'jump-591-overview-path')
  for(const [j,value,disabled] of [[4,'61','true'],[5,'5','true'],[6,'45','false'],[8,'5','false'],[10,'45','false'],[16,'45','false']]){
    if(j<count)requireThat(r.events[j].value===value && r.events[j].disabled===disabled,'jump-591-submission')
  }
  for(const [j,index] of [[3,null],[7,44],[9,4],[11,44],[15,null],[17,44]]){
    if(j>=count)continue
    const a=r.events[j].args?.request, ident=a?.expectedIdentity
    requireThat(a && same(a.path) && a.path===r.events[3].args.request.path &&
      a.overviewUpdatedAt===f.ms && ident?.id===f.id && ident.createdAt===f.createdAt &&
      comparablePath(ident.cwd,onWindows)===comparablePath(f.workspace,onWindows),'jump-591-request-identity')
    const original=expectedSnapshot591(a.path,f.original,onWindows)
    const snapshot=j===17 && changed?expectedSnapshot591(a.path,changed,onWindows):original
    requireThat((j!==17 || snapshot!==original) && (index===null?a.continuation===null:
      a.continuation?.index===index && a.continuation.snapshot===snapshot),'jump-591-cursor')
  }
}

// From the accepted #589 text-range oracle. No scrolling, focus manipulation
// or alteration of the page: the actual words must already be on screen.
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
