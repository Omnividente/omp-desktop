import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product590 = '64a7bcf81d4041aeec6618f9e6c178bfef83da61'
export const tree590 = '3a0484173ab75997998127b94578960cb1fe7ec2'
export const witness590 = 'dot/proof-590-search-batches-native'
const model = 'fixture/ReasonCase'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function search590Metadata(read, agent) {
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

// Captured before preflight or Desktop startup, not from already rendered Home.
// settings load may tighten ACLs, so do not equate its initial ctime with content.
export async function seedBaseline590(settings, sessionDir) {
  const entries = await readdir(sessionDir, {withFileTypes:true})
  requireThat(entries.length === 45 && entries.every(e => e.isFile() && e.name.endsWith('.jsonl')),
    'search-590-history-fixture')
  const history = new Map()
  for (const {name} of entries) {
    const path = join(sessionDir,name)
    history.set(name,{bytes:await readFile(path),stamp:await fileStamp(path)})
  }
  return {settingsBytes:await readFile(settings),settingsStamp:await fileStamp(settings,false),history}
}

export async function baselineUnchanged590(settings, sessionDir, before) {
  requireThat((await readFile(settings)).equals(before.settingsBytes), 'search-590-settings-changed')
  requireThat(await fileStamp(settings,false) === before.settingsStamp, 'search-590-settings-rewritten')
  const entries = await readdir(sessionDir,{withFileTypes:true})
  const extra = entries.filter(e => !before.history.has(e.name))
  requireThat(entries.length === before.history.size && extra.length === 0,'search-590-history-entries')
  for (const [name, original] of before.history) {
    const path = join(sessionDir,name)
    requireThat(entries.some(e => e.name === name && e.isFile()) &&
      (await readFile(path)).equals(original.bytes) && await fileStamp(path) === original.stamp,
      'search-590-history-changed')
  }
}

export async function search590({host,root,settings,exe,record,fixture,baseline}) {
  const wait = (code,expression) => until('search-590-'+code,()=>host.evaluate(`(${origin}) && ${appTitle} && (${expression})`))
  requireThat(Number.isSafeInteger(host.pid) && host.pid > 0 &&
    host.engine === (windows ? 'WebView2' : 'WebKitGTK'), 'search-590-owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Search590 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Search590.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Search590.Window]::GetForegroundWindow() -ne $h) { [void][Search590.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Search590.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('search-590-foreground')
    }
  }
  await host.resize(1040,710)
  const trigger='.project-dialogue-trigger', input='.project-dialogue input[type=search]'
  const submit='.project-dialogue-form button[type=submit]', more='.project-dialogue-results > button.button.secondary'
  const hit='.project-dialogue-hit'
  const expectedPath = comparablePath(fixture.workspace, windows)
  await wait('fresh-home', `document.hasFocus() && !document.querySelector('.terminal-tab,.xterm') &&
    (${comparablePath})(${q('.workspace-heading .workspace-path span')}?.textContent,${windows})===${JSON.stringify(expectedPath)} &&
    ${q(trigger)}?.disabled===false`)
  const postHomeStamp=await fileStamp(settings)
  const intact=async()=>{
    await baselineUnchanged590(settings,join(root,'sessions'),baseline)
    requireThat(await fileStamp(settings)===postHomeStamp,'search-590-settings-rewritten')
    requireThat(!(await readdir(root)).includes('unexpected-search-pty'),'search-590-terminal')
  }
  await intact()
  await wait('observer',`(${observe590})()`)
  const trace=async eventCount=>{
    const result=await host.evaluate('window.__proof590Read?.()')
    validateTrace590(result,fixture,eventCount,windows)
  }
  await host.click(trigger)
  await wait('dialog',`document.activeElement===${q(input)}`)
  await host.text(fixture.query)
  await wait('typed',`${q(input)}?.value===${JSON.stringify(fixture.query)} && ${q(submit)}?.disabled===false`)
  await delay(400); await trace(1); record('search-590-no-search-while-typing')
  for(const [index,n,total,remaining] of [[0,20,20,20],[1,20,40,5],[2,5,45,0]]) {
    await host.click(index===0 ? submit : more)
    const result='.project-dialogue-results'
    const painted=(css,text,mark=false)=>`(${visibleText590})(${JSON.stringify(css)},${JSON.stringify(text)},${mark})`
    const status=result+' > p[role=status]'
    const text='Sessions submitted so far: '+total+'. Results below are for the latest batch.'
    await wait('batch-'+total,`!document.querySelector('.project-dialogue [role=alert]') &&
      ${painted(status,text)} && ${painted(status,'Searched: '+n+'. Partial: 0. Skipped: 0.')} &&
      ${remaining ? `${painted(more,'Search more ('+remaining+')')} && !${q(hit)} &&
          ${q(result)}.innerText.includes('No matches in the part of history searched.')` :
        `!${q(more)} && document.querySelectorAll('.project-dialogue-hit').length===1 &&
          ${painted(hit+' strong',fixture.target.title)} && ${painted(hit+' small','User: '+fixture.target.message)}`}`)
    await delay(200); await trace(3+2*index)
    record('search-590-explicit-batch-'+total)
  }
  await host.click(hit)
  const mark='.transcript-entry mark.is-current[data-match-index="0"]'
  await wait('opened-target',`!document.querySelector('.project-dialogue,.terminal-tab,.xterm') &&
    ${q('.transcript-search-field input')}?.value===${JSON.stringify(fixture.query)} &&
    ${q('#transcript-title')}?.innerText===${JSON.stringify(fixture.target.title)} &&
    (${visibleText590})(${JSON.stringify(mark)},${JSON.stringify(fixture.query)},true) &&
    ${q(mark)}.closest('article')?.innerText.includes(${JSON.stringify(fixture.target.message)})`)
  await delay(350); await intact(); await trace(9)
  record('search-590-exact-target-read-only')
  return {status:'passed',distinctSessionCounts:[20,20,5],explicitActions:3,knownFiles:45,
    exactScopedTranscriptAndRowDigest:true,observedHighlightedTarget:true,
    interactiveReceiverStarts:0,unexpectedObservedIpc:0,settingsAndHistoryUnchangedSinceSeed:true}
}
async function fileStamp(path, includeCtime = true) {
  const s = await stat(path, { bigint: true })
  return [s.dev,s.ino,s.size,s.mtimeNs,...(includeCtime ? [s.ctimeNs] : [])].join(':')
}

export async function seedSessions590(workspace,dir) {
  const query='batchneedle', tag=randomUUID(), rows=[], day=new Date(2026,1,16,12).getTime()
  for(let i=0;i<45;i++) {
    // All mtimes on the same local afternoon, descending and well apart on NTFS.
    const ms=day-i*60000, timestamp=new Date(ms).toISOString(), id=randomUUID()
    const title='Search fixture '+String(i+1).padStart(2,'0')
    const message=i===44 ? query+' target '+tag : 'Unrelated archived text '+i
    const path=join(dir,`batch-${String(i+1).padStart(2,'0')}.jsonl`)
    const user=(n,text)=>JSON.stringify({type:'message',id:'user'+n,parentId:n===1?null:'user1',timestamp,
      message:{role:'user',timestamp:ms,content:[{type:'text',text}]}})
    const prefix=JSON.stringify({type:'session',version:3,id,cwd:workspace,timestamp,title,titleSource:'user'})+'\n'+user(1,title)+'\n'
    const row=user(2,message)
    await writeFile(path,prefix+row+'\n',{flag:'wx'})
    await utimes(path,new Date(ms),new Date(ms))
    requireThat(Number((await stat(path,{bigint:true})).mtimeNs/1000000n)===ms,'search-590-fixture-time')
    rows.push({path,id,title,message,timestamp,anchor:{byteOffset:String(Buffer.byteLength(prefix)),
      rowSha256:createHash('sha256').update(row).digest('hex')}})
  }
  return {workspace,query,rows,target:rows[44]}
}

// Observe only after Home, during this single user journey. No invocation,
// replacement response, headers, keys or transport substitution. Positive
// genuine search/open observations are mandatory (silent fallback is not proof).
export function observe590() {
  const api=window.__TAURI_INTERNALS__, original=window.fetch, sink=window.console, warn=sink?.warn
  if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__proof590Read)return false
  const marker='batch590route', template=api.convertFileSrc(marker,'ipc')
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
  const add=event=>{if(events.length<15)events.push(event);else bad++}
  document.addEventListener('click',e=>{
    const b=e.target?.closest?.('button')
    for(const [kind,selector] of [['open','.project-dialogue-trigger'],['first','.project-dialogue-form button[type=submit]'],
      ['more','.project-dialogue-results > button.button.secondary'],['hit','.project-dialogue-hit']]) {
      if(b?.matches(selector)){if(e.isTrusted)add({kind});else bad++;break}
    }
  },true)
  const observed=function(...args){
    let monitored=false
    try{
      const url=typeof args[0]==='string'?args[0]:args[0]?.url
      if(typeof url==='string' && url.startsWith(prefix)){
        const cmd=decodeURIComponent(url.slice(prefix.length))
        if(cmd==='search_project_dialogue'||cmd==='read_session_transcript'){
          monitored=true
          if(args[1]?.method!=='POST'||typeof args[1]?.body!=='string')bad++
          else add({kind:cmd==='search_project_dialogue'?'search':'read',args:JSON.parse(args[1].body)})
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
  window.__proof590Read=()=>({bad,fulfilled,rejected,fallback,
    installed:window.fetch===observed && window.console===sink && sink.warn===guardedWarn,events})
  return window.fetch===observed
}

export function validateTrace590(state,fixture,count,onWindows) {
  const expected=['open','first','search','more','search','more','search','hit','read']
  const rows=state?.events
  requireThat(state?.installed===true && state.fallback===0 && state.rejected===0,'search-590-transport')
  requireThat(state.fulfilled===[1,3,5,7,9].indexOf(count),'search-590-delivery')
  requireThat(state.bad===0 && Array.isArray(rows) && rows.length===count &&
    [1,3,5,7,9].includes(count) && rows.every((r,i)=>r?.kind===expected[i]),'search-590-action-order')
  const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&comparablePath(a,onWindows)===comparablePath(b,onWindows)
  for(const [ix,start,n] of [[2,0,20],[4,20,20],[6,40,5]]){
    if(count<=ix)continue
    const a=rows[ix].args
    requireThat(a?.query===fixture.query && same(a.workspacePath,fixture.workspace) &&
      Array.isArray(a.candidates) && a.candidates.length===n && a.candidates.every((c,j)=>
        c?.sessionId===fixture.rows[start+j].id && same(c.path,fixture.rows[start+j].path)),'search-590-candidates')
  }
  if(count===9){
    const t=fixture.target,a=rows[8].args,s=a?.projectDialogueScope
    requireThat(s?.sessionId===t.id && s.createdAt===t.timestamp && same(a.path,t.path) &&
      same(s.cwd,fixture.workspace) && same(s.workspacePath,fixture.workspace) &&
      a.dialogueAnchor?.byteOffset===t.anchor.byteOffset && a.dialogueAnchor.rowSha256===t.anchor.rowSha256,'search-590-anchor')
  }
}

// From the accepted #589 text-range oracle. No scrolling, focus manipulation
// or alteration of the page: the actual words must already be on screen.
export function visibleText590(selector, expected, highlight=false) {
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
      // In native inline <mark>, a point near the right border can legitimately
      // hit the following PRE text node. Test the center of every printed
      // character, rather than a blank edge of an aggregate text rectangle.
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
  if(highlight){
    const css=getComputedStyle(el)
    if(!el.matches('mark.is-current') || !opaque(css.backgroundColor) ||
      css.backgroundColor===css.color ||
      css.backgroundColor===css.getPropertyValue('-webkit-text-fill-color').trim())return false
  }
  return show(el)
}
