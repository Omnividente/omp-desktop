import {appendFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {readEvidence} from './evidence.mjs'
const H='40e7f7251df7e5ef6777c737370420bc6e1e802c',tree='afdec30d042d93c382639bd940afa3406ebdbaaa',branch='dot/proof-terminal-folder-scope-r3-linux-native'
const setupStages=Array.from({length:16},(_,i)=>[
 ...([4,5].includes(i)?['armed','clicked','committed'].map(x=>'setup-project-'+(i===4?'child':'beta')+'-'+x):[]),
 ...['armed','clicked','committed'].map(x=>'setup-launch-'+String(i).padStart(2,'0')+'-'+x)
]).flat()
export const stepsExpected=['seed','launch','host-attached','native-acl-custom','setup-observer',...setupStages,'synthetic-tabs','reader-map','global-check','wrong-folder-checks','alpha-check','held-choice','native-buffer-find','native-acl-fallback','complete']
const caseExpected=Object.freeze({
 witnessBackendAcl:true,nativeAclCustomDenied:true,nativeAclFallbackDenied:true,nativeAclLatchedDenied:true,nativeAclForbiddenProbeRequests:4,linuxSetupVisibleNativeClicks:18,
 syntheticLaunches:16,syntheticAttachments:16,realPtyStarts:0,actualXtermReaders:16,exactLiveReaderIds:true,
 globalChecked:12,globalOmitted:4,globalMatches:0,betaChecked:11,betaMatches:0,childChecked:1,childMatches:0,
 alphaChecked:4,alphaOmitted:0,alphaMatches:1,filterIntersection:true,implicitReaderCalls:0,
 heldSearchSingleCheck:true,heldResultNoReadOrSelectionUntilKeyup:true,releaseRecheck:1,exactSelectedTerminal:true,
 visibleResultFocus:true,liveBufferFind:true,visibleXtermSurface:true,wrongFolderAndSameNameDistinct:true,
 searchRouteUnexpectedTerminalOrSessionRequests:0,settingsHistoryUnchanged:true
})
const phases=Object.freeze({
 'folder-acl-custom':'native-acl-custom','folder-acl-fallback':'native-acl-fallback','folder-metadata':'metadata-audit','folder-fixture':'fixture-boundary','folder-settings':'settings-file-identity','folder-history':'history-boundary',
 'folder-home':'home-surface','folder-setup':'synthetic-launch-attach','folder-ipc':'ipc-integrity','folder-readers':'reader-map',
 'folder-global':'global-scope','folder-wrong':'wrong-folder','folder-alpha':'alpha-scope','folder-filter':'filter-intersection',
 'folder-focus':'focus','folder-held-repeat':'held-repeat-missing','folder-held-keyup':'held-keyup-missing','folder-held-order':'held-key-order',
 'folder-held-trust':'held-trust','folder-held-focus':'held-focus','folder-held-choice':'held-selection','folder-identity':'live-terminal-identity',
 'folder-find':'native-buffer-find','folder-engine':'engine','folder-foreground':'foreground','folder-paint':'paint',
 'gtk-setup-selector':'setup-click-selector','gtk-setup-prepare':'setup-click-prepare','gtk-setup-hit-target':'setup-click-hit-target','gtk-setup-element-handle':'setup-click-element-handle',
 ...Object.fromEntries(['intercepted','not-interactable','stale','javascript','no-element','no-window','session','timeout','unknown','other'].map(x=>['gtk-setup-driver-'+x,'setup-click-driver-'+x])),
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
 return {schema:1,source:H,witness:e.GITHUB_SHA,branch,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,requested:'TerminalFolderScope',sourceTree:tree}
}
export function admit(e,r,steps){
 const id=identity(e),engine='WebKitGTK'
 invariant(typeof r?.engineVersion==='string'&&/^[0-9][0-9A-Za-z.+:~_-]{0,70}$/.test(r.engineVersion)&&typeof r.binarySha256==='string'&&/^[a-f0-9]{64}$/.test(r.binarySha256))
 // Never copy raw strings/fields except strictly typed bounded version/digest.
 const renderer=r?.cases?.[0]?.renderEvidence
 invariant(['dom','canvas-find'].includes(renderer))
 const verified={...id,status:'passed',cases:[{...caseExpected,renderEvidence:renderer,domGlyphVerified:renderer==='dom'}],officialCliExecuted:false,pty:false,installer:false,binarySha256:r.binarySha256,engine,engineVersion:r.engineVersion}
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
if(process.argv[1]&&process.argv[1].endsWith('folder-receipt.mjs'))try{main()}catch{console.error('bounded witness finalization failed');process.exitCode=1}
