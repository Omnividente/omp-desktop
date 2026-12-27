import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { launch, ps, requireThat as must, until, windows } from './host.mjs'
import { readRows } from './buffer-pixels.mjs'
import { readTopMapping } from './buffer-map.mjs'
import { failureCode, makeProbes, count, rectTuple, frameSample, uiSnapshotExpression } from './buffer-diagnostics.mjs'
const {PNG}=createRequire(new URL('./visual/package.json',import.meta.url))('pngjs')
const env=process.env, TREE='f9dbb2fcbce8bef2120b893862a07be657c45753', BASE='2e1e9067fcf77ac29b7628024d6d60c0599d012f', SOURCE='fe4928ca5c779b83d19a4adc74d132abfc14242a'
const R4_SOURCE='b86342a78f2fac0e0b19a529fd62d61ab45e922d', R4_TREE='448a9c568bb73fb68e076ca3269b33183466382c'
const BASE_TREE='51ad1a545c8d907fc252369ad331d6b264f93618', PREVIOUS_SOURCE='54dedad837306aac3aea41af2b2ee0a4123b6e18', PREVIOUS_TREE='d4a1f8ff3b8a8f66ec3f716a83496558d3946cfd', PREVIOUS_BASE='d0310a09de7db1705058f0f6b8265a9bafa5f785'
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
must(env.GITHUB_ACTIONS==='true' && env.GITHUB_REPOSITORY==='Omnividente/omp-desktop' && env.GITHUB_EVENT_NAME==='push' &&
 env.GITHUB_REF==='refs/heads/dot/proof-terminal-output-r5-w3-mapped-once' && env.GITHUB_RUN_ATTEMPT==='1' &&
 env.RUNNER_ARCH==='X64' && env.RUNNER_ENVIRONMENT==='github-hosted' && env.SOURCE_SHA===SOURCE &&
 git('rev-parse','HEAD')===env.GITHUB_SHA && git('show','-s','--format=%P','HEAD')===SOURCE &&
 git('-C','product','rev-parse','HEAD')===env.SOURCE_SHA && git('-C','product','rev-parse','HEAD^{tree}')===TREE &&
 git('-C','product','show','-s','--format=%P','HEAD')===R4_SOURCE &&
 git('-C','product','rev-parse',R4_SOURCE+'^{tree}')===R4_TREE &&
 git('-C','product','show','-s','--format=%P',R4_SOURCE)===PREVIOUS_SOURCE+' '+BASE &&
 git('-C','product','rev-parse',PREVIOUS_SOURCE+'^{tree}')===PREVIOUS_TREE &&
 git('-C','product','show','-s','--format=%P',PREVIOUS_SOURCE)===PREVIOUS_BASE &&
 git('-C','product','rev-parse',BASE+'^{tree}')===BASE_TREE &&
 git('-C','product','merge-base',PREVIOUS_SOURCE,BASE)===PREVIOUS_BASE &&
 git('-C','product','merge-tree','--write-tree',PREVIOUS_SOURCE,BASE)===R4_TREE &&
 !git('-C','product','status','--porcelain','--untracked-files=no') &&
 (windows?env.RUNNER_OS==='Windows':env.RUNNER_OS==='Linux'&&/^:\d+$/.test(env.DISPLAY)), 'admission')
const temp=await realpath(env.RUNNER_TEMP), root=await mkdtemp(join(temp,'native-')), file=n=>join(root,n)
const exe=await realpath(join('product/src-tauri/target/debug',windows?'omp-desktop.exe':'omp-desktop'))
const receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'))
const report={schema:3,source:env.SOURCE_SHA,tree:TREE,base:BASE,baseTree:BASE_TREE,r4Source:R4_SOURCE,r4Tree:R4_TREE,previousSource:PREVIOUS_SOURCE,
 previousTree:PREVIOUS_TREE,previousBase:PREVIOUS_BASE,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
 platform:env.RUNNER_OS,status:'not-passed',steps:[],probes:[]}
const reportFile=join(temp,'native-evidence','buffer-result.json')
const sha=async p=>{const h=createHash('sha256');for await(const chunk of createReadStream(p))h.update(chunk);return h.digest('hex')}
const mark=s=>{report.steps.push(s)}
let stage='setup',host, terminalId, activeNeedle=''
const probe=makeProbes(report,()=>stage)
const action=(tag,fn)=>probe(tag,async entry=>{entry.attempts=1;return fn()})
const act=async (name,fn)=>{stage=name;await fn();mark(name)}
const missing=async p=>{try{await lstat(p)}catch(e){if(e.code==='ENOENT')return;throw e}throw Error('occupied')}
const write=(name,body)=>writeFile(file(name),body,{flag:'wx',mode:0o600})
const rootReady=async name=>{try{return await readFile(file(name),'utf8')}catch(e){if(e.code==='ENOENT')return false;throw e}}
const q=s=>'document.querySelector('+JSON.stringify(s)+')', n=s=>'document.querySelectorAll('+JSON.stringify(s)+').length'
const wait=(tag,e)=>probe(tag,entry=>until(tag,async()=>{
  entry.attempts++
  const result=await host.evaluate('(()=>{const met=Boolean('+e+');return {met,ui:'+uiSnapshotExpression(activeNeedle)+'}})()')
  entry.last={met:result.met===true,ui:result.ui??null}
  count(entry,result.met===true?'matched':'unmatched')
  return result.met===true
},9000))
const click=async (tag,s)=>{
  await wait(tag+'-ready',n(s)+'===1 && '+q(s)+'?.getClientRects().length && !'+q(s)+'.disabled')
  await action(tag+'-click',()=>host.click(s))
}
const marker=(tag,name,id)=>probe(tag,entry=>until(tag,async()=>{
  entry.attempts++
  const value=await rootReady(name)
  entry.last={present:value!==false,exact:value===id}
  count(entry,value===id?'matched':'unmatched')
  return value===id
}))
const input='.terminal-tab-picker input[type=search]', mode='.terminal-tab-picker-state select', result='.terminal-tab-picker-result', status='.terminal-tab-picker [role=status]',
 more='.terminal-output-more', reveal='.terminal-output-reveal', pane='.terminal-pane.is-active', check='.terminal-output-check', trigger='.terminal-tab-picker-trigger[aria-haspopup=dialog]:not(.terminal-monitor-trigger)'
const exactLocation=row=>'[...'+q(result)+'.querySelectorAll("small")].filter(e=>e.textContent==='+JSON.stringify('Tab #1 · Buffer row '+row)+').length===1'
const expected=(hits,older)=>'Matches: '+hits+'. Tabs checked: 1, unavailable: 0, not yet checked: 0, with earlier rows: '+older+'.'
const assertStatus=(hits,older)=>wait('scope-'+hits+'-'+older,q(status)+'?.textContent === '+JSON.stringify(expected(hits,older))+' && '+n(result)+' === '+hits+' && '+q(more)+'?.getAttribute("aria-disabled") === '+JSON.stringify(older?'false':'true'))
async function openSearch(term) {
  activeNeedle=term
  await click('open-picker',trigger)
  await wait('query-focus','document.activeElement==='+q(input))
  await action('backtab-key',()=>host.key('Shift+Tab'))
  await wait('select-focus','document.activeElement==='+q(mode)+' && '+q(mode)+'.value==="tab"')
  await action('end-key',()=>host.key('End'))
  await wait('output-mode',q(mode)+'.value==="output"')
  await click('query-input',input)
  await wait('type-only-in-query','document.activeElement==='+q(input)+' && '+q(input)+'.value===""')
  await action('type-fixture-query',()=>host.text(term))
  await wait('query',q(input)+'.value === '+JSON.stringify(term))
  await click('check-tabs',check)
}
const close=()=>click('close-picker','.terminal-tab-picker .settings-header button')
async function frames(tag,test) {
  return probe(tag,entry=>until('pixel-evidence',async()=>{
    entry.attempts++
    const rect='(()=>{const e='+q(pane+' .xterm-screen')+',r=e?.getBoundingClientRect();return r&&{left:r.left,top:r.top,width:r.width,height:r.height,vw:innerWidth,vh:innerHeight}})()'
    const a=await host.evaluate(rect)
    if(!a){count(entry,'no-rect');frameSample(entry,{reason:'no-rect'});return false}
    const raw=await host.screenshot()
    if(raw.length>8*1024*1024||raw.length<1024){
      count(entry,'png-size');frameSample(entry,{reason:'png-size',bytes:raw.length,rect:rectTuple(a)});return false
    }
    const b=await host.evaluate(rect)
    if(JSON.stringify(a)!==JSON.stringify(b)){
      count(entry,'rect-changed');frameSample(entry,{reason:'rect-changed',before:rectTuple(a),after:rectTuple(b)});return false
    }
    const image=PNG.sync.read(raw)
    let observation
    const rows=readRows(image,a,detail=>{observation=detail})
    const met=rows&&test(rows)
    count(entry,observation.reason==='ok'?'decoded':observation.reason)
    if(rows)count(entry,met?'matched':'unmatched')
    frameSample(entry,{...observation,rect:rectTuple(a),image:[image.width,image.height],met:!!met})
    return rows&&met&&rows
  },10000))
}
const geometryExpression=String.raw`(() => {
  const shape=s=>{const e=document.querySelectorAll(s);if(e.length!==1)return null;const r=e[0].getBoundingClientRect();return [r.left,r.top,r.width,r.height]}
  const r=shape('.terminal-pane.is-active .xterm-screen')
  const meta=shape('.terminal-meta'),slot=shape('.terminal-output-slot'),pane=shape('.terminal-pane.is-active'),tabs=shape('.terminal-tabs'),tools=shape('.terminal-tab-tools')
  if(!r||!meta||!slot||!pane||!tabs||!tools)return null
  const tabBar=document.querySelector('.terminal-tabs'),toolBar=document.querySelector('.terminal-tab-tools')
  const overflow=[tabBar.scrollWidth-tabBar.clientWidth,toolBar.scrollWidth-toolBar.clientWidth]
  return {screen:{left:r[0],top:r[1],width:r[2],height:r[3],vw:innerWidth,vh:innerHeight},meta,slot,pane,tabs,tools,overflow}
})()`
const thumbExpression=String.raw`(() => {
  const e=document.querySelectorAll('.terminal-pane.is-active .xterm-scrollable-element > .scrollbar.vertical > .slider')
  if(e.length!==1)return null
  const s=e[0].getBoundingClientRect(),t=e[0].parentElement.getBoundingClientRect()
  return [s.top-t.top,s.height,t.height]
})()`
const finiteRect=v=>Array.isArray(v)&&v.length===4&&v.every(n=>Number.isFinite(n)&&Math.abs(n)<=20000)
const validGeometry=g=>g&&rectTuple(g.screen)&&['meta','slot','pane','tabs','tools'].every(k=>finiteRect(g[k]))&&Array.isArray(g.overflow)&&g.overflow.length===2&&g.overflow.every(n=>Number.isSafeInteger(n)&&n<=1&&n>=0)
const geometry=async()=>{
  const g=await host.evaluate(geometryExpression)
  must(validGeometry(g),'geometry-changed')
  return g
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const checkGeometry=(tag,expected)=>probe(tag,async entry=>{
  entry.attempts=1
  const actual=await geometry()
  entry.last={expected,actual,met:same(expected,actual)}
  count(entry,entry.last.met?'matched':'unmatched')
  must(entry.last.met,'geometry-changed')
})
async function topFrame(tag) {
  return probe(tag,entry=>until('mapping-evidence',async()=>{
    entry.attempts++
    const a=await geometry(),thumb=await host.evaluate(thumbExpression)
    const raw=await host.screenshot()
    if(raw.length>8*1024*1024||raw.length<1024){
      count(entry,'png-size');frameSample(entry,{reason:'png-size',bytes:raw.length,rect:rectTuple(a.screen)});return false
    }
    const b=await geometry(),afterThumb=await host.evaluate(thumbExpression)
    if(!same(a,b)||!same(thumb,afterThumb)){
      count(entry,'rect-changed');frameSample(entry,{reason:'rect-changed',before:rectTuple(a.screen),after:rectTuple(b.screen)});return false
    }
    const image=PNG.sync.read(raw)
    let observation
    const mapping=readTopMapping(image,a.screen,thumb,detail=>{observation=detail})
    count(entry,observation.reason)
    frameSample(entry,{...observation,rect:rectTuple(a.screen),image:[image.width,image.height],met:!!mapping})
    return mapping
  },10000))
}
try{
  report.binarySha256=await sha(exe);report.receiverSha256=await sha(receiver)
  for(const name of ['workspace','sessions','agent','home','tmp','config'])await mkdir(file(name),{mode:0o700})
  await write('fixture-v1','offline synthetic terminal viewport\n')
  const allow=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','USER','LOGNAME']
  const isolated=Object.fromEntries(allow.filter(k=>env[k]).map(k=>[k,env[k]]))
  const deny='http://127.0.0.1:1'
  Object.assign(isolated,{PATH:windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin',
   HOME:file('home'),TEMP:file('tmp'),TMP:file('tmp'),TMPDIR:file('tmp'),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:file('agent'),
   CODEX_HOME:file('codex'),HTTP_PROXY:deny,HTTPS_PROXY:deny,ALL_PROXY:deny,NO_PROXY:'127.0.0.1,localhost',OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1'})
  let config=file('config')
  if(windows){
   const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress"))
   must(f.Home===env.USERPROFILE&&f.Local===env.LOCALAPPDATA&&f.Roaming===env.APPDATA,'known-folders')
   for(const p of [join(f.Local,'com.ompdesk.desktop'),join(f.Home,'.omp'),join(f.Home,'.codex')])await missing(p)
   config=f.Roaming
  }else Object.assign(isolated,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:file('data'),XDG_CACHE_HOME:file('cache'),XDG_RUNTIME_DIR:file('tmp'),GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'})
  const cfg=join(config,'com.ompdesk.desktop')
  await mkdir(cfg,{mode:0o700}) // no reuse or overwrite
  await writeFile(join(cfg,'settings.json'),JSON.stringify({ompExecutable:receiver,sessionRoot:file('sessions'),lastWorkspace:file('workspace'),recentWorkspaces:[file('workspace')],language:'en',desktopTheme:'dark',railMode:'expanded',providerEnv:{}}),{flag:'wx'})
  stage='native-launch';host=await action('launch-desktop',()=>launch(root,isolated,exe));report.engine=host.engine;report.version=host.version
  const origin=windows?'http://tauri.localhost/':'tauri://localhost/'
  await wait('target','location.href.startsWith('+JSON.stringify(origin)+')&&document.title==="OMP Desktop"&&'+q('.runtime-pill.is-ready')+'&&'+n('.terminal-tab')+'===0')
  await action('resize-window',()=>host.resize(1200,820))
  await click('new-session','.new-session-button')
  const id=await probe('receiver-ready',entry=>until('ready',async()=>{
    entry.attempts++
    const v=await rootReady('ready')
    const match=!!v&&new RegExp('^terminal-'+host.pid+'-[0-9]+$').test(v)
    entry.last={present:v!==false,match}
    count(entry,match?'matched':'unmatched')
    return match&&v
  }))
  terminalId=id
  await action('receiver-started',async()=>must(await rootReady('started')===id,'start'))
  await wait('one-pty',n('.terminal-tab')+'===1 && '+n(pane)+'===1')
  let tail=await frames('initial-tail',r=>r[0]>256&&r.at(-1)===360)
  report.tailBefore=tail[0];mark('single-pty-tail')
  const initialGeometry=await geometry(), initialTail=tail
  let offset
  await act('independent-row-mapping',async()=>{
    await action('drag-scrollback-top',()=>host.dragScrollbarTop())
    const first=await topFrame('top-mapping-first')
    await action('drag-scrollback-top-again',()=>host.dragScrollbarTop())
    const second=await topFrame('top-mapping-second')
    must(same(first,second),'mapping-changed')
    offset=first.offset
    report.mapping=first
    await click('mapping-return-tail',pane+' .terminal-scroll-bottom')
    await frames('mapping-returned-tail',r=>same(r,initialTail))
    await checkGeometry('mapping-restored-geometry',initialGeometry)
    await action('mapping-zero-input',async()=>{await missing(file('input-detected'));await missing(file('input-detected.tmp'))})
  })
  for(const [needle,row] of [['visibleone',356],['visibletwo',357]]){
    await act('visible-control-'+row,async()=>{
      await openSearch(needle);await assertStatus(1,0)
      await wait('exact-control',exactLocation(row+offset)+' && !'+q(result)+'.innerText.includes('+JSON.stringify(needle)+')')
      await close()
    })
  }
  for(const needle of ['shadesecret','twinsecret']){
    await act(needle==='shadesecret'?'conceal-refused':'same-color-refused',async()=>{
      await openSearch(needle);await assertStatus(0,1);await click('search-further',more);await assertStatus(0,0);await close()
    })
  }
  await act('explicit-continuation',async()=>{
    await openSearch('olderproof');await assertStatus(0,1);await delay(400);await assertStatus(0,1)
    await click('search-further',more);await assertStatus(1,0)
    await wait('private-exact-row',exactLocation(41+offset)+' && !'+q(result)+'.innerText.includes("olderproof")')
    const label='Go to buffer row '+(41+offset)
    await click('select-result',result);await wait('selected',q(reveal)+'?.getAttribute("aria-label")==='+JSON.stringify(label)+' && '+q(reveal)+'.title==='+JSON.stringify(label)+' && '+q(reveal)+'.getAttribute("aria-disabled")==="false" && !'+q('.terminal-tab-picker'))
    await frames('after-selection-tail',r=>r[0]>256&&r.at(-1)===360&&!r.includes(41)&&same(r,initialTail))
    await checkGeometry('selected-geometry',initialGeometry)
  })
  await act('exact-rendered-row',async()=>{
    await click('reveal-exact',reveal);await frames('exact-row',r=>r[0]===41&&r[1]===42&&r[2]===43)
    await click('return-tail',pane+' .terminal-scroll-bottom');tail=await frames('returned-tail',r=>r[0]>256&&r.at(-1)===360&&same(r,initialTail))
    await checkGeometry('returned-geometry',initialGeometry)
  })
  await act('stale-no-scroll',async()=>{
    await action('request-repaint',()=>write('request-output','1'));await marker('receiver-changed','changed',id)
    const changed=await frames('repainted-tail',r=>r[0]===tail[0]&&r.at(-1)===361)
    await checkGeometry('repainted-geometry',initialGeometry)
    await click('stale-reveal',reveal)
    const warning=JSON.stringify('The output or tabs have changed. Check again.')
    const refused=q(reveal)+'.getAttribute("aria-disabled")==="true" && '+q(reveal)+'.getAttribute("aria-label")==='+warning+
      ' && '+q(reveal)+'.title==='+warning+' && '+q('.terminal-output-slot [role=status]')+'?.textContent==='+warning+
      ' && document.activeElement==='+q(reveal)
    await wait('refused',refused)
    const unchanged=r=>same(r,changed)
    await frames('stale-first-frame',unchanged);await delay(300);await frames('stale-second-frame',unchanged)
    await checkGeometry('stale-geometry',initialGeometry)
    await click('stale-repeat',reveal)
    await wait('refused',refused)
    await frames('stale-repeat-frame',unchanged)
    await checkGeometry('stale-repeat-geometry',initialGeometry)
    report.staleFirst=changed[0];report.staleLast=changed.at(-1)
  })
  await act('no-input-and-exit',async()=>{
    await action('request-finish',()=>write('finish','1'));await marker('receiver-finished','finished',id)
    await wait('exited',n('.terminal-tab')+'===1 && '+q('.terminal-tab.is-active.is-exited > button[aria-label*="Process completed successfully"]')+'?.getClientRects().length')
    await action('verify-single-pty',async()=>must((await readdir(root)).filter(x=>x.startsWith('interaction-')).length===1 && await rootReady('interaction-'+id)==='1','extra-pty'))
    await action('verify-zero-input',async()=>{await missing(file('input-detected'));await missing(file('input-detected.tmp'))})
  })
} catch(error) {
 report.failedStage=stage
 const last=report.probes.at(-1)
 report.failedProbe=last&&!last.ok?last.name:'stage-body'
 report.failureCode=failureCode(error);process.exitCode=1
}
finally{
 // Snapshot only synthetic marker presence / equality, never their contents.
 try {
  const names=await readdir(root)
  report.receiver={interactionCount:names.filter(n=>n.startsWith('interaction-')).length,
    inputDetected:names.includes('input-detected'),inputMarkerPending:names.includes('input-detected.tmp'),requestOutput:names.includes('request-output'),
    finishRequested:names.includes('finish'),interactionExact:!!terminalId&&names.includes('interaction-'+terminalId)}
  for(const name of ['started','ready','changed','finished']){
    const value=await rootReady(name)
    report.receiver[name]={present:value!==false,exact:!!terminalId&&value===terminalId}
  }
 } catch {report.receiverObservationUnavailable=true}
 try {if(host)await host.stop();mark('cleanup')} catch(error) {
  report.failedStage??='cleanup';report.cleanupFailure=failureCode(error);process.exitCode=1
 }
 const expectedSteps=['single-pty-tail','independent-row-mapping','visible-control-356','visible-control-357',
   'conceal-refused','same-color-refused','explicit-continuation','exact-rendered-row','stale-no-scroll','no-input-and-exit','cleanup']
 if(!report.failedStage&&same(report.steps,expectedSteps))report.status='passed';else process.exitCode=1
 // All observations use fixed labels, numbers and booleans. A size overrun
 // fails closed and leaves only a compact failure rather than a partial GO.
 let receipt=JSON.stringify(report)+'\n'
 if(Buffer.byteLength(receipt)>128*1024){
  report.status='not-passed';report.failedStage??='diagnostic-size';process.exitCode=1
  report.probes=report.probes.slice(-4);receipt=JSON.stringify(report)+'\n'
 }
 await writeFile(reportFile,receipt,{flag:'wx',mode:0o600})
 console.log(report.status+' ('+(report.failedStage??'complete')+')')
}
