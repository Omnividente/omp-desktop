import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product593='c2e5c1e9c9a800a8b66f6eea9ead67697070685f',tree593='3d2283ba92ae462d4116b2631953bd15b120312e'
export const witness593='dot/proof-593-settings-model-clock-native'
const q=s=>'document.querySelector('+JSON.stringify(s)+')',literal=s=>"'"+s.replaceAll("'","''")+"'"
const check=(v,code)=>requireThat(v,'clock-593-'+code)
const origin=windows?"location.origin==='http://tauri.localhost'":"location.protocol==='tauri:' && location.hostname==='localhost'"
const title="(document.title==='OMP Desktop'||document.title.endsWith(' — OMP Desktop'))"
const roles={default:'fixture/clock',smol:'fixture/needle',slow:'fixture/clock',plan:'fixture/needle'}

export async function seedCatalog593(root){
  const models=[['clock','Clock Initial'],['needle','Needle Only'],...Array.from({length:24},(_,i)=>['extra'+i,'Extra '+i])]
    .map(([id,name])=>({id,name,provider:'fixture',kind:'chat',reasoning:true,thinking:['medium','high']}))
  const next=models.map(m=>m.id==='clock'?{...m,name:'Clock Renewed'}:m)
  const anchor=Date.now(),observedAt=anchor-555000,resetAt=anchor+65000
  const usage={generatedAt:observedAt,reports:[{provider:'fixture',fetchedAt:observedAt,
    limits:[{id:'slot',label:'Fixture quota',status:'ok',amount:{usedFraction:0.42},window:{label:'5h',resetsAt:resetAt}}]}]}
  for(const [name,bytes] of [['initial',JSON.stringify({models})],['next',JSON.stringify({models:next})],
    ['usage',JSON.stringify(usage)]]){
    await writeFile(join(root,'clock593-'+name+'.json'),bytes,{flag:'wx'})
  }
  return {count:models.length,observedAt,resetAt}
}
export function clock593Metadata(read,agent){
  const norm=s=>windows?normalize(s).toLowerCase():normalize(s)
  const catalog=s=>{const ms=JSON.parse(s).models;return ms.length===26 && ms[0].name==='Clock Initial' && ms[1].id==='needle' && ms.every(m=>m.kind==='chat'&&m.provider==='fixture')}
  const checks=[
    ['version',['--version'],s=>s==='19.8.11'],['agentPath',['config','path'],s=>isAbsolute(s)&&norm(s)===norm(agent)],
    ['configJson',['config','list','--json'],s=>Object.entries(roles).every(([k,v])=>JSON.parse(s).modelRoles[k]===v)],
    ['configText',['config','list'],s=>s==='modelRoles = fixture/clock'],
    ['catalogList',['models','--json','--kind','all'],catalog],['catalogRefresh',['models','refresh','--json','--kind','all'],catalog],
    ['usage',['usage','--json'],s=>{const u=JSON.parse(s);return u.reports[0].limits[0].window.resetsAt-u.generatedAt===620000}],
    ['usageInvalidate',['usage','invalidate'],s=>s==='Fixture usage invalidated'],
    ['update',['update','--check'],s=>s==='Fixture updates disabled']]
  return Object.fromEntries(checks.map(([k,args,verify])=>{try{return [k,verify(read(args).trim())?'ok':'invalid']}catch{return [k,'failed']}}))
}
const stamp=(s,c)=>[s.dev,s.ino,s.size,s.mtimeNs,...(c?[s.ctimeNs]:[])].join(':')
const stat=p=>lstat(p,{bigint:true})
async function capture(p,c){const s=await stat(p);check(s.isFile(),'regular-file');return {s:stamp(s,c),bytes:await readFile(p)}}
export async function seedBaseline593(settings,dir){
  const names=(await readdir(dir)).sort();check(names.length===2 && names.every(n=>n.endsWith('.jsonl')),'history-names')
  return {settings:await capture(settings,false),history:await Promise.all(names.map(async n=>[n,await capture(join(dir,n),true)]))}
}
export async function intact593(root,settings,b,home=null){
  const dir=join(root,'sessions'),names=(await readdir(dir)).sort()
  check(names.join()===b.history.map(x=>x[0]).join(),'history-names')
  const same=async(p,x,c)=>{const a=await capture(p,c);return x.s===a.s&&x.bytes.equals(a.bytes)}
  for(const [n,x] of b.history)check(await same(join(dir,n),x,true),'history-changed')
  check(await same(settings,b.settings,false) && (!home||stamp(await stat(settings),true)===home),'settings-changed')
  check(!(await readdir(root)).includes('unexpected-clock-pty') && !(await readdir(join(root,'agent'))).length,'profile-or-terminal')
}

// Pass through exactly the original fetch and Promise. No IPC calls, request bodies,
// response reads, keys or transport substitution. Only fixed public method names.
export function observe593(){
  const api=window.__TAURI_INTERNALS__,original=window.fetch,sink=window.console,warn=sink?.warn
  if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__clock593Read)return false
  const tag='clock593route',base=api.convertFileSrc(tag,'ipc');if(!base.endsWith('/'+tag))return false
  const prefix=base.slice(0,-tag.length),events=[],frames=[]
  const allowed=new Set(['sample_resource_health','desktop_update_status','plugin:event|listen','plugin:event|unlisten','plugin:app|version','plugin:window|is_focused'])
  let bad=0,fulfilled=0,rejected=0,fallback=0,clickAt=0,requestAt=0,watched=null,focusLost=0
  const add=kind=>{if(events.length<8)events.push(kind);else bad++}
  const guard=function(...args){if(args[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')fallback++
    return Reflect.apply(warn,this,args)}
  sink.warn=guard;if(sink.warn!==guard)return false
  document.addEventListener('click',e=>{
    const b=e.target?.closest?.('button')
    if(b?.matches('.runtime-card button')){if(!e.isTrusted||b.disabled)bad++;else{clickAt=Date.now();add('click')}}
    if(b?.matches('#settings-tab-providers')){
      if(!e.isTrusted||frames.length>=2){bad++;return}
      requestAnimationFrame(()=>{const n=document.querySelector('.provider-account-freshness')
        frames.push({label:n?.querySelector('span')?.textContent??'',stale:n?.classList.contains('is-stale')??false})})
    }
  },true)
  document.addEventListener('focusout',e=>{if(watched && e.target===watched.option)focusLost++},true)
  window.__clock593Watch=(on)=>{
    if(!on){watched=null;return true}
    const option=document.activeElement,input=document.querySelector('.model-picker-search input')
    if(!option?.matches('.model-picker-option')||!input)return false
    watched={option,input};return true
  }
  const obs=function(...args){
    let track=false
    try{const u=typeof args[0]==='string'?args[0]:args[0]?.url
      if(typeof u==='string'&&u.startsWith(prefix)){const cmd=decodeURIComponent(u.slice(prefix.length))
        if(cmd==='refresh_omp_config'){if(args[1]?.method!=='POST')bad++;track=true;requestAt=Date.now();add('refresh')}
        else if(!allowed.has(cmd))bad++
      }
    }catch{bad++}
    const p=Reflect.apply(original,this,args)
    if(track){if(typeof p?.then!=='function')bad++;else p.then(()=>{fulfilled++},()=>{rejected++})}
    return p
  }
  window.fetch=obs
  window.__clock593Read=()=>({installed:window.fetch===obs&&sink.warn===guard,bad,fulfilled,rejected,fallback,events,frames,focusLost,
    idle:!!watched && watched.option===document.activeElement && watched.input===document.querySelector('.model-picker-search input') &&
      watched.input.value==='needle' && watched.option.querySelector('small')?.textContent==='fixture/needle' &&
      watched.option.parentElement?.getAttribute('aria-activedescendant')===watched.option.id,
    clickAt,requestAt})
  return window.fetch===obs
}
export function trace593(r,refreshed){
  check(r?.installed&&r.bad===0&&r.fallback===0&&r.rejected===0,'transport')
  check(r.focusLost===0,'lost-focus')
  check(Array.isArray(r.events) && r.events.join() === (refreshed?'click,refresh':'') && r.fulfilled===(refreshed?1:0),'operation-count')
}

// The first observable completed state is timestamped in the WebView, not at a
// later driver poll. Browser wall time is independently bracketed by the host.
function watchClock593(selector,quota){
  const n=document.querySelector(selector);if(!n||window.__clock593Sample)return false
  let firstDone=null
  const done=()=>quota?n.innerText.endsWith(' · in now'):!n.disabled&&n.innerText==='Refresh models and status'
  const note=()=>{if(firstDone===null&&done())firstDone=Date.now()}
  const observer=new MutationObserver(note)
  observer.observe(n,{characterData:true,childList:true,subtree:true,attributes:true,attributeFilter:['disabled']})
  note()
  window.__clock593Sample=(ink,stop)=>{
    if(stop){observer.disconnect();delete window.__clock593Sample;return true}
    const text=n.innerText,match=(quota?/ · in ([1-9]\d?)s$/:/^Refresh models and status · ([1-9]\d?)s$/).exec(text)
    return {at:Date.now(),firstDone,done:done(),disabled:n.disabled===true,seconds:match?Number(match[1]):null,
      painted:n===document.querySelector(selector)&&ink(selector,text,!quota&&n.disabled)}
  }
  return true
}
export function clockSample593(s,before,after,previous,lo,hi,tag){
  const ok=(v,why)=>check(v,tag+'-'+why)
  ok(after>=before&&after-before<=900&&(!previous||(before>=previous&&before-previous<=1100))&&
    s.at>=before-25&&s.at<=after+25,'sampling-inconclusive')
  ok(s.painted,'not-visible')
  if(s.firstDone!==null)ok(s.firstDone>=lo&&s.firstDone<=s.at+1,'early')
  ok(s.at<=hi+2100,'late')
  if(s.done){ok(s.firstDone!==null&&s.firstDone<=hi+1800,'late');return true}
  if(tag==='cooldown')ok(s.disabled===true,'pending-enabled')
  // The text uses ceil and the displayed 'now' advances once per second.
  const min=Math.max(1,Math.ceil((lo-s.at)/1000)),max=Math.ceil((hi+1250-s.at)/1000)
  ok(Number.isInteger(s.seconds)&&s.seconds>=min&&s.seconds<=max,'seconds')
  return false
}
async function boundedClock593(host,selector,quota,lo,hi,tag){
  check(Number.isSafeInteger(lo)&&Number.isSafeInteger(hi)&&hi>=lo&&hi-lo<=300,tag+'-anchor-inconclusive')
  check(await host.evaluate('('+watchClock593+')('+JSON.stringify(selector)+','+quota+')'),tag+'-watch')
  let previous=0,near=false,firstDone
  for(;;){
    const before=Date.now(),s=await host.evaluate('window.__clock593Sample('+visibleText593+',false)'),after=Date.now()
    const done=clockSample593(s,before,after,previous,lo,hi,tag)
    if(!previous)check(!done&&s.at<lo-3000,tag+'-initial-window-inconclusive')
    if(!done&&s.at<lo&&s.at>=lo-1500)near=true
    if(done){check(near,tag+'-edge-inconclusive');firstDone=s.firstDone;break}
    previous=after;await delay(200)
  }
  check(await host.evaluate('window.__clock593Sample(null,true)'),tag+'-disconnect')
  return firstDone
}

export async function clock593({host,root,settings,exe,record,fixture,baseline}){
  check(Number.isSafeInteger(host.pid)&&host.pid>0&&host.engine===(windows?'WebView2':'WebKitGTK'),'owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Clock593 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Clock593.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { [void][Clock593.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('clock-593-foreground')
    }
  }
  await host.resize(1320,900)
  const wait=(tag,e,ms=15000)=>until('clock-593-'+tag,()=>host.evaluate(`(${origin}) && ${title} && !!(${e})`),ms)
  const view=async s=>{await wait('scroll-target',`!!${q(s)}`);await host.evaluate(`(${q(s)}.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}),true)`)}
  const paint=(s,expected,dim=false)=>`(${visibleText593})(${JSON.stringify(s)},${expected},${dim})`
  const visible=(s,expected,dim=false)=>paint(s,JSON.stringify(expected),dim)
  const models='#settings-tab-models',providers='#settings-tab-providers',role='.role-row[data-role="default"]',trigger=role+' .model-picker-trigger',
    name=trigger+' strong',sel=trigger+' small',input=role+' .model-picker-search input',opt=role+' .model-picker-option',label=opt+' small',
    fresh='.provider-account-freshness > span',ts='.provider-account-freshness time',limit='.provider-account-limit > small',
    btn='.runtime-card button',feedback='.settings-model-refresh-feedback',save='.settings-actions button.primary'
  const noPty="!document.querySelector('.terminal-tab,.xterm')",read=()=>host.evaluate('window.__clock593Read()')
  await wait('ready',`document.hasFocus()&&${noPty}&&!!${q('.topbar-settings')}`)
  const home=stamp(await stat(settings),true);await intact593(root,settings,baseline,home)
  await host.click('.topbar-settings');await host.click(models);await view(name)
  await wait('initial',`${visible(name,'Clock Initial')} && ${visible(sel,'fixture/clock')} && ${q(save)}?.disabled`)
  await wait('install',`(${observe593})()`)
  await host.click(providers);await view(fresh)
  await wait('fresh',`${visible(fresh,'Status refreshed')} && window.__clock593Read().frames.length===1`)
  const observed=Date.parse(await host.evaluate(`${q(ts)}.getAttribute('datetime')`))
  check(observed===fixture.observedAt&&Date.now()-observed>=554000 && Date.now()-observed<600000,'usage-time')
  await host.click(models);await view(trigger);await host.click(trigger)
  await wait('catalog',`document.activeElement===${q(input)} && document.querySelectorAll(${JSON.stringify(opt)}).length===${fixture.count}`)
  await host.text('needle');await wait('filter',`${q(input)}?.value==='needle' && document.querySelectorAll(${JSON.stringify(opt)}).length===1`)
  await host.key('ArrowDown');await wait('focus',`document.activeElement===${q(opt)}&&${visible(label,'fixture/needle')}&&${visible(opt+' strong','Needle Only')}`)
  await wait('watch','window.__clock593Watch(true)')
  const start=Date.now(),end=observed+600350
  check(end-start>=2200&&end-start<=50000,'idle-window')
  do{const t=await read();trace593(t,false);check(t.idle,'idle-focus');await delay(400)}while(Date.now()<end)
  await wait('still-focused',`window.__clock593Read().idle && ${visible(label,'fixture/needle')}`)
  await wait('unwatch','window.__clock593Watch(false)')
  await host.key('Escape');await wait('unchanged',`document.activeElement===${q(trigger)} && !${q(input)} && ${q(sel)}?.textContent==='fixture/clock' && ${q(save)}?.disabled`)
  record('clock-593-filtered-model-kept-focus-while-idle')
  await host.click(providers);await view(fresh);await wait('stale',visible(fresh,'Status is stale'))
  const t=await read();trace593(t,false)
  check(t.frames.length===2 && t.frames[0].label==='Status refreshed' && !t.frames[0].stale &&
    t.frames[1].label==='Status is stale' && t.frames[1].stale,'first-provider-frame')
  await host.click('.provider-account summary');await view(limit)
  await wait('quota',`${q('.provider-account-meter')}?.getAttribute('aria-valuenow')==='42'`)
  const quotaDone=await boundedClock593(host,limit,true,fixture.resetAt,fixture.resetAt,'quota')
  trace593(await read(),false);record('clock-593-provider-clock-fresh-stale-and-reset')
  await host.click(models);await view(btn)
  await wait('refresh-ready',`!${q(btn)}.disabled && ${visible(btn,'Refresh models and status')} && ${q(name)}?.innerText==='Clock Initial'`)
  // Only metadata owned by the synthetic receiver changes. Rust must deliver
  // a new catalog on the user's actual refresh for this name to be rendered.
  await writeFile(join(root,'clock593-explicit'),'1',{flag:'wx'});await host.click(btn)
  const text=q(btn)+'.innerText',remaining=()=>host.evaluate(`Number(/ · (\\d+)s$/.exec(${text})?.[1]??NaN)`)
  await wait('cooldown',`${q(btn)}.disabled && / · (?:2[4-9]|30)s$/.test(${text}) && ${paint(btn,text,true)} && ${q(name)}?.innerText==='Clock Renewed'`)
  const first=await remaining();check(Number.isInteger(first)&&first>=24&&first<=30,'cooldown-start')
  await wait('countdown',`${q(btn)}.disabled && Number(/ · (\\d+)s$/.exec(${text})?.[1])<${first} && ${paint(btn,text,true)}`)
  const requested=await read();trace593(requested,true)
  // Product records requestedAt synchronously between capture-click and the Rust fetch.
  const cooldownDone=await boundedClock593(host,btn,false,requested.clickAt+30000,requested.requestAt+30000,'cooldown')
  trace593(await read(),true)
  await view(feedback);await wait('confirmed',visible(feedback,'Model list refreshed'));await view(name)
  await wait('renewed',`${visible(name,'Clock Renewed')} && ${visible(sel,'fixture/clock')} && ${q(save)}.disabled`)
  await delay(1200);trace593(await read(),true);await host.click('.settings-actions button.secondary')
  await wait('home',`!${q('.workspace-settings')} && !!${q('.topbar-settings')} && ${noPty}`)
  await delay(500);trace593(await read(),true);await intact593(root,settings,baseline,home)
  record('clock-593-one-actual-refresh-cooldown-and-close')
  return {status:'passed',catalogSize:fixture.count,filteredSelector:'fixture/needle',focusedOptionStayedMounted:true,
    firstFrameAfterReturnStale:true,observedQuotaReset:true,trustedRefreshes:1,acceptedRefreshIpc:1,
    quotaResetAfterDeadlineMs:quotaDone-fixture.resetAt,cooldownAfterClickMs:cooldownDone-requested.clickAt,
    observedCooldownDecrement:true,observedCooldownExpiry:true,changedSyntheticCatalogRendered:true,
    settingsHistoryUnchanged:true,unexpectedConfigSaveOrTerminalIpc:0,realProvider:false,nativePerformanceMeasurement:false}
}
// From the accepted #589 text-range oracle. No scrolling, focus manipulation
// or alteration of the page: the actual words must already be on screen.
export function visibleText593(selector, expected, dimmed=false) {
  if (!document.hasFocus() || document.fonts.status !== 'loaded') return false
  const hits=[...document.querySelectorAll(selector)].filter(n=>n.innerText===expected)
  if(hits.length!==1 || (!!hits[0].disabled && !dimmed))return false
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
        if (css.visibility !== 'visible' || (Number(css.opacity) !== 1 && !(dimmed && ancestor===el && el.disabled && Number(css.opacity)===0.48)) || css.display === 'none' || css.filter !== 'none') return false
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
