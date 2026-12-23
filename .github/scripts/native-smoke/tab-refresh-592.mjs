import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { lstat, mkdir, open, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product592 = '489efb0317de8292f1c50e22326c20b077cd570e'
export const tree592 = 'ba61c737f9ca64c4ad5b63831b974b00ff17ef47'
export const witness592 = 'dot/proof-592-tab-refresh-win-r4'
const model = 'fixture/ReasonCase'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function refresh592Metadata(read, agent) {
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

async function ownedReceiverPids(desktopPid, receiver) {
  if (windows) {
    const output = ps(`$rows=@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${desktopPid}' |
      Where-Object { $_.ExecutablePath -ieq ${literal(receiver)} });
      $rows | ForEach-Object { $_.ProcessId }`)
    return output ? output.split(/\s+/).map(Number) : []
  }
  const tasks = `/proc/${desktopPid}/task`
  const pids = new Set()
  for (const tid of await readdir(tasks)) {
    if (!/^\d+$/.test(tid)) continue
    const children = await readFile(join(tasks, tid, 'children'), 'utf8')
      .catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    for (const pid of children.trim().split(/\s+/)) {
      if (/^[1-9]\d*$/.test(pid) && await realpath(`/proc/${pid}/exe`).catch(() => null) === receiver) pids.add(Number(pid))
    }
  }
  return [...pids]
}
const info=path=>lstat(path,{bigint:true})
const stamp=(s,c=true)=>[s.dev,s.ino,s.size,s.mtimeNs,...(c?[s.ctimeNs]:[])].join(':')
const fileStamp=async(path,c=true)=>stamp(await info(path),c)
const check=(condition,code)=>requireThat(condition,'refresh-592-'+code)

export async function seedRefresh592(workspace,dir,settings,receiver) {
  const second=join(dirname(workspace),'workbench');await mkdir(second)
  const cfg={ompExecutable:receiver,sessionRoot:dir,recentWorkspaces:[workspace,second],favoriteWorkspaces:[],
    lastWorkspace:workspace,workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},
    primaryProviderPins:[],proxyProviders:[],railMode:'expanded',desktopTheme:'dark',desktopUpdatePrereleases:false,
    completedAnswersExpandFill:false,language:'en',appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
    appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',
    terminalFontSize:14,providerEnvKeys:[]}
  const cfgBytes=Buffer.from(JSON.stringify(cfg,null,2))
  await writeFile(settings,cfgBytes,{flag:'wx'})
  const rows=[],shared=randomUUID(),day=Date.UTC(2026,1,16,12)
  for(const [i,key] of ['a1','a2','b1','b2','other'].entries()){
    const cwd=i<2?workspace:second,id=i===0||i===2?shared:randomUUID(),ms=day-i*60000,ts=new Date(ms).toISOString()
    const old=key.toUpperCase(),next=i===4?old:'R'+(i+1),path=join(dir,key+'.jsonl')
    const bytes=title=>Buffer.from(JSON.stringify({type:'session',version:3,id,timestamp:ts,cwd,title,titleSource:'user'})+'\n'+
      JSON.stringify({type:'message',id:'msg-'+key,parentId:null,timestamp:ts,message:{role:'user',timestamp:ms,
        content:[{type:'text',text:old}]}})+'\n')
    const before=bytes(old),after=bytes(next);await writeFile(path,before,{flag:'wx'})
    await utimes(path,ms/1000,ms/1000)
    rows.push({key,id,cwd,path,old,next,ms,before,after,stamp:await fileStamp(path)})
  }
  return {workspace,second,dir,settings,cfg,cfgBytes,settingsSeed:await fileStamp(settings,false),rows}
}
export async function files592(f,n,changed=false){
  const ds=await readdir(f.dir,{withFileTypes:true}),leases=f.rows.slice(0,n).map(x=>x.key+'.jsonl.omp-desktop.lock')
  const expected=[...f.rows.map(x=>x.key+'.jsonl'),...leases].sort()
  check(ds.every(e=>e.isFile()) && equal(ds.map(e=>e.name).sort(),expected),'history-entries')
  for(const r of f.rows){
    check((await readFile(r.path)).equals(changed?r.after:r.before) &&
      await fileStamp(r.path)===(changed&&r.changedStamp?r.changedStamp:r.stamp),'history-changed')
  }
  // An active Windows lock may deny reading it. Never read or log owner tokens.
  return Promise.all(leases.map(name=>fileStamp(join(f.dir,name))))
}
export async function mutate592(f){
  for(const r of f.rows.slice(0,4)){
    check((await info(r.path)).isFile() && await fileStamp(r.path)===r.stamp &&
      (await readFile(r.path)).equals(r.before),'mutation-precondition')
    const field=Buffer.from('"title":"'+r.old+'"'),at=r.before.indexOf(field)+9
    check(at>=9 && r.before.subarray(at,at+2).toString()===r.old && r.before.length===r.after.length,'mutation-field')
    const original=await info(r.path),h=await open(r.path,'r+')
    try{
      check(stamp(await h.stat({bigint:true}))===r.stamp,'mutation-identity')
      check((await h.write(Buffer.from(r.next),0,2,at)).bytesWritten===2,'mutation-write')
    }finally{await h.close()}
    await utimes(r.path,r.ms/1000+3600,r.ms/1000+3600)
    const now=await info(r.path);r.changedStamp=stamp(now)
    check(now.isFile() && now.dev===original.dev && now.ino===original.ino && now.size===original.size &&
      now.mtimeNs===BigInt(r.ms+3600000)*1000000n && (await readFile(r.path)).equals(r.after),'mutation-bytes')
  }
}
async function receiptSet592(root,desktopPid,receiver,expected){
  const fs=(await readdir(root,{withFileTypes:true})).filter(e=>e.name.startsWith('refresh-592-terminal-'))
  check(fs.length<=expected.length && fs.every(e=>e.isFile()),'receipts')
  if(fs.length!==expected.length)return false
  const pids=new Map()
  for(const e of fs){
    const body=await readFile(join(root,e.name),'utf8')
    if(!body.endsWith('\n'))return false
    const id=/^refresh-592-terminal-([1-9]\d*)-\d+$/.exec(e.name),row=/^([1-9]\d*) (a1|a2|b1|b2)\r?\n$/.exec(body)
    check(id && Number(id[1])===desktopPid && row && expected.includes(row[2]) && !pids.has(row[2]),'owned-resume')
    pids.set(row[2],Number(row[1]))
  }
  const actual=await ownedReceiverPids(desktopPid,receiver)
  return actual.length===pids.size && new Set(pids.values()).size===pids.size &&
    [...pids.values()].every(pid=>actual.includes(pid)) && Object.fromEntries(pids)
}
// CDP asks for a by-value result. Never return a React-owned DOM element.
export function ready592(){
  const q=selector=>document.querySelector(selector)
  return document.hasFocus() && !q('.terminal-tab') && q('button[title="Refresh list"]')?.disabled===false &&
    !!q('.project-item[aria-label^="workbench,"]') && !!q('.session-select[aria-label="A1"]')
}
export async function refresh592({host,root,settings,exe,receiver,record,fixture,bindOwned}) {
  // Only fixed operation labels leave this Node process; never attach arguments.
  const call=(phase,method,...args)=>{host.proofPhase=phase;return host[method](...args)}
  const wait = (code,expression) => until('refresh-592-'+code,()=>call(code,'evaluate',`(${origin}) && ${appTitle} && (${expression})`))
  requireThat(Number.isSafeInteger(host.pid) && host.pid > 0 &&
    host.engine === (windows ? 'WebView2' : 'WebKitGTK'), 'refresh-592-owned-host')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Refresh592 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Refresh592.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Refresh592.Window]::GetForegroundWindow() -ne $h) { [void][Refresh592.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Refresh592.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('refresh-592-foreground')
    }
  }
  await call('resize','resize',1400,880)
  const f=fixture,rows=f.rows.slice(0,4),refresh='button[title="Refresh list"]',label='.terminal-tab-label'
  const card='.terminal-tab-label-trigger',input='.terminal-tab-label-form input'
  const paint=(css,text)=>`(${visibleText592})(${JSON.stringify(css)},${JSON.stringify(text)})`
  const labels=async(expected,active)=>wait('labels',`document.querySelectorAll('.terminal-tab').length===${expected.length} &&
    [...document.querySelectorAll('.terminal-tab')].findIndex(x=>x.classList.contains('is-active'))===${active} &&
    ${expected.map(t=>paint(label,t)).join(' && ')||'true'} &&
    JSON.stringify([...document.querySelectorAll('${label}')].map(n=>n.innerText))===${JSON.stringify(JSON.stringify(expected))}`)
  const pane=i=>wait('active-pane',`window.__proof592Pane(${i})`)
  const readTrace=()=>call('trace','evaluate','window.__proof592Read()')
  const selectedOnly=value=>equal(value,{...f.cfg,lastWorkspace:value?.lastWorkspace}) &&
    comparablePath(value?.lastWorkspace,windows)===comparablePath(f.second,windows)
  const pre=async()=>check(await fileStamp(settings,false)===f.settingsSeed && (await readFile(settings)).equals(f.cfgBytes),'seed-settings')
  await wait('ready',`(${ready592})()`)
  await pre();await files592(f,0)
  await wait('observer',`(${observe592})()`)
  let owners
  for(const [i,r] of rows.entries()){
    if(i===2){
      await pre()
      await call('select-workbench','click','.project-item[aria-label^="workbench,"]')
      await wait('second-project',`!!${q('.session-select[aria-label="B1"]')}`)
      await until('refresh-592-selection-saved',async()=>selectedOnly(JSON.parse(await readFile(settings,'utf8'))))
    }
    const sel='.session-item:has(.session-select[aria-label="'+r.old+'"]) button[title="Resume session"]'
    await wait('resume-ready',`${q(sel)}?.disabled===false`);await call('resume-'+(i+1),'click',sel)
    owners=await until('refresh-592-owned-processes',()=>receiptSet592(root,host.pid,receiver,rows.slice(0,i+1).map(x=>x.key)))
    await labels(rows.slice(0,i+1).map(r=>r.old),i)
    await wait('active-process',`${paint('.terminal-meta > span','PID '+owners[r.key])} && document.querySelectorAll('.terminal-pane').length===${i+1}`)
  }
  await call('edit-name','click',card);await wait('name-focus',`document.activeElement===${q(input)}`)
  await call('type-name','text','mine');await wait('name-typed',`${q(input)}?.value==='mine'`)
  await call('save-name','click','.terminal-tab-label-form button[type=submit]')
  const old=rows.map((r,i)=>i===3?'mine':r.old),next=rows.map((r,i)=>i===3?'mine':r.next)
  await labels(old,3);await delay(600)
  const state=await readTrace(),norm=p=>comparablePath(p,windows)
  check(state.installed && state.bad===0 && state.fallback===0 && state.rejected===0 && state.pending===0 &&
    equal(state.starts.map(([cwd,path])=>[norm(cwd),norm(path)]),rows.map(r=>[norm(r.cwd),norm(r.path)])) &&
    equal(state.saves.map(norm),[norm(f.second)]),'setup-operations')
  const before=await readFile(settings),settingsStamp=await fileStamp(settings)
  check((await info(settings)).isFile() && selectedOnly(JSON.parse(before)),'setup-settings')
  const leases=await files592(f,4)
  await bindOwned(1,owners)
  check(await call('arm','evaluate','window.__proof592Arm()'),'arm')
  await pane(3);await mutate592(f);await delay(450);await labels(old,3);await pane(3)
  const beforeClick=await readTrace()
  check(beforeClick.installed && beforeClick.same && beforeClick.events.length===0 &&
    beforeClick.bad===0 && beforeClick.pending===0 && beforeClick.fallback===0,'no-background-refresh')
  record('refresh-592-four-owned-resumes-and-one-local-name')
  await call('refresh','click',refresh)
  await labels(next,3);await pane(3)
  await wait('active-title',`document.title===${JSON.stringify(rows[3].next+' — OMP Desktop')} && ${paint('.terminal-meta > span','PID '+owners.b2)}`)
  await delay(450);check592(await readTrace(),rows,false,windows)
  const intact=async()=>{
    check((await readFile(settings)).equals(before) && await fileStamp(settings)===settingsStamp,'settings-rewritten')
    check(equal(await files592(f,4,true),leases),'lease-changed')
    check(equal(await receiptSet592(root,host.pid,receiver,rows.map(r=>r.key)),owners),'process-changed')
  }
  await intact();record('refresh-592-one-bootstrap-labels-order-active-stable')
  await call('inspect-name','click',card);await wait('custom-retained',`${paint('.terminal-tab-label-original','Automatic name: '+rows[3].next)} && ${q(input)}?.value==='mine'`)
  await call('close-name','key','Escape');await wait('name-closed',`!${q(input)}`)
  check592(await readTrace(),rows,false,windows)
  check(await call('bind','evaluate','window.__proof592Bind()'),'binding-phase')
  // Only here, after the measured no-read/no-write refresh, deliberately focus
  // each tab. Its normal Completed Answers read identifies its still-bound file.
  for(const [i,r] of rows.entries()){
    await call('focus-'+(i+1),'click','.terminal-tab:nth-child('+(i+1)+') > button:first-child')
    await labels(next,i);await pane(i);await wait('pid',`${paint('.terminal-meta > span','PID '+owners[r.key])}`)
    await wait('bound-read',`window.__proof592Read().fulfilled>=${i+2}`)
    check592(await readTrace(),rows,true,windows,i+1)
  }
  await delay(350);await intact();check592(await readTrace(),rows,true,windows)
  await bindOwned(2,owners)
  record('refresh-592-each-original-pid-and-file-after-refresh')
  return {status:'passed',projects:2,ownedResumes:4,duplicateIdAcrossProjects:true,manualWorkingLabelPreserved:true,
    trustedRefreshes:1,realCatalogRequests:1,extraTranscriptOrTerminalIpcDuringRefresh:0,
    sameOrderedTabsAndPanes:true,originalActiveConsoleHitTested:true,activeRetained:true,allOriginalPidsAndFileBindings:true,
    explicitSetupWorkspaceSelectionWrites:1,historyHeaderEditsByHarness:4,unchangedSettingsSinceSetup:true,
    untouchedOtherHistoryAndNoUnexpectedFileChanges:true,taskbarFaultInjection:false}
}
// Observe only transport settlement and the required fields of our synthetic
// outgoing requests. No native calls made, no headers, keys or responses read.
export function observe592(){
  const api=window.__TAURI_INTERNALS__,original=window.fetch,sink=window.console,warn=sink?.warn
  if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__proof592Read)return false
  const marker='tabrefresh592',base=api.convertFileSrc(marker,'ipc')
  if(!base.endsWith('/'+marker))return false
  const prefix=base.slice(0,-marker.length),events=[],starts=[],saves=[]
  let bad=0,rejected=0,fulfilled=0,fallback=0,pending=0,phase='setup',tabs=[],panes=[],hosts=[]
  const guardedWarn=function(...args){
    if(args[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')fallback++
    return Reflect.apply(warn,this,args)
  }
  sink.warn=guardedWarn;if(sink.warn!==guardedWarn)return false
  const get=sel=>[...document.querySelectorAll(sel)],labels=()=>get('.terminal-tab-label').map(n=>n.innerText)
  const sameNodes=()=>[ [tabs,'.terminal-tab'],[panes,'.terminal-pane'] ].every(([a,sel])=>{
    const now=get(sel);return now.length===a.length&&a.every((node,i)=>now[i]===node)
  })
  // Match the ORIGINAL mounted console, not just its selected header or PID.
  // The headless receiver never renders identifying text or accepts terminal input.
  const paintedPane=i=>{
    const pane=panes[i],host=hosts[i],tab=tabs[i]
    if(!pane||!host||!tab||!sameNodes() || !document.hasFocus())return false
    const a=get('.terminal-tab.is-active'),p=get('.terminal-pane.is-active')
    if(a.length!==1||a[0]!==tab||p.length!==1||p[0]!==pane ||
      panes.some(other=>other!==pane&&other.getClientRects().length!==0) ||
      pane.querySelector('.terminal-pane-console .terminal-host')!==host)return false
    const screen=host.querySelector('.xterm-screen')
    if(!screen)return false
    const visible=n=>{
      for(;n;n=n.parentElement){
        const s=getComputedStyle(n)
        if(s.display==='none'||s.visibility!=='visible'||Number(s.opacity)!==1||s.filter!=='none')return false
      }
      return true
    }
    const box=screen.getBoundingClientRect()
    if(box.width<32||box.height<32||!visible(screen))return false
    for(const [fx,fy] of [[.5,.5],[.25,.25],[.75,.25],[.25,.75],[.75,.75]]){
      const x=box.left+fx*box.width,y=box.top+fy*box.height
      if(x<0||y<0||x>=innerWidth||y>=innerHeight)return false
      const hit=document.elementFromPoint(x,y)
      if(!hit||!host.contains(hit)||hit.closest('.terminal-pane')!==pane||!visible(hit))return false
    }
    return true
  }
  const add=event=>{if(events.length<16)events.push(event);else bad++}
  document.addEventListener('click',e=>{
    const b=e.target?.closest?.('button')
    if(phase==='refresh' && b?.matches('button[title="Refresh list"]')){
      if(!e.isTrusted)bad++;else add({kind:'click',labels:labels(),painted:paintedPane(3),active:tabs.indexOf(document.querySelector('.terminal-tab.is-active'))})
    }else if(phase==='bind' && b?.matches('.terminal-tab > button:first-child')){
      if(!e.isTrusted)bad++;else add({kind:'focus',index:tabs.indexOf(b.parentElement)})
    }
  },true)
  const idle=new Set(['sample_resource_health','sample_terminal_working_set','desktop_update_status',
    'plugin:event|listen','plugin:event|unlisten','plugin:app|version','plugin:window|is_focused','plugin:window|set_progress_bar'])
  const observed=function(...args){
    let track=false
    try{
      const url=typeof args[0]==='string'?args[0]:args[0]?.url
      if(typeof url==='string' && url.startsWith(prefix)){
        const cmd=decodeURIComponent(url.slice(prefix.length))
        const body=()=>{if(args[1]?.method!=='POST'||typeof args[1]?.body!=='string')throw Error('method');return JSON.parse(args[1].body)}
        if(phase==='setup'){
          if(cmd==='start_terminal'){const r=body().request;if(starts.length<4)starts.push([r.cwd,r.resumePath]);else bad++;track=true}
          else if(cmd==='save_workspace_selection'){if(saves.length<2)saves.push(body().path);else bad++;track=true}
          else if(/^(?:write_terminal|close_terminal|switch_terminal|save_settings|set_session_title_pin)/.test(cmd))bad++
        }else if(phase==='refresh' && cmd==='bootstrap'){add({kind:'bootstrap'});track=true}
        else if(phase==='bind' && cmd==='read_session_answers'){add({kind:'answer',path:body().path});track=true}
        else if(phase==='bind' && cmd==='resize_terminal'){} // Activating a different existing pane can fit it.
        else if(!idle.has(cmd))bad++
      }
    }catch{bad++}
    const result=Reflect.apply(original,this,args)
    if(track){
      pending++
      if(typeof result?.then!=='function')bad++
      else result.then(()=>{pending--;fulfilled++},()=>{pending--;rejected++})
    }
    return result
  }
  window.fetch=observed
  window.__proof592Arm=()=>{
    if(phase!=='setup'||pending!==0)return false
    tabs=get('.terminal-tab');panes=get('.terminal-pane');hosts=panes.map(p=>p.querySelector('.terminal-pane-console .terminal-host'));phase='refresh';fulfilled=0;return true
  }
  window.__proof592Pane=paintedPane
  window.__proof592Bind=()=>{if(phase!=='refresh'||pending!==0)return false;phase='bind';return true}
  window.__proof592Read=()=>({installed:window.fetch===observed&&window.console===sink&&sink.warn===guardedWarn,
    pane:tabs.findIndex((tab,i)=>tab.classList.contains('is-active')&&paintedPane(i)),same:sameNodes(),bad,rejected,fulfilled,pending,fallback,starts,saves,events})
  return window.fetch===observed
}
export function check592(r,rows,binding,onWindows=false,n=4){
  check(r?.installed===true && r.bad===0 && r.rejected===0 && r.pending===0 && r.fallback===0,'transport')
  check(r.same===true,'tab-replaced')
  check(r.pane===(binding?n-1:3),'active-pane')
  const norm=p=>comparablePath(p,onWindows)
  const expected=binding?2+2*n:2
  check(r.events.length===expected && r.fulfilled===(binding?1+n:1),'operation-count')
  const [click,boot]=r.events
  check(click.kind==='click' && click.active===3 && click.painted===true && equal(click.labels,rows.map((r,i)=>i===3?'mine':r.old)) &&
    boot.kind==='bootstrap','refresh-order')
  if(binding)for(let i=0;i<n;i++){
    const [focus,answer]=r.events.slice(2+2*i)
    check(focus?.kind==='focus' && focus.index===i && answer?.kind==='answer' && norm(answer.path)===norm(rows[i].path),'tab-binding')
  }
}
// From the accepted #589 text-range oracle. No scrolling, focus manipulation
// or alteration of the page: the actual words must already be on screen.
export function visibleText592(selector, expected) {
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
