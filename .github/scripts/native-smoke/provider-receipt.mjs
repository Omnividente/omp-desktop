import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='7b90ab77921954120a05dafb37ceb7901da2c1e2',tree='b0bc7a3c9df94aa48402b2a850abec2ac8cf0547',branch='dot/proof-provider-identity-r2-native'
export const stepsExpected=["seed","launch","host-attached","acl-custom","transport-before","legacy-start","legacy-bind","legacy-effort","legacy-effort-ack","legacy-model","legacy-restart","restart-effort","restart-model","fresh-preack","fresh-stale","fresh-handoff","handoff-effort","handoff-model","handoff-stale","narrow-keyboard","transport-after","acl-fallback","complete"]
export const caseExpected=Object.freeze({nativeAclCanaries:4,transportCanaries:2,syntheticStarts:2,syntheticRestart:1,syntheticEffortSwitch:1,syntheticEvents:15,normalFixtureReads:5,normalBootstrapRefreshes:5,legacyNoFalseBadge:true,effortOnlyNoBadge:true,sameModelAckNoBadge:true,restartNoFalseBadge:true,modelRecordExactProvider:true,preAckSnapshotEffortPreserved:true,staleScopeAndWatermarkIgnored:true,handoffClearsThenExactModel:true,visibleExactBadgeAndAria:true,narrowKeyboardFocus:true,unexpectedRouteIpc:0,fixtureFilesUnchanged:true})
const phases=Object.freeze({"provider-acl-custom":"acl-custom","provider-transport-before":"transport-before","provider-legacy-start":"legacy-start","provider-legacy-bind":"legacy-bind","provider-legacy-effort":"legacy-effort","provider-legacy-effort-ack":"legacy-effort-ack","provider-legacy-model":"legacy-model","provider-legacy-restart":"legacy-restart","provider-restart-effort":"restart-effort","provider-restart-model":"restart-model","provider-fresh-preack":"fresh-preack","provider-fresh-stale":"fresh-stale","provider-fresh-handoff":"fresh-handoff","provider-handoff-effort":"handoff-effort","provider-handoff-model":"handoff-model","provider-handoff-stale":"handoff-stale","provider-narrow-keyboard":"narrow-keyboard","provider-transport-after":"transport-after","provider-acl-fallback":"acl-fallback","provider-admission":"admission","provider-product":"product","provider-transport":"transport","provider-ipc":"ipc","provider-event-receiver":"event-receiver","provider-events":"events","provider-acl":"acl","provider-metadata":"metadata","provider-fixture":"fixture","provider-settings":"settings","provider-history":"history","provider-home":"home","provider-paint":"paint","provider-focus":"focus","provider-keyboard":"keyboard","provider-narrow":"narrow","provider-cleanup":"cleanup","provider-engine":"engine","provider-foreground":"foreground","provider-ipc-protocol-fallback":"protocol-fallback","provider-ipc-response-header":"response-header","provider-ipc-duplicate-response":"duplicate-response","provider-ipc-response-body":"response-body","provider-ipc-canary":"canary","provider-ipc-resize-shape":"resize-shape","provider-ipc-unarmed-command":"unarmed-command","provider-ipc-synthetic-args":"synthetic-args","provider-ipc-attach-shape":"attach-shape","provider-ipc-detach-shape":"detach-shape","provider-ipc-bootstrap-shape":"bootstrap-shape","provider-ipc-read-shape":"read-shape","provider-ipc-unknown-command":"unknown-command","provider-ipc-event-map":"event-map","provider-ipc-transport":"transport","provider-ipc-background-bound":"background-bound","provider-ipc-metadata-shape":"metadata-shape","click-target":"driver-action","gtk-element":"driver-action","gtk-foreground":"foreground","driver-request":"driver-action","cdp-command":"driver-action","webview-evaluation":"driver-action","webview-listener":"host-attach","webview-page":"host-attach","webkit-listener":"host-attach","gtk-ready":"host-attach","desktop-shutdown":"cleanup","shutdown":"cleanup"})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function applyCleanupFailure(result){result.status='failed';result.cleanupFailed=true;result.failurePhase??='cleanup'}
export function safeCleanupFailure(id,raw){return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&typeof raw.cleanupFailed==='boolean'?raw.cleanupFailed:null}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&['Windows','Linux'].includes(e.RUNNER_OS))
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'ProviderIdentity',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine=e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 const verified={...id,status:'passed',cases:[{...caseExpected}],officialCliExecuted:false,pty:false,installer:false,routingVerified:false,cleanupFailed:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion}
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
 let status='failed',receipt={...id,status:'failed',failure:'invalid-or-incomplete-witness',lastStage:'unknown',failurePhase:'unknown',cleanupFailed:null},steps=[]
 try{
  const log=boundedJson(join(dir,'native-diagnostics/steps.json'));receipt.lastStage=lastKnownStage(log)
  const data=boundedJson(join(dir,'native-evidence/result.json'))
  receipt.failurePhase=safeFailurePhase(id,data);receipt.cleanupFailed=safeCleanupFailure(id,data)
  const admitted=admit(e,data,log);receipt=admitted.receipt;steps=admitted.steps;status='passed'
 }catch{/* No source values, error stack, raw logs or unexpected JSON keys leave this script. */}
 writeFileSync(join(staged,'result.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600})
 writeFileSync(join(staged,'steps.json'),JSON.stringify(steps,null,2),{flag:'wx',mode:0o600})
 appendFileSync(e.GITHUB_OUTPUT,'safe=true\n')
 if(status!=='passed')process.exitCode=1
}
if(process.argv[1]&&process.argv[1].endsWith('provider-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
