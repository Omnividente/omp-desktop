import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {H,TREE,PRIOR,BRANCH,admit613,admitGtkOwner,classify613} from './driver.mjs'
test('exact branch/host/source/attempt selectors and verbatim prior UIA command',async()=>{
 const expected='dot/proof-saved-restore-dialog-diag-once';assert.equal(BRANCH,expected)
 for(const platform of ['Windows','Linux']){
  const e={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_ARCH:'X64',RUNNER_OS:platform,GITHUB_REPOSITORY:'Omnividente/omp-desktop',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/'+BRANCH,GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'123456789',GITHUB_SHA:'a'.repeat(40),SOURCE_SHA:H,...(platform==='Linux'?{DISPLAY:':99',GDK_BACKEND:'x11'}:{})}
  admit613(e,platform)
  if(platform==='Linux')for(const [k,v] of [['DISPLAY','remote:0'],['GDK_BACKEND','wayland'],['WAYLAND_DISPLAY','wayland-0']])assert.throws(()=>admit613({...e,[k]:v},platform),/dialog613-admission/)
  for(const [k,v] of [['GITHUB_REF','refs/heads/dot/proof-saved-restore-collision-native-r4'],['GITHUB_RUN_ATTEMPT','2'],['RUNNER_OS','macOS'],['RUNNER_ENVIRONMENT','self-hosted'],['SOURCE_SHA',PRIOR],['GITHUB_RUN_ID','0']])assert.throws(()=>admit613({...e,[k]:v},platform),/dialog613-admission/)
 }
 const old=await readFile(new URL('./old-uia-template.txt',import.meta.url));assert.equal(createHash('sha256').update(old).digest('hex'),'80f36bf4a980a491a6f124bfa8ca9e3f791e747aa1d0e415b4bb20f40677bac4')
 const w=await readFile(new URL('../../workflows/native-dialog-613-diagnostic-once.yml',import.meta.url),'utf8')
 assert.ok(w.includes('branches: ['+BRANCH+']')&&w.includes("github.ref == 'refs/heads/"+BRANCH+"'")&&w.includes('SOURCE_SHA: '+H)&&w.includes(TREE)&&w.includes(PRIOR)&&w.includes('windows-2022, ubuntu-24.04'))
 assert.ok(!w.includes('npm ci')&&!w.includes('--manifest-path src-tauri'))
})
test('actual owned-focus guard denies wrong PID/title/transient/identity and never authorizes other windows',()=>{
 const a=[123,'11','22','22','11',123,'Recover session ownership'];assert.equal(admitGtkOwner(...a),true)
 for(const [i,v] of [[1,'22'],[2,'nonsense'],[3,'11'],[4,'99'],[5,124],[6,'wrong']]){const x=[...a];x[i]=v;assert.equal(admitGtkOwner(...x),false)}
})
test('only actual completed cancel future, focused owner, exact cleanup and control can classify diagnostic',()=>{
 for(const platform of ['Linux','Windows']){
  const engine=platform==='Linux'?'GTK:3.24.41':'COMCTL:6',focused=platform==='Linux'?'xdotool-focused':'focused-sendinput',original=platform==='Linux'?'xdotool-directed':'exact-old-uia-invoke',good={engine,...(platform==='Windows'?{windowsPowerShell:'5.1.20348.1'}:{}),ownedDialog:true,negative:true,closedAndParentFocused:true,ownedClean:true,exited:true,drained:true}
  const control={...good,mode:'focus',action:{status:'delivered',member:focused},observed:'result-cancel'},old={...good,mode:'old',action:{status:'delivered',member:original},observed:'result-cancel'}
  assert.equal(classify613(old,control,platform),'old-cancel-complete')
  const pending={...old,observed:'pending',control:{status:'delivered',member:focused},controlObserved:'result-cancel'};assert.equal(classify613(pending,control,platform),'old-delivery-pending-focused-cancel-complete')
  if(platform==='Windows'){assert.equal(classify613({...pending,action:{status:'error',member:'exact-old-command'},typed:{status:'refused',member:'uia-cancel-count'},typedObserved:'pending'},control,platform),'old-member-refused-focused-cancel-complete');assert.equal(classify613({...pending,action:{status:'waiting-exhausted',member:'exact-old-waiting'},typed:{status:'refused',member:'uia-cancel-count'},typedObserved:'pending'},control,platform),'old-waiting-exhausted-focused-cancel-complete')}
  for(const [k,v] of [['ownedDialog',false],['negative',false],['closedAndParentFocused',false],['ownedClean',false],['exited',false],['drained',false],['pipeFault',true],['engine','unknown'],['failure','bad'],['cleanupFailed',true],['observed','result-ok']]){assert.equal(classify613({...old,[k]:v},control,platform),'diagnostic-incomplete');assert.equal(classify613(old,{...control,[k]:v},platform),'diagnostic-incomplete')}
  assert.equal(classify613({...pending,controlObserved:'pending'},control,platform),'diagnostic-incomplete')
  for(const action of [undefined,{status:'delivered',member:'wrong'},{status:'error',member:'unknown'}])assert.equal(classify613({...old,action},control,platform),'diagnostic-incomplete')
  assert.equal(classify613(old,{...control,action:{status:'delivered',member:original}},platform),'diagnostic-incomplete');assert.equal(classify613({...pending,control:{status:'delivered',member:original}},control,platform),'diagnostic-incomplete')
 }
})
