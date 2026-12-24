import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='c21d376f9aa768f9ac11e9d3c3170f29a01e8fbc',tree='c2a288f71976f7e4df88896ccf1a56fcd22a8e58',branch='dot/proof-same-session-answer-comparison-native'
export const stepsExpected=["seed","launch","host-attached","transport-before","sole-zero-read","captured-ab-bounded","captured-c","arrival-stable","sole-opener-restored","legacy-two-exact","mouse-aba-no-read","space-freshness-no-read","held-enter-old-ignored","fresh-explicit-once","stale-header-refused","transport-after","complete"]
export const caseExpected=Object.freeze({witnessBackendAcl:true,transportCanaries:2,actualPreviewReads:6,recentPreviewReads:4,legacyPreviewReads:2,actualBootstrapRefreshes:5,exactBoundedEight:true,actualUtf8Cropping:true,actualOlderAndPartial:true,exactDistinctOrdinals:true,recordedModelTokensTiming:true,zeroSelectionReads:true,soleOpenerArrivalIdentity:true,visibleEscapeFocus:true,actualHeldMouseABA:true,actualHeldSpaceFreshness:true,actualHeldEnterOldIgnored:true,freshExplicitOnce:true,actualStaleHeaderRefused:true,fixtureChangesOnly:true,unexpectedRouteIpc:0})
const phases=Object.freeze({"same-answer-admission":"admission","same-answer-product":"product","same-answer-transport":"transport","same-answer-ipc":"ipc","same-answer-event-receiver":"event-receiver","same-answer-events":"events","same-answer-metadata":"metadata","same-answer-fixture":"fixture","same-answer-settings":"settings","same-answer-history":"history","same-answer-home":"home","same-answer-paint":"paint","same-answer-focus":"focus","same-answer-glyph":"glyph","same-answer-selection":"selection","same-answer-sole":"sole","same-answer-capture":"capture","same-answer-ordinal":"ordinal","same-answer-answer":"answer","same-answer-tokens":"tokens","same-answer-timing":"timing","same-answer-partial":"partial","same-answer-arrival":"arrival","same-answer-opener":"opener","same-answer-close":"close","same-answer-legacy-mode":"legacy-mode","same-answer-legacy":"legacy","same-answer-single":"single","same-answer-gesture":"gesture","same-answer-aba":"aba","same-answer-freshness":"freshness","same-answer-old-response":"old-response","same-answer-hold-state":"hold-state","same-answer-stale":"stale","same-answer-cleanup":"cleanup","same-answer-engine":"engine","same-answer-foreground":"foreground","same-answer-mouse-target":"mouse-target","same-answer-held-mouse":"held-mouse","same-answer-ipc-protocol-fallback":"protocol-fallback","same-answer-ipc-response-header":"response-header","same-answer-ipc-duplicate-response":"duplicate-response","same-answer-ipc-response-body":"response-body","same-answer-ipc-canary":"canary","same-answer-ipc-transport":"transport","same-answer-ipc-dispatch":"dispatch","same-answer-ipc-background-bound":"background-bound","same-answer-ipc-metadata-shape":"metadata-shape","same-answer-ipc-refresh-shape":"refresh-shape","same-answer-ipc-refresh-body":"refresh-body","same-answer-ipc-unarmed-read":"unarmed-read","same-answer-ipc-read-shape":"read-shape","same-answer-ipc-read-body":"read-body","same-answer-ipc-hold-state":"hold-state","same-answer-ipc-pointer-trust":"pointer-trust","same-answer-ipc-gesture-trust":"gesture-trust","same-answer-ipc-unknown-command":"unknown-command","folder-held-repeat":"held-enter","other-history-held-repeat":"held-space","click-target":"driver-action","gtk-element":"driver-action","gtk-foreground":"foreground","driver-request":"driver-action","cdp-command":"driver-action","webview-evaluation":"driver-action","webview-listener":"host-attach","webview-page":"host-attach","webkit-listener":"host-attach","gtk-ready":"host-attach","desktop-shutdown":"cleanup","shutdown":"cleanup"})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function applyCleanupFailure(result){result.status='failed';result.cleanupFailed=true;result.failurePhase??='cleanup'}
export function safeCleanupFailure(id,raw){return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&typeof raw.cleanupFailed==='boolean'?raw.cleanupFailed:null}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
const focusFields=Object.freeze(['afterScroll','documentFocused','homeReady','projectIdentity','modalClosed','openerFocused','openerVisible','openerGlyph','openerEnabled','outlineStyle','outlineWidth','outlineOffset','outlineColor','outlineBounds','outlineSides','outlineContrast','focusVisible'])
export function validFocusRestore(v){return v!==null&&typeof v==='object'&&!Array.isArray(v)&&equal(Object.keys(v).sort(),[...focusFields].sort())&&focusFields.every(k=>typeof v[k]==='boolean')}
export function focusRestorePass(v){return validFocusRestore(v)&&focusFields.every(k=>k==='focusVisible'||v[k]===true)}
export function safeFailureRestore(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&validFocusRestore(raw.focusRestore)?Object.fromEntries(focusFields.map(k=>[k,raw.focusRestore[k]])):null
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&['Windows','Linux'].includes(e.RUNNER_OS))
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'SameSessionAnswerComparison',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine=e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 invariant(focusRestorePass(r?.focusRestore))
 const verified={...id,status:'passed',cases:[{...caseExpected}],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion,focusRestore:Object.fromEntries(focusFields.map(k=>[k,r.focusRestore[k]]))}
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
 let status='failed',receipt={...id,status:'failed',failure:'invalid-or-incomplete-witness',lastStage:'unknown',failurePhase:'unknown',cleanupFailed:null,focusRestore:null},steps=[]
 try{
  const log=boundedJson(join(dir,'native-diagnostics/steps.json'));receipt.lastStage=lastKnownStage(log)
  const data=boundedJson(join(dir,'native-evidence/result.json'))
  receipt.failurePhase=safeFailurePhase(id,data);receipt.cleanupFailed=safeCleanupFailure(id,data);receipt.focusRestore=safeFailureRestore(id,data)
  const admitted=admit(e,data,log);receipt=admitted.receipt;steps=admitted.steps;status='passed'
 }catch{/* No source values, error stack, raw logs or unexpected JSON keys leave this script. */}
 writeFileSync(join(staged,'result.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600})
 writeFileSync(join(staged,'steps.json'),JSON.stringify(steps,null,2),{flag:'wx',mode:0o600})
 appendFileSync(e.GITHUB_OUTPUT,'safe=true\n')
 if(status!=='passed')process.exitCode=1
}
if(process.argv[1]&&process.argv[1].endsWith('same-answer-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
