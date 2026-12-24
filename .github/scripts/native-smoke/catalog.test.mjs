import test from 'node:test'
import assert from 'node:assert/strict'
import {observe,trustedHold,fieldOK} from './catalog.mjs'
import {admit,identity,stepsExpected} from './catalog-receipt.mjs'
test('denied config/save/PTy, no forwarding or rejected Promise fallback',async()=>{
 const prior={window:globalThis.window,document:globalThis.document};let dispatched=0
 try{
  globalThis.document={addEventListener(){}}
  globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{dispatched++;return new Response('null')}}
  assert.equal(observe(),true)
  const safe=await window.fetch('http://ipc.localhost/sample_resource_health',{method:'POST'})
  assert.equal(await safe.text(),'null');assert.equal(dispatched,1)
  for(const cmd of ['load_omp_config','refresh_omp_config','save_settings_bundle','start_terminal','plugin:opener|open_path']){
   const r=await window.fetch('http://ipc.localhost/'+cmd,{method:'POST'})
   assert.equal(r.headers.get('Tauri-Response'),'error');assert.equal(await r.json(),'witness refused')
  }
  assert.equal(dispatched,1);assert.equal(window.__catalogProof.read().bad,5)
  assert.equal(window.__catalogProof.arm(),false)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('repeat must stay on the original search or result and same section until release',()=>{
 const target='search',section='settings-panel-general',query='INPUT.CONFIRMINTERRUPT'
 const row=kind=>({kind,target,section,query,focused:true})
 const t={installed:true,bad:0,keys:[row('down'),row('repeat'),row('up')]}
 assert.equal(trustedHold(t,target,section,query),true)
 for(const key of [{section:'settings-panel-operations'},{target:'other'},{query:''},{focused:false},{kind:'down'}])
  assert.equal(trustedHold({...t,keys:[row('down'),{...row('repeat'),...key},row('up')]},target,section,query),false)
 assert.equal(trustedHold({...t,keys:[row('down'),row('up')]},target,section,query),false)
 assert.equal(trustedHold({...t,bad:1},target,section,query),false)
 const f={value:'true',focused:true,visible:true,disabled:false,label:'Stop a response (input.confirmInterrupt)'}
 assert.equal(fieldOK(f,'true',f.label),true)
 for(const patch of [{focused:false},{visible:false},{disabled:true},{value:'false'},{label:'Other'}])
  assert.equal(fieldOK({...f,...patch},'true',f.label),false)
})
test('receipt rejects incomplete or contaminated claims',()=>{
 const e={SOURCE_SHA:'88519caf5cbca635dc8ef43bf3a666d010bccc96',SOURCE_BRANCH:'dot/proof-settings-catalog-jump-r1-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'}
 const c={actualRustCatalog:true,syntheticSupportedScalarCount:27,initialConfigLists:1,initialConfigTextLists:1,
 dottedKeyFocus:true,englishLocalizedLabel:true,trustedHeldEnterSearch:true,trustedHeldEnterResult:true,
 exactRankAndCap:true,matchingFiltersPreserved:true,hidingFiltersAdjusted:true,spaceAndMouse:true,
 currentAndDraftValuesNotIndexed:true,unsupportedAndRedactedNotIndexed:true,generalAndOperationDraftsPreserved:true,
 newConfigReads:0,configWrites:0,settingsWrites:0,ptyStarted:0,settingsHistoryUnchanged:true}
 const r={...identity(e),status:'passed',cases:[c],officialCliExecuted:false,pty:false,installer:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86'}
 const steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const x of [{...r,engine:'WebKitGTK'},{...r,raw:'synthetic'},{...r,cases:[{...c,newConfigReads:1}]},{...r,cases:[{...c,trustedHeldEnterResult:false}]}])
  assert.throws(()=>admit(e,x,steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)))
 assert.throws(()=>admit({...e,GITHUB_RUN_ATTEMPT:'2'},r,steps))
})
