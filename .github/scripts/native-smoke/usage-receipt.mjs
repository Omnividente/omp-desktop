import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='6434f5a89ad368416cd72d26aaacf0b034c90afb',tree='b25160eb7057a58fd6b335b8b5bb3788d04117bb',branch='dot/proof-usage-report-age-r1-native'
export const stepsExpected=['seed','launch','host-attached','settings-opened','initial-mixed','retained-old-after-refresh','fresh-account-only','complete']
const caseExpected=Object.freeze({
 actualRustUsage:true,syntheticAccounts:6,reportingAccounts:5,initialOld:1,initialUnknown:3,unreportedIgnored:true,
 reportTimeSeparate:true,foldedBadgesVisible:true,oldFetchedAtRetainedAfterRefresh:true,newerFetchedAtClearedOnlyAffected:true,
 routeStatusPercentUnchanged:true,initialLoads:1,explicitRefreshes:2,usageInvalidations:2,modelRefreshes:3,
 clockTriggeredConfigReads:0,configWrites:0,settingsWrites:0,ptyStarted:0,settingsHistoryUnchanged:true
})
const phases=Object.freeze({
 'usage-audit':'command-audit','usage-fixture':'fixture-boundary','usage-settings':'settings-file-identity','usage-history':'history-boundary',
 'usage-home':'home-surface','usage-settings-surface':'settings-surface','usage-initial':'initial-mixed','usage-folded-badge':'folded-badge',
 'usage-transport':'ipc-observer','usage-refresh-armed':'ipc-arm','usage-refresh-ready':'refresh-cooldown','usage-refresh-body':'ipc-body',
 'usage-refresh-commit':'ui-commit','usage-route':'route-status-percent','usage-clock':'clock-triggered-io','usage-engine':'engine',
 'usage-foreground':'foreground','usage-paint':'paint','click-target':'driver-action','gtk-element':'driver-action','gtk-foreground':'foreground',
 'driver-request':'driver-action','cdp-command':'driver-action','webview-evaluation':'driver-action',
 'webview-listener':'host-attach','webview-page':'host-attach','webkit-listener':'host-attach','gtk-ready':'host-attach',
 'desktop-shutdown':'cleanup','shutdown':'cleanup'
})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&['Windows','Linux'].includes(e.RUNNER_OS))
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'UsageReportAge',sourceTree:tree}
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
if(process.argv[1]&&process.argv[1].endsWith('usage-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
