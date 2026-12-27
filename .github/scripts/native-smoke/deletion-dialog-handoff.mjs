// Isolated synthetic-native witness. Read-only DOM observations, one explicit
// helper GO token, bounded typed frames. No terminal content, IPC or modal
// WebDriver click. A failed/uncertain open is never retried.
export const ROW_MARKERS=['2 days ago','4 days ago']
export const FLAGS=[
 'admitted','mainOwned','foregroundOwned','clientGeometry','pointerOwned','prepared','goReceived',
 'clickAttempted','clickReturned','dialogSeen','dialogDistinct','dialogVisible','dialogTitleMatched',
 'dialogPidMatched','dialogClassMatched','dialogOwnerMatched','dialogModalAccessible','dialogForegroundOwned',
 'exactLabel','fitVerified','captureVerified','cancelValidated','cancelAttempted','cancelReturned','cancelClosed','pngWritten'
]
const NATIVE_FAILURES=new Set(["uia-cardinality","uia-runtime-id","uia-owner","uia-ancestry","uia-rect","uia-hit","semantic-target","semantic-id","semantic-role","semantic-stale","semantic-send"].concat(["opener-dpi-context", "opener-webview-owner", "opener-work-area", "opener-geometry-bound", "opener-point-mapping", "opener-fit-window", "opener-window-state", "opener-geometry-changed"].concat(["cancel-action", "cancel-not-unique", "cancel-off-screen", "capture-gdi-flush", "capture-memory-bitmap", "capture-memory-dc", "capture-select-bitmap", "desktop-application", "desktop-executable", "desktop-owner-changed", "desktop-window", "dialog-accessibility-count", "dialog-accessibility-timeout", "dialog-close-timeout", "dialog-discovery-timeout", "dialog-foreground-timeout", "dialog-geometry-changed", "dialog-hit-owner", "dialog-image-empty", "dialog-image-size", "dialog-image-size-mismatch", "dialog-label-image-empty", "dialog-off-screen", "dialog-owner", "dialog-owner-changed", "dialog-text-clipped", "duplicate-native-label", "evidence-boundary", "executable-boundary", "fixture-case", "fixture-message", "handoff-contract", "hosted-only", "label-device-context", "label-font", "label-font-or-size", "label-off-screen", "label-prefix-style", "native-api", "native-label-bound", "native-label-unavailable", "native-text-range", "native-text-range-bounds", "native-text-range-visible", "native-tree-bound", "open-token", "opener-client-geometry", "opener-dpi", "opener-foreground", "opener-hit-owner", "opener-point", "opener-pointer-ancestry", "opener-pointer-moved", "printwindow-unsupported", "request-bound", "trace-contract", "window-not-unique", "x11-capture-cleanup", "x11-composite-unavailable", "x11-dialog-geometry", "x11-dialog-not-viewable", "x11-dialog-occluded", "x11-image-format", "x11-label-translucent", "x11-pixmap-unavailable", "x11-redirect-failed", "x11-window-ancestry", "x11-window-count", "x11-window-screen"])))
const STAGES=new Set(['admit','preopen-main','preopen-pointer','ready','open','dialog-discovery',
 'dialog-accessibility','dialog-label','dialog-fit','dialog-foreground','dialog-capture','cancel-validate',
 'cancel-invoke','dialog-close','evidence-write','complete'])
export const cleanFailure=error=>{
 const code=typeof error==='string'?error:error?.message
 return ['target-readiness','target-changed-after-ready','driver-request','webview-evaluation','cdp-command','cdp-timeout',
   'native-probe-start','native-probe-input','native-probe-timeout','native-probe-cleanup','native-protocol',
   'native-receipt-bound','native-receipt-invalid','native-probe-close','native-receipt','native-capture-geometry','native-cancel',
   'target','duplicate-histories','both-histories-remain','fixture-changed','unexpected-pty','screenshot-sha',
   'typical-path','known-folders','python-path','window-fit','native-geometry','occupied','fixture-depth','fixture-link','fixture-file'].includes(code)?code:'native-operation'
}
const GEOMETRY_ARRAYS={viewport:2,mainClient:4,mainPhysical:4,mainViewportDelta:2,webviewClient:4,webviewPhysical:4,
 webviewViewportDelta:2,outer:4,primary:4,work:4}
const GEOMETRY_FLAGS=['mainSizeMatches','mainDeltaMatches','mainScreenContained','mainPhysicalExact','webviewSizeMatches',
 'webviewDeltaMatches','webviewPhysicalExact','webviewInsideMain','webviewScreenContained','outerInWork','mainInsideOuter','webviewInWork']
export function nativeGeometry(value) {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==Object.keys(GEOMETRY_ARRAYS).length+GEOMETRY_FLAGS.length||
   !Object.entries(GEOMETRY_ARRAYS).every(([k,n])=>Array.isArray(value[k])&&value[k].length===n&&value[k].every(x=>Number.isSafeInteger(x)&&Math.abs(x)<=20000))||
   !GEOMETRY_FLAGS.every(k=>typeof value[k]==='boolean')||
   value.viewport[0]<400||value.viewport[0]>3000||value.viewport[1]<300||value.viewport[1]>2500)return null
 const {viewport:[w,h],mainClient:m,mainPhysical:mp,mainViewportDelta:md,webviewClient:v,webviewPhysical:vp,webviewViewportDelta:vd,outer,work,primary}=value
 const inside=(a,b)=>a[0]>=b[0]&&a[1]>=b[1]&&a[2]<=b[2]&&a[3]<=b[3]&&a[2]>a[0]&&a[3]>a[1]
 const exact=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i])
 const size=(a,b)=>a[0]===0&&a[1]===0&&a[2]===b[2]-b[0]&&a[3]===b[3]-b[1]
 const expected={mainSizeMatches:exact(m,[0,0,w,h]),mainDeltaMatches:exact(md,[w,h]),
   mainScreenContained:inside([mp[0],mp[1],mp[0]+md[0],mp[1]+md[1]],primary),mainPhysicalExact:size(m,mp),
   webviewSizeMatches:exact(v,[0,0,w,h]),webviewDeltaMatches:exact(vd,[w,h]),webviewPhysicalExact:size(v,vp),
   webviewInsideMain:inside(vp,mp),webviewScreenContained:inside(vp,primary),outerInWork:inside(outer,work),
   mainInsideOuter:inside(mp,outer),webviewInWork:inside(vp,work)}
 if(primary[0]!==0||primary[1]!==0||!inside(work,primary)||!GEOMETRY_FLAGS.every(k=>expected[k]===value[k]))return null
 return Object.fromEntries([...Object.keys(GEOMETRY_ARRAYS),...GEOMETRY_FLAGS].map(k=>[k,value[k]]))
}
const fittedGeometry=g=>g&&['mainPhysicalExact','mainInsideOuter','webviewPhysicalExact','webviewInsideMain',
 'webviewScreenContained','outerInWork','webviewInWork'].every(k=>g[k])
const clickGeometry=g=>fittedGeometry(g)&&g.webviewSizeMatches&&g.webviewDeltaMatches
const FIT_PHASES=new Set(['admit','imports','process','api-bind','dpi-awareness','main-owner','webview-owner',
 'identity-main','identity-foreground','identity-window-state','identity-webview','identity-dpi','snapshot-main','snapshot-webview','snapshot-outer',
 'snapshot-primary-work','fit-plan','fit-invoke','fit-settle','complete'])
export function fitEvidence(value,exitCode) {
 if(!value||typeof value!=='object'||Object.keys(value).length!==7||typeof value.ok!=='boolean'||!FIT_PHASES.has(value.phase)||
    value.ok!==(exitCode===0)||typeof value.fitAttempted!=='boolean'||typeof value.fitReturned!=='boolean'||
    (value.fitReturned&&!value.fitAttempted))return null
 const before=value.before===null?null:nativeGeometry(value.before),after=value.after===null?null:nativeGeometry(value.after)
 if((value.before!==null&&!before)||(value.after!==null&&!after))return null
 if(value.ok){
   if(value.phase!=='complete'||value.failure!==null||!before||!fittedGeometry(after)||value.fitReturned!==value.fitAttempted||
      value.fitAttempted===before.outerInWork)return null
 }else if(value.phase==='complete'||exitCode!==1||!NATIVE_FAILURES.has(value.failure))return null
 return {ok:value.ok,before,after,fitAttempted:value.fitAttempted,fitReturned:value.fitReturned,failure:value.failure,phase:value.phase}
}

const CANCEL_FLAGS=['dialogOwned','rootUiaOwned','cancelUiaOwned','okUiaOwned','distinctRuntime','rectsInside',
 'cancelNativeHit','okNativeHit','cancelUiaHit','okUiaHit']
const CANCEL_COUNTS=['buttonCount','cancelNameCount','okNameCount','cancelEligibleCount','okEligibleCount','legacyId2Count']
const CANCEL_PHASES=['discover','revalidate','invoke']
const CANCEL_STAGE=['dialog-accessibility','cancel-validate','cancel-invoke']
export function cancelIdentity(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==5||!CANCEL_PHASES.includes(value.phase)||
   !['uia-enumeration','uia-identity','uia-hit','complete'].includes(value.substage)||
   (value.phase==='discover'?value.sameIdentity!==null:typeof value.sameIdentity!=='boolean')||
   !value.flags||Object.keys(value.flags).length!==CANCEL_FLAGS.length||!CANCEL_FLAGS.every(k=>typeof value.flags[k]==='boolean')||
   !value.counts||Object.keys(value.counts).length!==CANCEL_COUNTS.length||
   !CANCEL_COUNTS.every(k=>Number.isSafeInteger(value.counts[k])&&value.counts[k]>=0&&value.counts[k]<=64))return null
 const c=value.counts,f=value.flags
 if(CANCEL_COUNTS.slice(1).some(k=>c[k]>c.buttonCount)||c.cancelEligibleCount>c.cancelNameCount||
    c.okEligibleCount>c.okNameCount||c.cancelNameCount+c.okNameCount>c.buttonCount||
    f.cancelUiaHit&&!f.cancelNativeHit||f.okUiaHit&&!f.okNativeHit||
    value.sameIdentity===true&&value.substage!=='complete')return null
 return {phase:value.phase,substage:value.substage,sameIdentity:value.sameIdentity,
    flags:Object.fromEntries(CANCEL_FLAGS.map(k=>[k,f[k]])),counts:Object.fromEntries(CANCEL_COUNTS.map(k=>[k,c[k]]))}
}
const completeCancelIdentity=record=>record&&record.substage==='complete'&&
 (record.phase==='discover'?record.sameIdentity===null:record.sameIdentity===true)&&CANCEL_FLAGS.every(k=>record.flags[k])&&
 ['cancelNameCount','okNameCount','cancelEligibleCount','okEligibleCount'].every(k=>record.counts[k]===1)

export function diagnostics(value) {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||
    !STAGES.has(value.stage)||!value.flags||Object.keys(value.flags).length!==FLAGS.length||
    !FLAGS.every(k=>typeof value.flags[k]==='boolean'))return null
 return {stage:value.stage,flags:Object.fromEntries(FLAGS.map(k=>[k,value.flags[k]]))}
}
export function readyFrame(value) {
 const d=diagnostics(value?.diagnostics)
 if(value?.kind!=='ready'||value.ok!==true||Object.keys(value).length!==3||!d||d.stage!=='ready'||
    !FLAGS.slice(0,6).every(k=>d.flags[k])||FLAGS.slice(6).some(k=>d.flags[k]))return null
 return d
}
export function resultFrame(value,authorized) {
 const d=diagnostics(value?.diagnostics)
 if(value?.kind!=='result'||typeof value.ok!=='boolean'||!d)return null
 if(!authorized&&(d.flags.goReceived||d.flags.clickAttempted||d.flags.clickReturned||value.ok))return null
 if(value.ok){
   if(Object.keys(value).length!==4||!value.receipt||d.stage!=='complete'||
      !['admitted','mainOwned','foregroundOwned','clientGeometry','pointerOwned','prepared','goReceived',
        'clickAttempted','clickReturned','dialogSeen','dialogDistinct','dialogVisible','dialogTitleMatched',
        'dialogPidMatched','dialogOwnerMatched','dialogForegroundOwned','exactLabel','fitVerified','captureVerified',
        'cancelValidated','cancelAttempted','cancelReturned','cancelClosed','pngWritten'].every(k=>d.flags[k]))return null
   return {ok:true,diagnostics:d,receipt:value.receipt}
 }
 if(Object.keys(value).length!==4||typeof value.failure!=='string'||!NATIVE_FAILURES.has(value.failure))return null
 return {ok:false,diagnostics:d,failure:value.failure}
}

export function targetExpression(index,title) {
 return String.raw`(() => {
  const rows=[...document.querySelectorAll('.session-list .session-item')]
  const expected=__MARKERS__, index=__INDEX__, title=__TITLE__
  const booleans={twoRows:rows.length===2,twoDeleteButtons:document.querySelectorAll('.session-delete').length===2,
   titlesMatch:rows.length===2&&rows.every(r=>r.querySelectorAll('.session-select').length===1&&r.querySelector('.session-select').getAttribute('aria-label')===title),
   markersMatch:rows.length===2&&rows.every((r,i)=>r.querySelector('.session-copy > small > span')?.textContent===expected[i]),
   noPty:document.querySelectorAll('.terminal-tab').length===0,
   noModal:!document.querySelector('[aria-modal="true"]'),focused:document.hasFocus(),documentVisible:document.visibilityState==='visible',
   uniqueTarget:false,enabled:false,visible:false,rowHit:false,hit:false}
  const row=rows[index],buttons=row?[...row.querySelectorAll('button.session-delete')]:[]
  const button=buttons[0]
  booleans.uniqueTarget=buttons.length===1&&button.closest('.session-item')===row&&button.title==='Delete session'
  booleans.enabled=!!button&&!button.disabled
  let point=null,rect=null
  if(booleans.uniqueTarget&&booleans.enabled&&button.getClientRects().length===1){
    const r=button.getBoundingClientRect(),rr=row.getBoundingClientRect(),style=getComputedStyle(button)
    rect=[r.left,r.top,r.width,r.height]
    booleans.visible=style.visibility==='visible'&&style.display!=='none'&&Number(style.opacity)>=0.9
    const x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2),w=innerWidth,h=innerHeight
    if([r.left,r.top,r.width,r.height,x,y,w,h,devicePixelRatio].every(Number.isFinite)&&r.width>=14&&r.height>=14&&
       r.left>=0&&r.top>=0&&r.right<=w&&r.bottom<=h&&r.left>=rr.left&&r.top>=rr.top&&r.right<=rr.right&&r.bottom<=rr.bottom&&x>r.left&&x<r.right&&y>r.top&&y<r.bottom&&
       Number.isSafeInteger(w)&&Number.isSafeInteger(h)&&w>=400&&h>=300&&w<=3000&&h<=2500&&devicePixelRatio===1){
      const hit=document.elementFromPoint(x,y)
      booleans.rowHit=!!hit&&(hit===row||row.contains(hit))
      booleans.hit=!!hit&&(hit===button||button.contains(hit))
      point={x,y,w,h,dpr:devicePixelRatio}
    }
  }
  const selection=rows.map(r=>r.querySelector('.session-select')?.getAttribute('aria-pressed')==='true')
  return {index,booleans,point,rect,selection}
})()`.replace('__MARKERS__',()=>JSON.stringify(ROW_MARKERS)).replace('__INDEX__',()=>JSON.stringify(index)).replace('__TITLE__',()=>JSON.stringify(title))
}
const TARGET_FLAGS=['twoRows','twoDeleteButtons','titlesMatch','markersMatch','noPty','noModal','focused','documentVisible','uniqueTarget','enabled','visible','rowHit','hit']
export function targetEvidence(value) {
 return Object.fromEntries(TARGET_FLAGS.map(k=>[k,value?.booleans?.[k]===true]))
}
export function validTarget(value,visible=false) {
 if(!value||!Number.isInteger(value.index)||value.index<0||value.index>1||
    !Array.isArray(value.selection)||value.selection.length!==2||!value.selection.every(v=>typeof v==='boolean')||
    !value.booleans||Object.keys(value.booleans).length!==TARGET_FLAGS.length||
    !TARGET_FLAGS.every(k=>typeof value.booleans[k]==='boolean')||
    !TARGET_FLAGS.every(k=>!visible&&(k==='visible'||k==='hit')||value.booleans[k]))return false
 const p=value.point,r=value.rect
 return !!p&&Object.keys(p).length===5&&Number.isSafeInteger(p.x)&&Number.isSafeInteger(p.y)&&
   Number.isSafeInteger(p.w)&&Number.isSafeInteger(p.h)&&p.dpr===1&&p.w>=400&&p.w<=3000&&p.h>=300&&p.h<=2500&&
   p.x>=0&&p.x<p.w&&p.y>=0&&p.y<p.h&&Array.isArray(r)&&r.length===4&&r.every(Number.isFinite)
}
export function sameTarget(before,after) {
 return validTarget(before)&&validTarget(after,true)&&before.index===after.index&&
   JSON.stringify(before.point)===JSON.stringify(after.point)&&JSON.stringify(before.rect)===JSON.stringify(after.rect)&&
   JSON.stringify(before.selection)===JSON.stringify(after.selection)
}

// The child writes ready then result as newline-delimited JSON. Only send the
// one GO token after exact DOM revalidation. Bound all frames and terminate the
// helper on any transport/validation error. Never assume a successful click.
export async function exchangeHandoff(child,request,{revalidate,timeoutMs=40000,requireGeometry=false}) {
 const state={phase:'helper-start',ready:false,postReadyTargetVerified:false,goSent:false,helperClosed:false,
   helperExitCodeZero:false,progressCount:0,diagnostics:null,failure:null,receipt:null}
 if(requireGeometry){state.geometry=null;state.cancelIdentity=[]}
 let raw='',bytes=0,frames=[],fault=null,ended=false,exitCode=null,wake=null,readySeen=false,finalSeen=false
 let interrupt
 const interrupted=new Promise(resolve=>{interrupt=resolve})
 const notify=()=>{wake?.();wake=null}
 const fail=code=>{if(!fault){fault=code;interrupt();notify()}}
 const onData=b=>{
   bytes+=b.length
   if(bytes>24576){fail('native-receipt-bound');return}
   raw+=b.toString()
   for(let i=raw.indexOf('\n');i>=0;i=raw.indexOf('\n')){
     const line=raw.slice(0,i);raw=raw.slice(i+1)
     try{
       if(!line||finalSeen)throw 0
       const frame=JSON.parse(line)
       if(frame.kind==='progress'){
         const d=diagnostics(frame.diagnostics)
         if(Object.keys(frame).length!==2||!d||state.progressCount>=32||
           (!state.goSent&&(readySeen||!['admit','preopen-main','preopen-pointer','ready'].includes(d.stage)||
             d.flags.goReceived||d.flags.clickAttempted||d.flags.clickReturned)))throw 0
         state.progressCount++;state.diagnostics=d
       }else if(frame.kind==='geometry'){
         const g=nativeGeometry(frame.geometry)
         if(!requireGeometry||state.geometry!==null||readySeen||state.goSent||state.diagnostics?.stage!=='preopen-pointer'||Object.keys(frame).length!==2||!g)throw 0
         state.geometry=g
       }else if(frame.kind==='cancel-identity'){
         const proof=cancelIdentity(frame.identity),i=state.cancelIdentity?.length
         if(!requireGeometry||!state.goSent||Object.keys(frame).length!==2||!proof||i>=CANCEL_PHASES.length||
           proof.phase!==CANCEL_PHASES[i]||state.diagnostics?.stage!==CANCEL_STAGE[i])throw 0
         state.cancelIdentity.push(proof)
       }else{
         if(frame.kind==='ready'){if(readySeen||state.goSent)throw 0;readySeen=true}
         else if(frame.kind==='result')finalSeen=true
         else throw 0
         if(frames.length>=2)throw 0
         frames.push(frame);notify()
       }
     }
     catch{fail('native-protocol');return}
   }
 }
 child.stdout.on('data',onData)
 child.on('error',()=>fail('native-probe-start'))
 child.stdin.on('error',()=>fail('native-probe-input'))
 child.on('close',code=>{ended=true;exitCode=code;state.helperClosed=true;state.helperExitCodeZero=code===0;if(raw.trim())fail('native-protocol');notify()})
 const timer=setTimeout(()=>fail('native-probe-timeout'),timeoutMs)
 const signal=()=>new Promise(resolve=>{wake=resolve})
 const take=async()=>{while(!frames.length){if(fault)throw Error(fault);if(ended)throw Error('native-probe-close');await signal()}if(fault)throw Error(fault);return frames.shift()}
 const waitClosed=async()=>{while(!ended){if(fault)throw Error(fault);await signal()}if(fault)throw Error(fault)}
 try{
   state.phase='helper-ready'
   const input=JSON.stringify(request)+'\n'
   if(Buffer.byteLength(input)>16384)throw Error('native-probe-input')
   child.stdin.write(input)
   const first=await take()
   if(first.kind==='result'){
     const result=resultFrame(first,false);if(!result||result.ok)throw Error('native-protocol')
     await waitClosed();if(exitCode===0||frames.length)throw Error('native-protocol')
     state.diagnostics=result.diagnostics;state.failure=result.failure
   }else{
     const ready=readyFrame(first);if(!ready||requireGeometry&&!clickGeometry(state.geometry))throw Error('native-protocol')
     state.ready=true;state.diagnostics=ready;state.phase='driver-recheck'
     let verified
     try{verified=await Promise.race([revalidate(),interrupted.then(()=>{throw Error(fault||'native-probe-timeout')})])}
     catch(error){throw Error(cleanFailure(error))}
     if(!verified)throw Error('target-changed-after-ready')
     state.postReadyTargetVerified=true
     if(fault||ended||frames.length)throw Error(fault||'native-protocol')
     state.phase='native-open'
     // Mark intention before writing, conservatively treating pipe-write
     // failure as an uncertain native click. There is deliberately no retry.
     state.goSent=true;child.stdin.end('open\n')
     const final=await take(),result=resultFrame(final,true)
     if(!result||result.ok&&requireGeometry&&(state.cancelIdentity.length!==3||
       !state.cancelIdentity.every(completeCancelIdentity)))throw Error('native-protocol')
     state.diagnostics=result.diagnostics
     await waitClosed()
     if(frames.length||result.ok!==(exitCode===0))throw Error('native-protocol')
     if(result.ok){state.phase='complete';state.receipt=result.receipt}
     else{state.phase='native-result';state.failure=result.failure}
   }
 }catch(error){state.failure=cleanFailure(error)}
 finally{
   clearTimeout(timer)
   if(!ended){
     try{child.kill()}catch{}
     for(let i=0;i<30&&!ended;i++)await new Promise(r=>setTimeout(r,100))
     if(!ended)state.failure='native-probe-cleanup'
   }
 }
 return state
}

