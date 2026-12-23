import { indexBytes, corroborate } from './journal.mjs'
export function assert(ok, message){ if(!ok) throw Error(message) }
export const HEAD='06d092ce2677e8c2136b13597d624edb3e5e65a7', TREE='6d0705df4763e1f62eee61bde25335c4fc2d6e2a'
export const CLISHA='9cd33b371410ebbffb362b85fe7243161371a7c3810ce663a2216bc57e8e1936'
export const HOSTSHA='1d25ab7debb48bc8111e5b3010aab1346c2588b21cfbc61726790db879fdf74e'
export const UID=62020
export function checkBuild(receipt, actual, job) {
  assert(receipt?.version===2 && receipt.sha===HEAD && receipt.tree===TREE &&
    receipt.run===job.run && /^[1-9]\d*$/.test(job.run) && receipt.witness===job.witness &&
    /^[a-f0-9]{40}$/.test(job.witness) && receipt.cli===CLISHA && actual.cli===CLISHA &&
    receipt.host===HOSTSHA && actual.host===HOSTSHA && /^[a-f0-9]{64}$/.test(actual.desktop) &&
    receipt.desktop===actual.desktop && receipt.node===actual.node && /^[a-f0-9]{64}$/.test(receipt.node),
    'source build receipt mismatch')
}
export function netPair(outer, inner) {
  assert(/^net:\[[1-9]\d*\]$/.test(outer) && /^net:\[[1-9]\d*\]$/.test(inner) && outer!==inner,'not private network')
}
export function preAction(bytes,indexBefore,receipt,modelReceipt,bound) {
  const idx=indexBytes(bytes), rows=idx.rows.filter(r=>r.v.type==='model_change'||r.v.type==='thinking_level_change'||r.v.type==='retry_fallback_applied')
  // Refuse to skip an intervening model, level or fallback even if DOM still shows old pair.
  assert(idx.header.id===bound.journalId && bytes.subarray(0,indexBefore.length).equals(indexBefore),'pre-input rewrite')
  assert(rows.at(-2)?.end===modelReceipt.selectorThrough && rows.at(-1)?.end===receipt.selectorThrough,'latest stored pair no longer low')
  corroborate(idx,modelReceipt,{...bound,after:0})
  corroborate(idx,receipt,{...bound,after:modelReceipt.selectorThrough})
  assert(modelReceipt.model==='dot-witness/alpha' && receipt.thinkingLevel==='low','expected pair missing')
  return bytes.length
}
export function postAction(bytes, before, result, bound) {
  assert(bytes.length>before.length && bytes.subarray(0,before.length).equals(before),'no fresh post-click extension')
  const idx=indexBytes(bytes)
  const rows=idx.rows.filter(r=>r.start>=before.length && ['model_change','thinking_level_change','retry_fallback_applied'].includes(r.v.type))
  assert(rows.length===1 && rows[0].end===result.selectorThrough && result.kind==='thinkingLevelChange' &&
    result.thinkingLevel==='medium' && result.configuredThinkingLevel==='medium','not sole expected new selector')
  return corroborate(idx,result,{...bound,after:before.length})
}
export function outcome(completed, stopped, canaryClosed, contacts){
  return completed && stopped && canaryClosed && contacts===0 ? 'direct-compatibility-observed' : 'blocked-or-failed'
}
export function finiteReceipt(r){
  return r && Number.isSafeInteger(r.through) && r.through>0 && /^[a-f0-9]{64}$/.test(r.rowSHA256)
}
// Only diagnostic labels are added on negative paths, never a raw string or a success.
const innerPhases=new Set(['host-admission','source-assets','official-catalog','open-webkit',
  'transcript-explicit-resume','owned-live-pty','bind-linux-tty','fresh-official-pair','current-relative-effort'])
export function outerResult(raw,build,rc,clean,phase){
  const failed={status:'blocked-or-failed',scope:'Linux direct compatibility only',reason:'invalid-or-incomplete-inner-receipt'}
  if(clean!=='true')return {...failed,reason:'outer-cleanup-not-confirmed'}
  if(String(rc)!=='0'){
    let stopped;try{if(typeof raw==='string'&&raw.length<=8192)stopped=JSON.parse(raw)}catch{}
    if(stopped?.status==='blocked-or-failed'){
      if(stopped.cleanup==='failed')return {...failed,reason:'inner-cleanup-not-confirmed'}
      if(innerPhases.has(stopped.step))return {...failed,reason:'last-inner-phase:'+stopped.step}
    }
    const beforeInner={'0':'no-private-gui-marker','1':'last-private-phase:gui-entry',
      '2':'last-private-phase:x-ready','3':'last-private-phase:bus-ready'}
    return {...failed,reason:Object.hasOwn(beforeInner,phase)?beforeInner[phase]:'inner-execution-not-confirmed'}
  }
  if(typeof raw!=='string'||raw.length>8192)return failed
  let r;try{r=JSON.parse(raw)}catch{return failed}
  if(!r||r.status!=='direct-compatibility-observed'||r.cleanup||r.fixtureProviderConnections!==0 ||
     r.source!==HEAD||build.sha!==HEAD||r.tree!==TREE||build.tree!==TREE||r.desktop!==build.desktop||
     !/^[a-f0-9]{64}$/.test(r.desktop)||r.cli!==CLISHA||build.cli!==CLISHA||
     r.engine!=='WebKitGTK'||typeof r.version!=='string'||!/^[0-9][0-9A-Za-z.+:~_-]{0,80}$/.test(r.version)||
     ![r.freshModel,r.freshEffort,r.finalEffort].every(finiteReceipt)||
     !(r.freshModel.through<r.freshEffort.through&&r.freshEffort.through<r.finalEffort.through))return failed
  const keep=x=>({through:x.through,rowSHA256:x.rowSHA256})
  return {status:r.status,scope:failed.scope,source:HEAD,tree:TREE,desktop:r.desktop,cli:CLISHA,
    engine:'WebKitGTK',version:r.version,providerConnections:0,freshModel:keep(r.freshModel),freshEffort:keep(r.freshEffort),
    finalEffort:keep(r.finalEffort),serviceCleanup:'complete',
    limitations:'No independent ACK scope; PID snapshots only; ordinary A not causal IPC, window-before-paint, B, pin, Windows or installer.'}
}
if(process.argv[2]==='--publish'){
  const {readFile,lstat,writeFile}=await import('node:fs/promises')
  const [raw,receipt,rc,clean,out,phase]=process.argv.slice(3)
  let result={status:'blocked-or-failed',scope:'Linux direct compatibility only',reason:'unreadable-receipt'}
  try{
    if((await lstat(raw)).size>8192 || (await lstat(receipt)).size>4096)throw Error('oversize')
    result=outerResult(await readFile(raw,'utf8'),JSON.parse(await readFile(receipt,'utf8')),rc,clean,phase)
  }catch{}
  await writeFile(out,JSON.stringify(result)+'\n',{flag:'wx',mode:0o600})
  console.log(result.status)
  process.exitCode=result.status==='direct-compatibility-observed'?0:1
}

// A successful capability run is *not* product evidence. A valid reply can only
// permit moving to the build. The native reporter still requires its own observations.
export function pilotFailure(raw,rc,clean,phase,run,witness){
  if(clean!=='true')return 'pilot-cleanup-not-confirmed'
  if(/^[1-9]\d{0,20}$/.test(run)&&/^[a-f0-9]{40}$/.test(witness)&&String(rc)==='0'&&phase==='3'&&
    raw===JSON.stringify({kind:'facility-pilot-only',run,witness})+'\n')return null
  let row
  try{if(typeof raw==='string' && raw.length<=512)row=JSON.parse(raw)}catch{}
  if(row?.kind==='pilot-refused' && ['host-admission','private-x','private-bus'].includes(row.phase)){
    return 'pilot-last-inner-phase:'+row.phase
  }
  const stages={'0':'pilot-no-private-gui-marker','1':'pilot-last-phase:gui-entry',
    '2':'pilot-last-phase:x-ready','3':'pilot-last-phase:bus-ready'}
  return Object.hasOwn(stages,phase)?stages[phase]:'pilot-incomplete'
}
if(process.argv[2]==='--pilot-verify'){
  const {readFile,lstat,writeFile}=await import('node:fs/promises')
  const [file,rc,clean,phase,dest]=process.argv.slice(3)
  let raw
  try{if((await lstat(file)).size<=512)raw=await readFile(file,'utf8')}catch{}
  const reason=pilotFailure(raw,rc,clean,phase,process.env.GITHUB_RUN_ID,process.env.GITHUB_SHA)
  if(reason!==null){
    await writeFile(dest,JSON.stringify({status:'blocked-or-failed',scope:'Linux direct compatibility only',reason})+'\n',{flag:'wx',mode:0o600})
    console.log(reason);process.exitCode=1
  }else console.log('facility-pilot-only: build admitted, no native observation yet')
}
