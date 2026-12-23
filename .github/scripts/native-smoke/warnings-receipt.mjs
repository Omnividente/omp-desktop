import {admitAxFailure} from './warnings-ax.mjs'
import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='a8d8445d4e642af5a1b6e84972dc3cce877e640b',tree='b2f5f56100cc2910e6208690065d4c7e8a37b6bb',branch='dot/proof-warning-disclosure-r4-native'
export const stepsExpected=['seed','launch','collapsed','opened-and-revealed','delayed-reorder','shifted-focus','refresh-focus','finished-ui','complete']
const caseExpected=Object.freeze({
 nativeScanner:true,paintedKeyboardFocus:true,paintedWarningRecoveryFocus:['reordered','shifted','removed-trigger','retry-after-refresh'],mainFallbackFocusAndGeometry:true,collapsedRailFixture:true,scopedAccessibleDisclosure:true,ownedHiddenPanel:true,explicitAriaRowDescriptions:true,bodyAndBusyCommitBarrier:true,heldHeadersCannotPass:true,
 oneDelayedSyntheticOrder:true,sameVisibleNodeAfterReorder:true,malformedFileCounts:[505,504,505,504,5,0,1,0],unopenedWarningRows:0,openedPathsAndMessages:505,
 accessibleClosedWarningRows:0,accessibleFivePositive:5,revealReceipts:2,openerLaunched:false,retryAndMainFocus:true,retainedAfterShift:true,
 visibleTriggerAfterRemoval:true,ordinaryScrollUnchanged:true,bootstrapAfterInitial:11,settingsAndHistoryUnchanged:true,localProofCapability:'opener-removed'
})
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&['Windows','Linux'].includes(e.RUNNER_OS))
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'Warnings',sourceTree:tree}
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
export function boundedAxFailure(id,data,steps){
 if(data?.status!=='failed'||!Object.keys(id).every(k=>data[k]===id[k]))return undefined
 const stage=lastKnownStage(steps),f=admitAxFailure(data.failure)
 // Only the two checkpoints from which the three AX calls can run are admissible.
 if(!f)return undefined
 if(stage==='collapsed'&&f.startsWith('warnings-ax-closed-many-'))return f
 if(stage==='refresh-focus'&&(f.startsWith('warnings-ax-opened-five-')||f.startsWith('warnings-ax-closed-five-')))return f
 return undefined
}
function main(){
 const e=process.env,id=identity(e),dir=realpathSync(e.RUNNER_TEMP)
 invariant(dir.toLowerCase()===e.RUNNER_TEMP.toLowerCase())
 const staged=join(dir,'native-staged')
 mkdirSync(staged,{mode:0o700});invariant(lstatSync(staged).isDirectory()&&realpathSync(staged).toLowerCase()===staged.toLowerCase())
 let status='failed',receipt={...id,status:'failed',failure:'invalid-or-incomplete-witness',lastStage:'unknown'},steps=[]
 try{
  const log=boundedJson(join(dir,'native-diagnostics/steps.json'));receipt.lastStage=lastKnownStage(log)
  const data=boundedJson(join(dir,'native-evidence/result.json'))
  receipt.failure=boundedAxFailure(id,data,log)??receipt.failure
  const admitted=admit(e,data,log);receipt=admitted.receipt;steps=admitted.steps;status='passed'
 }catch{/* No source values, error stack, raw logs or unexpected JSON keys leave this script. */}
 writeFileSync(join(staged,'result.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600})
 writeFileSync(join(staged,'steps.json'),JSON.stringify(steps,null,2),{flag:'wx',mode:0o600})
 appendFileSync(e.GITHUB_OUTPUT,'safe=true\n')
 if(status!=='passed')process.exitCode=1
}
if(process.argv[1]&&process.argv[1].endsWith('warnings-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
