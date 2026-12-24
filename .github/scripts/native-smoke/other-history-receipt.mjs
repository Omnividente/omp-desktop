import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='c37f9d0052e9c7476e7d2a535a73c478214e0fb7',tree='5fb8cc364d845d2ba8015b273636fdee071baa88',branch='dot/proof-other-project-identity-search-r3-linux-native'
export const stepsExpected=['seed','launch','host-attached','transport-before','default-eight','exact-file','metadata-routing','ambiguous-id','oversize','held-enter-read','read-close-focus','refresh-body-held','stale-space-no-read','fresh-replacement-read','transport-after','complete']
const caseExpected=Object.freeze({witnessBackendAcl:true,transportCanaries:2,defaultBoundedEight:true,olderExactFilePath:true,unicodeDistinct:true,folderExact:true,recordedModelMatches:true,exactIdRanked:true,ambiguousIdsExplicitOnly:true,oversize4097Rejected:true,trustedNativePaste:true,allResultTextLayoutPresent:true,selectedResultGlyphsVisible:true,keyboardFocusVisible:true,heldEnterReads:1,explicitRefreshes:1,staleHeldSpaceReads:0,replacementExactFreshReads:1,oldNodeDisconnected:true,visibleOriginalAndReplacementTranscript:true,escapeRestoresFocus:true,unexpectedRouteIpc:0,projectSwitches:0,fixtureMutationOnly:true,settingsOtherHistoryUnchanged:true})
const phases=Object.freeze({
 'other-history-transport':'transport-canary','other-history-ipc':'ipc-integrity','other-history-metadata':'metadata-audit','other-history-fixture':'fixture-boundary','other-history-settings':'settings-file-identity','other-history-history':'history-boundary',
 'other-history-home':'home-surface','other-history-default':'default-eight','other-history-exact-file':'exact-file','other-history-query':'query-results','other-history-ambiguous':'ambiguous-id','other-history-focus':'focus','other-history-close':'escape-restore','other-history-engine':'engine','other-history-foreground':'foreground','other-history-paint':'paint',
 'other-history-key-trust':'held-key-trust','other-history-key-order':'held-key-order','other-history-key-read':'held-key-read','other-history-key-repeat':'held-key-repeat','other-history-held-repeat':'held-key-repeat','folder-held-repeat':'held-key-repeat','other-history-keyup':'held-keyup','other-history-refresh-held':'refresh-body-held','other-history-fresh-read':'fresh-replacement-read',
 'clipboard-admission':'paste-admission','clipboard-focus':'paste-focus','clipboard-not-empty':'paste-admission','clipboard-owner':'paste-selection','clipboard-owner-query':'paste-selection','clipboard-selection':'paste-selection','clipboard-delivery':'paste-delivery','clipboard-cleanup':'cleanup','other-history-paste-focus':'paste-focus','other-history-paste-delivery':'paste-delivery','other-history-cleanup':'cleanup',
 'click-target':'driver-action','gtk-element':'driver-action','gtk-foreground':'foreground','driver-request':'driver-action','cdp-command':'driver-action','webview-evaluation':'driver-action','webview-listener':'host-attach','webview-page':'host-attach','webkit-listener':'host-attach','gtk-ready':'host-attach','desktop-shutdown':'cleanup','shutdown':'cleanup'
})
const allowedPhases=new Set([...Object.values(phases),'other-native-step','cleanup'])
export function failurePhase(message){return Object.hasOwn(phases,message)?phases[message]:'other-native-step'}
export function applyCleanupFailure(result){
 result.status='failed';result.cleanupFailed=true;result.failurePhase??='cleanup'
}
export function safeCleanupFailure(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&typeof raw.cleanupFailed==='boolean'?raw.cleanupFailed:null
}
export function safeFailurePhase(id,raw){
 return raw?.status==='failed'&&Object.entries(id).every(([k,v])=>raw[k]===v)&&allowedPhases.has(raw.failurePhase)?raw.failurePhase:'unknown'
}
function invariant(v){if(!v)throw Error('invalid-receipt')}
export function identity(e){
 invariant(e.SOURCE_SHA===H&&e.SOURCE_BRANCH===branch&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&/^\d{1,20}$/.test(e.GITHUB_RUN_ID)&&e.RUNNER_OS==='Linux')
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'OtherProjectIdentitySearch',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine=e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 const verified={...id,status:'passed',cases:[{...caseExpected}],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion}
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
if(process.argv[1]&&process.argv[1].endsWith('other-history-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
