import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launch, ps, until, windows } from './host.mjs'
import { CREATED, TITLE, digest, hash, must, seedFixtures, inventory, inventoryHash, deletionInventory } from './deletion-web-fixture.mjs'

const SOURCE='f6e1041c88c3ce54afc906d888b29b4b5efa11ba'
const TREE='6f80ce88029b1d1e57a60f712da82d456cde608c'
const PRIOR='4d9729a08b0abc77810c650c5262ccc43dfc6885'
const BASE='dd2ef9db1b2ffa7a8e824f83aa200fc6d123d3e1'
const BRANCH='refs/heads/dot/proof-deletion-web-d2-r4-windows-once'
const env=process.env, git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
must(env.GITHUB_ACTIONS==='true'&&env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&env.GITHUB_EVENT_NAME==='push'&&
 env.GITHUB_REF===BRANCH&&env.GITHUB_RUN_ATTEMPT==='1'&&env.RUNNER_ARCH==='X64'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&
 env.SOURCE_SHA===SOURCE&&env.SOURCE_TREE===TREE&&git('rev-parse','HEAD')===env.GITHUB_SHA&&
 git('show','-s','--format=%P','HEAD')===SOURCE&&git('-C','product','rev-parse','HEAD')===SOURCE&&
 git('-C','product','rev-parse','HEAD^{tree}')===TREE&&git('-C','product','show','-s','--format=%P','HEAD')===PRIOR+' '+BASE&&
 !git('-C','product','status','--porcelain','--untracked-files=no')&&
 windows&&env.RUNNER_OS==='Windows','admission')

const temp=await realpath(env.RUNNER_TEMP)
const root=await mkdtemp(path.join(temp,'d2-')), file=n=>path.join(root,n)
const exe=await realpath(path.join('product','src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop'))
const receiver=await realpath(path.join(temp,windows?'receiver.exe':'receiver'))
const evidence=path.join(temp,'native-evidence')
const report={schema:1,source:SOURCE,tree:TREE,prior:PRIOR,base:BASE,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
 platform:env.RUNNER_OS,status:'not-passed',visualReviewRequired:true,dialogs:[],screenshots:[],selectionPhases:[],acceptDispatchCount:0}
let stage='seed', fixture, host, baseline, workspaceBaseline, accepted=false
const dialogSelector='.session-deletion-dialog'
const expression=(fn,...args)=>'('+fn.toString()+')('+args.map(x=>JSON.stringify(x)).join(',')+')'
const q=s=>'document.querySelector('+JSON.stringify(s)+')'
const wait=(code,expr,ms=12000)=>until(code,()=>host.evaluate(expr),ms)
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const save=(name,body)=>writeFile(path.join(evidence,name),body,{flag:'wx',mode:0o600})
const missing=async p=>{try{await lstat(p)}catch(e){if(e.code==='ENOENT')return;throw e}throw Error('occupied-profile')}
const safeFailure=e=>typeof e?.message==='string'&&/^[a-z0-9-]{1,60}$/.test(e.message)?e.message:'native-or-fixture-error'

async function isolatedProfile(){
  const allowed=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT',
    'NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']:
    ['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','USER','LOGNAME']
  const isolated=Object.fromEntries(allowed.filter(k=>env[k]).map(k=>[k,env[k]]))
  const deny='http://127.0.0.1:1'
  Object.assign(isolated,{PATH:windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin',
    HOME:file('home'),TEMP:file('tmp'),TMP:file('tmp'),TMPDIR:file('tmp'),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,
    PI_CODING_AGENT_DIR:file('agent'),CODEX_HOME:file('codex'),HTTP_PROXY:deny,HTTPS_PROXY:deny,ALL_PROXY:deny,
    NO_PROXY:'127.0.0.1,localhost',OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1'})
  let config=file('config')
  if(windows){
    // Known Folders cannot be safely redirected in all WebView2 builds. Require
    // a disposable fresh hosted account before creating this synthetic profile.
    const folders=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress"))
    must(folders.Home===env.USERPROFILE&&folders.Local===env.LOCALAPPDATA&&folders.Roaming===env.APPDATA,'known-folders')
    for(const p of [path.join(folders.Local,'com.ompdesk.desktop'),path.join(folders.Home,'.omp'),path.join(folders.Home,'.codex')])await missing(p)
    config=folders.Roaming
  }else Object.assign(isolated,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:file('data'),XDG_CACHE_HOME:file('cache'),XDG_RUNTIME_DIR:file('tmp'),
    GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'})
  const cfg=path.join(config,'com.ompdesk.desktop')
  await mkdir(cfg,{mode:0o700})
  // 32 is a supported product font size. At a small real window this exercises
  // wrapping and scroll through the full 1024-unit displayed representation.
  await writeFile(path.join(cfg,'settings.json'),JSON.stringify({ompExecutable:receiver,sessionRoot:fixture.sessionRoot,
    lastWorkspace:fixture.workspace,recentWorkspaces:[fixture.workspace],language:'en',desktopTheme:'dark',
    railMode:'expanded',appFontSize:32,providerEnv:{}}),{flag:'wx',mode:0o600})
  return isolated
}

async function noPty(){
  return !(await readdir(root)).some(name=>name.startsWith('terminal-')||name.startsWith('resumed-terminal-'))
}

function rowsReady(markers,title,origin) {
  const rows=[...document.querySelectorAll('.session-list .session-item')]
  return location.href.startsWith(origin)&&document.title==='OMP Desktop'&&
    !!document.querySelector('.runtime-pill.is-ready')&&document.querySelectorAll('.terminal-tab').length===0&&
    rows.length===markers.length&&rows.every((r,i)=>{
      const opener=r.querySelector('.session-delete')
      return r.querySelector('.session-select')?.getAttribute('aria-label')===title&&
        r.querySelector('.session-copy > small > span')?.textContent===markers[i]&&!!opener&&!opener.disabled
    })
}
const origin=windows?'http://tauri.localhost/':'tauri://localhost/'
const allMarkers=['2 days ago','4 days ago','6 days ago']
async function waitRows(markers=allMarkers){
  await wait('fixture-rows',expression(rowsReady,markers,TITLE,origin))
}

function openerReady(index,marker,title,selector){
  const row=[...document.querySelectorAll('.session-list .session-item')][index]
  const opener=document.querySelector(selector)
  return !!row&&!!opener&&opener===row.querySelector('.session-delete')&&!opener.disabled&&
    row.querySelector('.session-select')?.getAttribute('aria-label')===title&&
    row.querySelector('.session-copy > small > span')?.textContent===marker&&
    !document.querySelector('[aria-modal="true"]')&&document.querySelectorAll('.terminal-tab').length===0
}

async function openCase(c){
  await waitRows()
  const index=allMarkers.indexOf(c.marker)
  const base='.session-list > div:nth-child('+(index+2)+') .session-item'
  const trigger=base+' .session-delete', select=base+' .session-select'
  await wait('exact-opener',expression(openerReady,index,c.marker,TITLE,trigger))
  // Trusted driver input: select the real row, then tab to its Delete control.
  // Never inject click/focus or call an app handler from evaluate.
  await host.click(select)
  for(let i=0;i<36;i++){
    if(await host.evaluate('document.activeElement==='+q(trigger)))break
    await host.key('Tab')
  }
  must(await host.evaluate('document.activeElement==='+q(trigger)), 'opener-focus')
  must(await host.evaluate(expression(openerReady,index,c.marker,TITLE,trigger)), 'opener-changed')
  await host.key('Enter')
  await wait('webview-dialog',q(dialogSelector)+'!==null && document.activeElement==='+q(dialogSelector))
  return trigger
}

function observe(expected,escaped,warning,folder,created){
  const d=document.querySelector('.session-deletion-dialog')
  const scroll=d?.querySelector('.session-deletion-scroll'), text=d?.querySelector('.session-deletion-path')
  const cancel=d?.querySelector('.session-deletion-cancel'), accept=d?.querySelector('.session-deletion-accept')
  const footer=d?.querySelector('.session-deletion-actions')
  if(!d||!scroll||!text||!cancel||!accept||!footer||text.childNodes.length!==1||text.firstChild?.nodeType!==3)return null
  const txt=text.firstChild, raw=txt.textContent
  const r=scroll.getBoundingClientRect(), left=r.left+scroll.clientLeft, top=r.top+scroll.clientTop
  const right=left+scroll.clientWidth, bottom=top+scroll.clientHeight
  const round=v=>Math.round(v*100)/100
  const box=el=>{const b=el.getBoundingClientRect();return [round(b.left),round(b.top),round(b.right),round(b.bottom)]}
  const inside=b=>b[0]>=-1&&b[1]>=-1&&b[2]<=innerWidth+1&&b[3]<=innerHeight+1&&b[2]>b[0]&&b[3]>b[1]
  const visible=b=>b.left>=left-1&&b.top>=top-1&&b.right<=right+1&&b.bottom<=bottom+1
  const full=document.createRange();full.selectNodeContents(text)
  const rects=[...full.getClientRects()].filter(b=>b.width>0&&b.height>0)
  const boxes=rects.map(b=>[round(b.left-left+scroll.scrollLeft),round(b.top-top+scroll.scrollTop),round(b.width),round(b.height)])
  const visibleLines=rects.map((b,i)=>visible(b)?i:-1).filter(i=>i>=0)
  const last=document.createRange();last.setStart(txt,Math.max(0,raw.length-1));last.setEnd(txt,raw.length)
  const tail=last.getBoundingClientRect()
  const first=document.createRange();first.setStart(txt,0);first.setEnd(txt,1)
  const end=document.createRange();end.setStart(txt,11);end.setEnd(txt,12)
  const a=first.getBoundingClientRect(),b=end.getBoundingClientRect()
  const style=getComputedStyle(text),scrollStyle=getComputedStyle(scroll)
  const label=d.querySelector('.session-deletion-target strong')?.textContent
  const focus=document.activeElement
  const f=focus===d?'panel':focus===scroll?'scroll':focus===cancel?'cancel':focus===accept?'accept':'other'
  return {
    w:innerWidth,h:innerHeight,dpr:devicePixelRatio,font:getComputedStyle(document.documentElement).fontSize,
    exact:raw===expected,length:raw.length,expectedLabel:label===(escaped?'History file (escaped): ':'History file: '),
    context:d.querySelector('h2')?.textContent==='Delete session'&&d.querySelector('.session-deletion-warning')?.textContent===warning&&
      d.querySelector('.session-deletion-folder')?.textContent===folder&&d.querySelector('.session-deletion-created')?.textContent===created,
    modal:d.getAttribute('aria-modal')==='true'&&d.getAttribute('role')==='alertdialog'&&document.querySelectorAll('[aria-modal="true"]').length===1&&
      document.querySelector('.app-shell')?.hasAttribute('inert')&&document.hasFocus(),
    noPty:document.querySelectorAll('.terminal-tab').length===0, focus:f,
    styles:style.whiteSpace==='break-spaces'&&style.overflowWrap==='anywhere'&&(style.userSelect==='text'||style.webkitUserSelect==='text')&&
      style.textOverflow!=='ellipsis'&&(!style.webkitLineClamp||style.webkitLineClamp==='none')&&
      text.getAttribute('dir')==='ltr'&&scrollStyle.overflowY==='auto',
    panel:box(d),scroll:box(scroll),footer:box(footer),buttons:inside(box(cancel))&&inside(box(accept))&&!accept.disabled&&!cancel.disabled,
    separated:r.bottom<=footer.getBoundingClientRect().top+1,dialogInside:inside(box(d)),
    top:round(scroll.scrollTop),maxTop:round(scroll.scrollHeight-scroll.clientHeight),scrollWidth:scroll.scrollWidth,clientWidth:scroll.clientWidth,
    boxes,visibleLines,tailVisible:tail.width>0&&tail.height>0&&visible(tail),
    rangeBound:boxes.every(b=>b[0]>=-1&&b[1]>=-1&&b[0]+b[2]<=scroll.scrollWidth+1&&b[1]+b[3]<=scroll.scrollHeight+1),
    drag:visible(a)&&visible(b)&&Math.abs(a.top-b.top)<1?{start:{x:round(a.left+1),y:round((a.top+a.bottom)/2)},
      end:{x:round(b.right-1),y:round((b.top+b.bottom)/2)}}:null,
  }
}
function snapshotExpr(c){
  const title=TITLE.slice(0,95)+'…'
  return expression(observe,c.display,c.escaped,'Delete session “'+title+'”? Its JSONL file and related artifacts will be permanently removed.',
    'Recorded project folder: '+fixture.workspace,'Recorded creation timestamp: '+CREATED)
}
function validateSnapshot(s,c){
  must(s&&s.exact&&s.length===c.display.length&&s.expectedLabel&&s.context&&s.modal&&s.noPty&&s.styles&&s.rangeBound&&
    s.buttons&&s.separated&&s.dialogInside&&s.dpr===1&&s.font==='32px'&&s.w>=960&&s.w<=1100&&s.h>=570&&s.h<=760&&
    Number.isFinite(s.top)&&Number.isFinite(s.maxTop)&&s.top>=0&&s.maxTop+1>=s.top&&s.scrollWidth<=s.clientWidth+1&&
    Array.isArray(s.boxes)&&s.boxes.length>0&&s.boxes.length<=128&&s.boxes.every(b=>b.length===4&&b.every(Number.isFinite)&&b[2]>0&&b[3]>0)&&
    Array.isArray(s.visibleLines)&&s.visibleLines.every(i=>Number.isSafeInteger(i)&&i>=0&&i<s.boxes.length),'dom-layout')
  return s
}
async function snapshot(c){
  return validateSnapshot(await host.evaluate(snapshotExpr(c)),c)
}
async function stableSnapshot(c){
  const a=await snapshot(c)
  await delay(120)
  const b=await snapshot(c)
  must(same(a,b),'layout-not-stable')
  return b
}
async function png(name,c,s){
  const before=await stableSnapshot(c)
  must(same(before,s),'capture-state')
  const bytes=await host.screenshot()
  const after=await snapshot(c)
  must(same(after,before),'capture-layout-changed')
  must(bytes.length>1024&&bytes.length<=8*1024*1024&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
    bytes.readUInt32BE(16)===s.w&&bytes.readUInt32BE(20)===s.h,'capture-dimensions')
  await save(name+'.png',bytes)
  report.screenshots.push({name:name+'.png',sha256:hash(bytes),bytes:bytes.length,width:s.w,height:s.h,
    tailVisible:s.tailVisible,visibleLineCount:s.visibleLines.length,scrollTop:s.top})
}

async function focusTrap(c){
  must((await snapshot(c)).focus==='panel','initial-focus')
  await host.key('Tab')
  await wait('scroll-focus','document.activeElement==='+q('.session-deletion-scroll'))
  await host.key('Shift+Tab')
  await wait('backward-trap','document.activeElement==='+q('.session-deletion-accept'))
  await host.key('Tab')
  await wait('forward-trap','document.activeElement==='+q('.session-deletion-scroll'))
}
function selectedSubset(expected){
  const text=document.querySelector('.session-deletion-path')?.firstChild
  const s=getSelection()
  if(!text||s.anchorNode!==text||s.focusNode!==text||s.isCollapsed)return false
  const a=Math.min(s.anchorOffset,s.focusOffset),b=Math.max(s.anchorOffset,s.focusOffset)
  return b-a>=4&&b-a<=40&&s.toString()===expected.slice(a,b)
}
// Bounded diagnostics: never emit selected text or data outside the synthetic path.
function selectionState(expected){
  const text=document.querySelector('.session-deletion-path')?.firstChild
  const s=getSelection()
  const anchorOnPath=!!text&&s.anchorNode===text,focusOnPath=!!text&&s.focusNode===text
  const anchorOffset=anchorOnPath?s.anchorOffset:null,focusOffset=focusOnPath?s.focusOffset:null
  const a=Math.min(anchorOffset,focusOffset),b=Math.max(anchorOffset,focusOffset)
  const selected=s.toString()
  return {anchorOnPath,focusOnPath,anchorOffset,focusOffset,collapsed:s.isCollapsed,
    selectedUnits:Math.min(selected.length,1025),exactSlice:anchorOnPath&&focusOnPath&&a>=0&&b<=expected.length&&
      text.textContent===expected&&selected===expected.slice(a,b)}
}
function wholeSelectionApi(expected){
  const text=document.querySelector('.session-deletion-path')
  const s=getSelection(), range=document.createRange()
  if(!text)return false
  range.selectNodeContents(text)
  s.removeAllRanges()
  s.addRange(range)
  const exact=s.toString()===expected
  s.removeAllRanges()
  return exact
}
async function selectProof(c,s){
  must(s.drag,'select-prefix-visible')
  const trace={kind:c.name,phases:[]}
  report.selectionPhases.push(trace)
  const capturePhase=async phase=>trace.phases.push({phase,...await host.evaluate(expression(selectionState,c.display))})
  await host.deletionDrag(s.drag.start,s.drag.end,capturePhase)
  try {
    await wait('trusted-prefix-selection',expression(selectedSubset,c.display),4000)
  } catch(error) {
    // Preserve the exact acceptance failure if the final diagnostic is unavailable.
    try { await capturePhase('settled') } catch {}
    throw error
  }
  await capturePhase('settled')
  // Browser selection API cross-checks the entire selectable DOM text without
  // inserting line breaks or copying to the global clipboard. This is not a
  // full-path physical drag; actual native pointer selection was just proven.
  must(await host.evaluate(expression(wholeSelectionApi,c.display)),'full-range-selection')
  // Drag may move focus to the scroll region's text. Real Tab motion must
  // re-enter the owned scroll control; no injected focus.
  for(let i=0;i<4;i++){
    if(await host.evaluate('document.activeElement==='+q('.session-deletion-scroll')))return
    await host.key('Tab')
  }
  must(await host.evaluate('document.activeElement==='+q('.session-deletion-scroll')),'selection-focus')
}
async function scrollPath(c,initial,capName){
  const seen=new Set(initial.visibleLines)
  let current=initial, steps=0
  if(c.display.length===1024)must(initial.maxTop>1&&!initial.tailVisible,'boundary-scroll-not-exercised')
  while((!current.tailVisible||seen.size!==initial.boxes.length)&&steps<60){
    must(current.top<current.maxTop-0.5,'path-scroll-exhausted')
    must(current.focus==='scroll','path-scroll-focus')
    const previous=current.top
    await host.key('ArrowDown')
    current=await until('path-scroll-motion',async()=>{
      const a=await snapshot(c)
      if(a.top<=previous+0.5)return false
      await delay(100)
      const b=await snapshot(c)
      return same(a,b)&&b
    },4000)
    must(current.boxes.length===initial.boxes.length&&current.boxes.every((b,i)=>b.every((v,k)=>Math.abs(v-initial.boxes[i][k])<=1)), 'path-wrap-changed')
    for(const i of current.visibleLines)seen.add(i)
    steps++
  }
  must(current.tailVisible&&seen.size===initial.boxes.length&&
    (c.display.length!==1024||steps>0&&current.top>initial.top),'path-tail-not-proven')
  if(capName)await png(capName,c,current)
  return {steps,visibleAllLines:seen.size,lines:initial.boxes.length,tailVisible:current.tailVisible,tailScrollTop:current.top,
    initialTailVisible:initial.tailVisible,maxScroll:initial.maxTop,viewport:[initial.w,initial.h],dpr:initial.dpr,font:initial.font,
    exactDomText:true,noEllipsis:initial.styles,fullRangeInsideScrollableContent:initial.rangeBound,footerSeparate:initial.separated,
    lineRects:initial.boxes,coveredIndices:[...seen].sort((a,b)=>a-b)}
}

async function cancelCase(c,prefix){
  const trigger=await openCase(c)
  await focusTrap(c)
  let s=await stableSnapshot(c)
  must(s.top===0,'initial-scroll')
  await png(prefix+'-top',c,s)
  await selectProof(c,s)
  s=await stableSnapshot(c)
  const coverage=await scrollPath(c,s,c.display.length===1024?prefix+'-tail':null)
  await host.key('Escape')
  await wait('cancelled','!'+q(dialogSelector)+' && !document.querySelector(\'.app-shell\').hasAttribute(\'inert\')')
  await waitRows()
  await wait('restore-opener','document.activeElement==='+q(trigger))
  must(same(await inventory(fixture.sessionRoot),baseline)&&same(await inventory(fixture.workspace),workspaceBaseline)&&await noPty(),'cancel-mutated')
  report.dialogs.push({kind:c.name,action:'cancel',literalUnits:c.file.length,displayUnits:c.display.length,
    displaySha256:hash(c.display),keyboardTrap:true,trustedPrefixSelection:true,fullRangeSelectionApi:true,restoreOpener:true,
    filesUnchanged:true,...coverage})
}

async function acceptCase(c){
  await openCase(c)
  await focusTrap(c)
  const initial=await stableSnapshot(c)
  const coverage=await scrollPath(c,initial,'escaped-accept-tail')
  const latest=await stableSnapshot(c)
  must(latest.exact&&latest.tailVisible&&latest.modal&&latest.buttons&&latest.noPty,'accept-target')
  must(same(await inventory(fixture.sessionRoot),baseline)&&same(await inventory(fixture.workspace),workspaceBaseline),'preaccept-mutated')
  must(report.acceptDispatchCount===0,'duplicate-accept')
  // One trusted action, no direct IPC, no replay even on timeout or uncertainty.
  report.acceptDispatchCount++
  await host.click('.session-deletion-accept')
  const finalMarkers=allMarkers.filter(m=>m!==c.marker)
  await wait('accepted-ui','!'+q(dialogSelector)+' && !document.querySelector(\'.app-shell\').hasAttribute(\'inert\')')
  await waitRows(finalMarkers)
  const proof=await until('exact-deletion',async()=>{
    const result=deletionInventory(baseline,await inventory(fixture.sessionRoot),c)
    if(!result.ok)return false
    return result
  },12000)
  must(same(await inventory(fixture.workspace),workspaceBaseline)&&await noPty(),'accept-unrelated-mutation')
  accepted=true
  report.dialogs.push({kind:c.name,action:'accept',literalUnits:c.file.length,displayUnits:c.display.length,
    displaySha256:hash(c.display),keyboardTrap:true,exactBeforeAccept:true,workspaceUnchanged:true,noPty:true,inventory:proof,...coverage})
}

try{
  report.binarySha256=await digest(exe);report.receiverSha256=await digest(receiver)
  fixture=await seedFixtures(root,windows)
  baseline=await inventory(fixture.sessionRoot)
  workspaceBaseline=await inventory(fixture.workspace)
  report.fixtureInventorySha256=inventoryHash(baseline)
  report.workspaceInventorySha256=inventoryHash(workspaceBaseline)
  report.fixture=fixture.cases.map(c=>({name:c.name,literalUnits:c.file.length,displayUnits:c.display.length,
    displaySha256:hash(c.display),escaped:c.escaped}))
  const isolated=await isolatedProfile()
  stage='native-launch';host=await launch(root,isolated,exe);report.engine=host.engine;report.version=host.version
  report.captureTransport=windows?'owned WebView2 CDP viewport':'owned WebKitGTK X11 client'
  stage='window-fit';await host.resize(1000,650)
  await wait('small-viewport','innerWidth>=960&&innerWidth<=1100&&innerHeight>=570&&innerHeight<=760&&devicePixelRatio===1')
  await waitRows()
  must(same(await inventory(fixture.sessionRoot),baseline)&&same(await inventory(fixture.workspace),workspaceBaseline)&&await noPty(),'launch-mutated')
  stage='regular-cancel';await cancelCase(fixture.cases[1],'regular-cancel')
  stage='escaped-cancel';await cancelCase(fixture.cases[0],'escaped-cancel')
  stage='escaped-accept';await acceptCase(fixture.cases[0])
  stage='complete'
}catch(error){
  report.failedStage=stage;report.failure=safeFailure(error);process.exitCode=1
}finally{
  const cleanup={shutdownConfirmed:false,workspaceUnchanged:false,noPty:false,inventory:null}
  try{if(host){await host.stop();cleanup.shutdownConfirmed=true}}catch{report.failedStage??='shutdown';process.exitCode=1}
  try{
    if(fixture&&baseline){
      const after=await inventory(fixture.sessionRoot)
      cleanup.inventory=report.acceptDispatchCount===0?{unchanged:same(after,baseline)}:deletionInventory(baseline,after,fixture.cases[0])
      cleanup.workspaceUnchanged=same(await inventory(fixture.workspace),workspaceBaseline)
      cleanup.noPty=await noPty()
    }
  }catch{report.failedStage??='final-inventory';process.exitCode=1}
  report.cleanup=cleanup
  if(!report.failedStage&&accepted&&report.acceptDispatchCount===1&&report.dialogs.length===3&&
    cleanup.shutdownConfirmed&&cleanup.workspaceUnchanged&&cleanup.noPty&&cleanup.inventory?.ok===true){
    report.status='native-evidence-ready'
  }else{report.failedStage??='final-inventory';process.exitCode=1}
  const body=JSON.stringify(report)+'\n'
  must(Buffer.byteLength(body)<=32768,'receipt-bound')
  await save('deletion-web-result.json',body)
  console.log(report.status+' ('+(report.failedStage??'complete')+')')
}
