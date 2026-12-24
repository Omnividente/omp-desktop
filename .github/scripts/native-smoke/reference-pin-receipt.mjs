import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='fe7708d29a37ec41443ce9d749ed457c34164563',tree='59b948bfe3b17841e721b2219110d37c43ce7df0',branch='dot/proof-reference-pins-linux-r3'
export const stepsExpected=["seed","launch","host-attached","transport-before","two-pins","mixed-old-release-no-write","reopen-jump-no-read","explicit-remove","actual-partial-no-pin","malformed-storage-unchanged","cross-star-cap-release-no-write","fresh-pin-once","transport-after","complete"]
export const caseExpected=Object.freeze({witnessBackendAcl:true,transportCanaries:2,actualTranscriptReads:5,exactCompleteSourceIds:true,exactExplicitMetadataWrites:7,v2SeedOperations:2,legacyV1FixtureSeed:true,legacyV1ByteIdentical:true,metadataOnly:true,twoPins:true,reopenAndExactJump:true,partialNoPin:true,malformedStorageNoWrite:true,sameStarMixedOldReleaseNoWrite:true,crossStarCapReleaseNoWrite:true,capacity127ThenFresh128:true,newStarFocusedVisibleContrast:true,unrelatedStarStable:true,fixtureReadOnlyExceptControlledPartial:true,unexpectedRouteIpc:0})
const phases=Object.freeze({"reference-pin-admission":"admission","reference-pin-product":"product","reference-pin-transport":"transport","reference-pin-ipc":"ipc","reference-pin-metadata":"metadata","reference-pin-fixture":"fixture","reference-pin-settings":"settings","reference-pin-history":"history","reference-pin-home":"home","reference-pin-paint":"paint","reference-pin-focus":"focus","reference-pin-glyph":"glyph","reference-pin-storage":"storage","reference-pin-reader":"reader","reference-pin-legacy":"legacy","reference-pin-chooser":"chooser","reference-pin-jump":"jump","reference-pin-partial":"partial","reference-pin-invalid":"invalid","reference-pin-manager":"manager","reference-pin-gesture":"gesture","reference-pin-close":"close","reference-pin-cleanup":"cleanup","reference-pin-engine":"engine","reference-pin-foreground":"foreground","reference-pin-mouse-target":"mouse-target","reference-pin-held-mouse":"held-mouse","reference-pin-ipc-protocol-fallback":"protocol-fallback","reference-pin-ipc-response-header":"response-header","reference-pin-ipc-duplicate-response":"duplicate-response","reference-pin-ipc-response-body":"response-body","reference-pin-ipc-canary":"canary","reference-pin-ipc-transport":"transport","reference-pin-ipc-dispatch":"dispatch","reference-pin-ipc-background-bound":"background-bound","reference-pin-ipc-metadata-shape":"metadata-shape","reference-pin-ipc-read-shape":"read-shape","reference-pin-ipc-read-body":"read-body","reference-pin-ipc-gesture-trust":"gesture-trust","reference-pin-ipc-unknown-command":"unknown-command","click-target":"driver-action","gtk-element":"driver-action","gtk-foreground":"foreground","driver-request":"driver-action","cdp-command":"driver-action","webview-evaluation":"driver-action","webview-listener":"host-attach","webview-page":"host-attach","webkit-listener":"host-attach","gtk-ready":"host-attach","desktop-shutdown":"cleanup","shutdown":"cleanup"})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function applyCleanupFailure(result){result.status='failed';result.cleanupFailed=true;result.failurePhase??='cleanup'}
export function safeCleanupFailure(id,raw){return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&typeof raw.cleanupFailed==='boolean'?raw.cleanupFailed:null}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
const focusFields=Object.freeze(["documentFocused","modalOpen","exactStar","starFocused","starVisible","starIcon","starEnabled","focusVisible","outlineStyle","outlineWidth","outlineOffset","outlineColor","outlineBounds","outlineSides","outlineContrast"])
export function validFocusRestore(v){return v!==null&&typeof v==='object'&&!Array.isArray(v)&&equal(Object.keys(v).sort(),[...focusFields].sort())&&focusFields.every(k=>typeof v[k]==='boolean')}
export function focusRestorePass(v){return validFocusRestore(v)&&focusFields.every(k=>v[k]===true)}
export function safeFailureRestore(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&validFocusRestore(raw.focusRestore)?Object.fromEntries(focusFields.map(k=>[k,raw.focusRestore[k]])):null
}
const readerPhases=Object.freeze(['initial','reopen','partial-refresh','malformed-storage','capacity'])
const readerFields=Object.freeze(['documentFocused','zeroTerminals','activeProject','projectPaths','modalOpen','modalValid','titleExact','pathExact','rowCount','orderedIndices','row0','row1','roleCategory','ownedPlain','paragraphInnerText','paragraphTextContent','containerTextContent','containerInnerText','paragraphLayout','paragraphContrast','ownedStars','starCount'])
export function validReaderChecks(v){
 if(v===null||typeof v!=='object'||Array.isArray(v))return false
 const keys=Object.keys(v)
 return keys.length<=readerPhases.length&&equal(keys,readerPhases.slice(0,keys.length))&&keys.every(name=>{
  const c=v[name]
  return c!==null&&typeof c==='object'&&!Array.isArray(c)&&equal(Object.keys(c).sort(),[...readerFields].sort())&&readerFields.every(k=>typeof c[k]==='boolean')
 })
}
export function readerChecksPass(v){return validReaderChecks(v)&&Object.keys(v).length===readerPhases.length&&readerPhases.every(name=>readerFields.every(k=>v[name][k]===true))}
export function safeFailureReaders(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&validReaderChecks(raw.readerChecks)?Object.fromEntries(Object.keys(raw.readerChecks).map(name=>[name,Object.fromEntries(readerFields.map(k=>[k,raw.readerChecks[name][k]]))])):null
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&e.RUNNER_OS==='Linux')
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'ReferencePins',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine='WebKitGTK'
 invariant(r?.engineVersion==='2.52.6-0ubuntu0.24.04.2'&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 invariant(focusRestorePass(r?.focusRestore)&&readerChecksPass(r?.readerChecks))
 const noops=r?.cases?.[0]?.reminderNoops;invariant(Number.isSafeInteger(noops)&&noops>=0&&noops<=512)
 const verified={...id,status:'passed',cases:[{...caseExpected,reminderNoops:noops}],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion,focusRestore:Object.fromEntries(focusFields.map(k=>[k,r.focusRestore[k]])),readerChecks:Object.fromEntries(readerPhases.map(name=>[name,Object.fromEntries(readerFields.map(k=>[k,r.readerChecks[name][k]]))]))}
 invariant(equal(r,verified))
 invariant(Array.isArray(steps)&&equal(steps.map(s=>s.step),stepsExpected)&&steps.every(s=>Object.keys(s).length===2&&Number.isSafeInteger(s.elapsedMs)&&s.elapsedMs>=0&&s.elapsedMs<=600000))
 invariant(steps.every((s,i)=>i===0||s.elapsedMs>=steps[i-1].elapsedMs))
 return {receipt:verified,steps:stepsExpected.map((step,i)=>({step,elapsedMs:steps[i].elapsedMs}))}
}
export function boundedJson(path){
 const bytes=readEvidence(path,65536);invariant(bytes!==null)
 const text=bytes.toString('utf8'),data=JSON.parse(text);invariant(JSON.stringify(data,null,2)===text);return data
}
export function lastKnownStage(raw){
 if(!Array.isArray(raw))return 'unknown'
 let i=0
 for(const x of raw){
  if(x?.step===stepsExpected[i])i++
  else break
 }
 return i?stepsExpected[i-1]:'unknown'
}
function main(){
 const e=process.env,id=identity(e),dir=realpathSync(e.RUNNER_TEMP)
 invariant(dir.toLowerCase()===e.RUNNER_TEMP.toLowerCase())
 const staged=join(dir,'native-staged')
 mkdirSync(staged,{mode:0o700});invariant(lstatSync(staged).isDirectory()&&realpathSync(staged).toLowerCase()===staged.toLowerCase())
 let status='failed',receipt={...id,status:'failed',failure:'invalid-or-incomplete-witness',lastStage:'unknown',failurePhase:'unknown',cleanupFailed:null,focusRestore:null,readerChecks:null},steps=[]
 try{
  const log=boundedJson(join(dir,'native-diagnostics/steps.json'));receipt.lastStage=lastKnownStage(log)
  const data=boundedJson(join(dir,'native-evidence/result.json'))
  receipt.failurePhase=safeFailurePhase(id,data);receipt.cleanupFailed=safeCleanupFailure(id,data);receipt.focusRestore=safeFailureRestore(id,data);receipt.readerChecks=safeFailureReaders(id,data)
  const admitted=admit(e,data,log);receipt=admitted.receipt;steps=admitted.steps;status='passed'
 }catch{/* No source values, error stack, raw logs or unexpected JSON keys leave this script. */}
 writeFileSync(join(staged,'result.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600})
 writeFileSync(join(staged,'steps.json'),JSON.stringify(steps,null,2),{flag:'wx',mode:0o600})
 appendFileSync(e.GITHUB_OUTPUT,'safe=true\n')
 if(status!=='passed')process.exitCode=1
}
if(process.argv[1]&&process.argv[1].endsWith('reference-pin-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
