import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='c35edcf482fd15872e5f99d17ac7bf6f5ac923e2',tree='fe52c7366c1abf9bb2ea9e3c1be1c47d2a005f5d',branch='dot/proof-saved-schedules-all-projects-r2-native'
export const stepsExpected=['seed','launch','host-attached','transport-before','current','all-visible','last-reachable','current-reset','escape-restore','reopen-current','transport-after','complete']
const caseExpected=Object.freeze({witnessBackendAcl:true,transportCanaries:2,visibleProjects:24,currentRows:1,allRows:24,exactDueOrderCountPaths:true,earliestScheduleOnly:true,distinctSameNameProjects:true,independentSharedId:true,visibleMissingDirectory:true,hiddenAliasAmbiguousCancelledInvalidUnknownOmitted:true,promptBodiesAbsent:true,allRowTextLayoutPresent:true,firstLastGlyphsVisible:true,nativeLabelTextVisible:true,lastRowReachable:true,nativeLabelAndFocus:true,escapeFromSelectKeepsModal:true,currentResetAndReopen:true,escapeRestoresTrigger:true,unexpectedRouteIpc:0,additionalBootstrapOrSessionReads:0,projectSwitches:0,settingsHistoryUnchanged:true})
const phases=Object.freeze({
 'schedules-transport':'transport-canary','schedules-ipc':'ipc-integrity','schedules-metadata':'metadata-audit','schedules-fixture':'fixture-boundary','schedules-settings':'settings-file-identity','schedules-history':'history-boundary',
 'schedules-home':'home-surface','schedules-current':'current-scope','schedules-all':'all-visible-scope','schedules-last':'last-row-reachability','schedules-focus':'focus','schedules-close':'escape-restore','schedules-engine':'engine','schedules-foreground':'foreground','schedules-paint':'paint',
 'click-target':'driver-action','gtk-element':'driver-action','gtk-foreground':'foreground','driver-request':'driver-action','cdp-command':'driver-action','webview-evaluation':'driver-action','webview-listener':'host-attach','webview-page':'host-attach','webkit-listener':'host-attach','gtk-ready':'host-attach','desktop-shutdown':'cleanup','shutdown':'cleanup'
})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&['Windows','Linux'].includes(e.RUNNER_OS))
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'SavedSchedulesAllProjects',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine=e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 const verified={...id,status:'passed',cases:[{...caseExpected}],officialCliExecuted:false,pty:false,installer:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion}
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
if(process.argv[1]&&process.argv[1].endsWith('schedules-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
