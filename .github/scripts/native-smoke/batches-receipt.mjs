import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='e4933c6914d8e58b7d225dc97294d46ad66d4531',tree='e92d22bc5d3534bdbfa8805e12e454a61cf2747d',branch='dot/proof-project-file-journal-batches-r2-native'
export const stepsExpected=['seed','launch','host-attached','first-eight','held-older-eight','final-one','old-edit','cap-twenty-four','cancelled-pending','complete']
const caseExpected=Object.freeze({
 actualRustJournals:true,eligibleSessions:17,explicitBatchSizes:[8,8,1],summaryReads:26,editReads:1,
 exactSessionPathLiteralRevision:true,rangeAndRemaining:true,heldOlderSingleBatch:true,trustedRepeatAfterCommit:true,
 freshSpaceFinalBatch:true,finalFocusQuery:true,oldestOnlyMatch:true,visibleExactLiteral:true,
 restartReplacesResults:true,cap24of25:true,collapseCancelsSuccessor:true,settingsHistoryUnchanged:true,
 projectFilesOpened:0,transcriptsOpened:0,ptyStarted:0,configWrites:0
})
const phases=Object.freeze({
 'batches-metadata':'metadata-audit','batches-fixture':'fixture-boundary','batches-settings':'settings-file-identity','batches-history':'history-boundary',
 'batches-home':'home-surface','batches-body':'real-response-body','batches-ipc':'ipc-integrity','batches-arm':'ipc-arm',
 'batches-first':'first-batch','batches-second':'second-batch','batches-final':'final-batch','batches-edit':'recorded-edit','batches-cap':'match-cap',
 'batches-focus':'focus','batches-held-repeat':'held-committed-repeat-missing','batches-held-keyup':'held-keyup-missing',
 'batches-held-order':'held-key-order','batches-held-trust':'held-trust','batches-held-focus':'held-focus','batches-held-ipc':'held-ipc-or-extra',
 'batches-cancel':'pending-cancel','batches-engine':'engine','batches-foreground':'foreground','batches-paint':'paint',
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
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&['Windows','Linux'].includes(e.RUNNER_OS))
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'ProjectFileJournalBatches',sourceTree:tree}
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
if(process.argv[1]&&process.argv[1].endsWith('batches-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
