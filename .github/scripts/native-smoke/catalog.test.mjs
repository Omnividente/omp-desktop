import test from 'node:test'
import assert from 'node:assert/strict'
import {observe,trustedHold,fieldOK,mark,initialAudit,auditMatches} from './catalog.mjs'
import {admit,identity,stepsExpected,failurePhase,safeFailurePhase} from './catalog-receipt.mjs'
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
 const e={SOURCE_SHA:'88519caf5cbca635dc8ef43bf3a666d010bccc96',SOURCE_BRANCH:'dot/proof-settings-catalog-jump-r1-witness2',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'}
 const c={actualRustCatalog:true,syntheticSupportedScalarCount:27,initialConfigLists:1,initialModelRefreshes:1,initialConfigTextLists:1,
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

// Regression of old fixture rejection: exact cold source path, not permissive log filtering.
test('cold audit rejects old receiver, fallback, omissions, duplication and reordering',()=>{
 assert.equal(initialAudit,'list\nmodel-refresh\ntext\n')
 assert.equal(auditMatches(initialAudit,true),true)
 assert.equal(auditMatches('',false),true)
 for(const bad of ['list\ntext\n','list\nunexpected\ntext\n','list\nmodel-refresh\nmodel-list\ntext\n','model-refresh\nlist\ntext\n',initialAudit+initialAudit,initialAudit+'unexpected\n'])
  assert.equal(auditMatches(bad,true),false)
 assert.equal(auditMatches(initialAudit,false),false)
 assert.equal(failurePhase('catalog-initial-only-config-reads'),'initial-config-audit')
 assert.equal(failurePhase('catalog-target-focus'),'focus')
 assert.equal(failurePhase('catalog-unexpected-io'),'ipc-denied-or-integrity')
 assert.equal(failurePhase('catalog-foreign-secret-path'),'other-native-step')
 const id={source:'a'.repeat(40),run:'123'}
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'initial-config-audit'}),'initial-config-audit')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'catalog-raw-secret-path'}),'unknown')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',source:'b'.repeat(40),failurePhase:'initial-config-audit'}),'unknown')
})
// Executed before the costly product build on the disposable hosted VM. Use its already
// compiled inert receiver, not an installed OMP CLI. No local execution without that binary.
test('pinned cold Rust source sequence and compiled receiver audit',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 const {readFile,lstat,mkdir,mkdtemp,realpath,writeFile}=await import('node:fs/promises')
 const {join,dirname,basename,normalize}=await import('node:path')
 const {spawnSync}=await import('node:child_process')
 const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
 assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop')
 assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-settings-catalog-jump-r1-witness2')
 assert.equal(process.env.SOURCE_SHA,'88519caf5cbca635dc8ef43bf3a666d010bccc96')
 assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),ops=await readFile('product/src-tauri/src/operational_config.rs','utf8')
 const snap=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot('))
 const positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(x=>snap.indexOf(x))
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])))
 assert.ok(lib.includes('app.manage(omp_bridge::ModelCatalogState::default());'))
 assert.ok(bridge.includes('let should_refresh = previous.is_none_or(')&&bridge.includes('value: Some(output.value)'))
 const model=bridge.slice(bridge.indexOf('fn load_models('),bridge.indexOf('fn parse_model('))
 assert.ok(model.includes('&["models", "refresh", "--json", "--kind", "all"]')&&model.indexOf('catalog.refresh(')<model.indexOf('resolve_model_catalog('))
 assert.ok(ops.includes('&["config", "list"]'))
 // Canonicalize parent first and verify direct newly owned child (Windows aliases).
 const parent=await realpath(process.env.RUNNER_TEMP)
 assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 const agent=join(root,'agent');await mkdir(agent,{mode:0o700});assert.ok(same(await realpath(agent),agent))
 for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.12'],[join(agent,'config.yml'),mark]])await writeFile(path,value,{flag:'wx'})
 const log=join(root,'receipt.log'),exe=await realpath(join(parent,win?'receiver.exe':'receiver'))
 assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
 const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),
  HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
 const run=args=>spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536})
 const a=run(['config','list','--json']);assert.ok(a.status===0&&a.stderr==='');assert.ok(JSON.parse(a.stdout)['input.confirmInterrupt'].value===true)
 const b=run(['models','refresh','--json','--kind','all']);assert.ok(b.status===0&&b.stderr==='');assert.deepEqual(JSON.parse(b.stdout),{models:[]})
 const c=run(['config','list']);assert.ok(c.status===0&&c.stderr==='');assert.ok(c.stdout.includes('input.confirmInterrupt = true'))
 assert.equal(auditMatches(await readFile(log,'utf8'),true),true)
 const fallback=run(['models','--json','--kind','all']);assert.ok(fallback.status===0&&fallback.stderr==='');assert.equal(auditMatches(await readFile(log,'utf8'),true),false)
 assert.equal(await readFile(log,'utf8'),initialAudit+'model-list\n')
 assert.equal(await readFile(join(agent,'config.yml'),'utf8'),mark)
})
