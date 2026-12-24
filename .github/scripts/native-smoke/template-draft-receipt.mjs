import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='555eff26350317456e315a103c3b1cbd01b90afa',tree='a7a280da4202c00d0ec16c757df689c7ba07024b',branch='dot/proof-project-template-draft-r3-witness-r4-native'
export const stepsExpected=['seed','launch','host-attached','transport-before','catalog','raw-preview','held-replace','fresh-enter-keep-discard','explicit-save-reopen','blank-large-disabled','boundary-held-replace','stale-space-no-open','transport-after','complete']
const caseExpected=Object.freeze({witnessBackendAcl:true,transportCanaries:2,actualTemplateCatalog:true,actualTemplateReads:6,rawLiteralSource:true,explicitDraftStage:true,heldReplacementEnterRelease:true,freshEditorEnterOnce:true,heldKeepEditingRelease:true,discardPreserved:true,explicitSaveOnly:1,exactProjectDraftStorage:true,otherProjectUnchanged:true,blankDisabled:true,overlimitDisabled:true,boundary16384HeldRelease:true,mixedPointerEnterDeferred:true,staleHeldSpaceNoOpen:true,visibleLabelsAndTextarea:true,visibleCopyAndAssociatedEditorLabel:true,visibleCloseConfirmation:true,keyboardFocusVisible:true,noClipboard:true,noUnexpectedIpc:true,settingsTemplatesUnchanged:true})
const phases=Object.freeze({
 'template-draft-admission':'admission','template-draft-transport':'transport','template-draft-ipc':'ipc-integrity','template-draft-storage':'draft-storage','template-draft-metadata':'metadata-audit','template-draft-fixture':'fixture-boundary','template-draft-settings':'settings-file-identity','template-draft-files':'template-files','template-draft-home':'home-surface','template-draft-catalog':'catalog','template-draft-preview':'preview','template-draft-dialog':'draft-dialog','template-draft-glyph':'visible-glyph','template-draft-copy-visible':'copy-visible','template-draft-label-visible':'editor-label-visible','template-draft-close-warning':'close-warning-visible','template-draft-focus':'focus','template-draft-editor':'editor','template-draft-discard':'discard','template-draft-close':'focus-restore','template-draft-save':'save','template-draft-disabled':'disabled-boundary','template-draft-mixed-key':'mixed-key','template-draft-key-trust':'held-key-trust','template-draft-key-order':'held-key-order','template-draft-keyup':'held-keyup','template-draft-cleanup':'cleanup','template-draft-paint':'paint','template-draft-engine':'engine','template-draft-foreground':'foreground',
 'folder-held-repeat':'held-key-repeat','other-history-held-repeat':'held-key-repeat','click-target':'driver-action','gtk-element':'driver-action','gtk-foreground':'foreground','driver-request':'driver-action','cdp-command':'driver-action','webview-evaluation':'driver-action','webview-listener':'host-attach','webview-page':'host-attach','webkit-listener':'host-attach','gtk-ready':'host-attach','desktop-shutdown':'cleanup','shutdown':'cleanup'
})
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
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'ProjectTemplateDraft',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine=e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 const reminderNoops=r?.cases?.[0]?.reminderNoops;invariant(Number.isSafeInteger(reminderNoops)&&reminderNoops>=0&&reminderNoops<=512)
 const verified={...id,status:'passed',cases:[{...caseExpected,reminderNoops}],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion}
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
if(process.argv[1]&&process.argv[1].endsWith('template-draft-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
