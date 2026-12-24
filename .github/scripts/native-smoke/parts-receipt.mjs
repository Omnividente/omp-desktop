import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='6afe7cabdd6b79c413c3a6fa6b07cdabc829bd5b',tree='8c43b7bdcdfa93aaa2d77bffdbdb43b0ef8de799',branch='dot/proof-transcript-parts-search-r1-linux-witness2'
export const stepsExpected=['seed','launch','host-attached','overview','current-match','held-batch-no-match','far-match','back-cancelled','stale-refused','fresh-same-page','complete']
const caseExpected=Object.freeze({
 actualRustPaging:true,partsBefore:22,partsAfter:23,overviewReads:2,pageReads:12,
 currentPartExtraReads:0,heldEnterBatchReads:4,repeatAfterBatchCommit:true,adjacentExactCursors:true,
 noMatchRetainsCurrent:true,continuationReads:1,adoptedFetchedPageWithoutReread:true,visibleExactLiteral:true,
 manualNumberJump:true,backCancelsSuccessor:true,oldSnapshotRefused:true,freshSamePageAccepted:true,
 overviewQueryRetained:true,settingsOtherHistoryUnchanged:true,driverOnlyOneByteAppend:true,
 configWrites:0,projectFilesOpened:0,ptyStarted:0
})
const phases=Object.freeze({
 'parts-metadata':'metadata-audit','parts-fixture':'fixture-boundary','parts-settings':'settings-file-identity','parts-history':'history-boundary',
 'parts-home':'home-surface','parts-overview':'overview','parts-body':'real-response-body','parts-ipc':'ipc-integrity',
 'parts-arm':'ipc-arm','parts-current-match':'current-part-match','parts-held-enter':'trusted-enter','parts-held-repeat':'held-committed-repeat-missing','parts-held-keyup':'held-keyup-missing','parts-held-order':'held-key-order','parts-held-trust':'held-trust','parts-held-focus':'held-focus','parts-held-ipc':'held-ipc-or-extra',
 'parts-first-batch':'first-batch','parts-far-match':'far-match','parts-focus':'focus','parts-number-jump':'number-jump',
 'parts-hold':'pending-body','parts-back':'back-cancel','parts-stale':'stale-refusal','parts-fresh':'fresh-snapshot',
 'parts-mutation':'fixture-mutation','parts-engine':'engine','parts-foreground':'foreground','parts-paint':'paint',
 'click-target':'driver-action','gtk-element':'driver-action','gtk-foreground':'foreground','driver-request':'driver-action',
 'cdp-command':'driver-action','webview-evaluation':'driver-action','webview-listener':'host-attach','webview-page':'host-attach',
 'webkit-listener':'host-attach','gtk-ready':'host-attach','desktop-shutdown':'cleanup','shutdown':'cleanup'
})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&e.RUNNER_OS==='Linux')
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'TranscriptPartsSearch',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine=e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 const verified={...id,status:'passed',cases:[caseExpected],officialCliExecuted:false,pty:false,installer:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion}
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
 let status='failed',receipt={...id,status:'failed',failure:'invalid-or-incomplete-witness',lastStage:'unknown',failurePhase:'unknown'},steps=[]
 try{
  const log=boundedJson(join(dir,'native-diagnostics/steps.json'));receipt.lastStage=lastKnownStage(log)
  const data=boundedJson(join(dir,'native-evidence/result.json'))
  receipt.failurePhase=safeFailurePhase(id,data)
  const admitted=admit(e,data,log);receipt=admitted.receipt;steps=admitted.steps;status='passed'
 }catch{/* No source values, error stack, raw logs or unexpected JSON keys leave this script. */}
 writeFileSync(join(staged,'result.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600})
 writeFileSync(join(staged,'steps.json'),JSON.stringify(steps,null,2),{flag:'wx',mode:0o600})
 appendFileSync(e.GITHUB_OUTPUT,'safe=true\n')
 if(status!=='passed')process.exitCode=1
}
if(process.argv[1]&&process.argv[1].endsWith('parts-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
