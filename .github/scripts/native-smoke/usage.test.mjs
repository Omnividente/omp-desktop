import test from 'node:test'
import assert from 'node:assert/strict'
import {auditMatches,expected,responseMatches,observe,ready,quota,makeFixture,mark} from './usage.mjs'
import {admit,identity,stepsExpected,safeFailurePhase} from './usage-receipt.mjs'
const base=1900000000000
const w=expected(base,1,base+3000)
const snap={usageObservedAt:w.report,modelCatalogRefreshed:true,accounts:w.accounts.map(({name,...a})=>a)}
test('exact cold/manual audit admits only the two joined-thread orders',()=>{
 const first='list\nmodel-refresh\nusage-0\ntext\n',second='invalidate\nlist\nusage-1\nmodel-refresh\ntext\n'
 assert.ok(auditMatches(first,0)&&auditMatches(first+second,1)&&auditMatches('',-1))
 for(const bad of ['list\nusage-0\ntext\n',first+'usage-0\n',first+second.replace('invalidate\n',''),first+second.replace('usage-1','usage-0'),first+second.replace('model-refresh','model-list'),first+second.replace('text\n','unexpected\ntext\n')])
  assert.equal(auditMatches(bad,bad===first?0:1),false)
 assert.ok(responseMatches(snap,w))
 for(const patch of [{usageObservedAt:w.report-1},{modelCatalogRefreshed:false},{accounts:snap.accounts.slice(0,-1)},{accounts:snap.accounts.map(x=>x.id===w.accounts[1].id?{...x,fetchedAt:w.report}:x)}])
  assert.equal(responseMatches({...snap,...patch},w),false)
 const a={open:true,limited:true,route:'OpenAI: near limit',eligible:'usage limits allow requests',meter:'82',meterLabel:'82%',meterStatus:true,meterFill:'82%'}
 assert.ok(quota(a));assert.equal(quota({...a,meter:'0'}),false)
})
test('explicit refresh exact body consumed before completion; unarmed and mutating calls never forward',async()=>{
 const prior=globalThis.window;let calls=0,release
 try{
  globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{calls++;return {headers:new Headers({'Content-Type':'application/json','Tauri-Response':'ok'}),json:()=>new Promise(r=>release=r)}}}
  assert.ok(observe(responseMatches))
  const p=window.__usageProof
  assert.ok(p.arm(w))
  const result=await window.fetch('http://ipc.localhost/refresh_omp_config',{method:'POST',body:'{}'})
  assert.equal(ready(p.read(),1,1),false)
  const promise=result.json();assert.equal(ready(p.read(),1,1),false);assert.equal(p.finish(1),false)
  release(snap);assert.deepEqual(await promise,snap);assert.ok(ready(p.read(),1,1)&&p.finish(1)&&ready(p.read(),1))
  assert.equal(calls,1)
  for(const cmd of ['refresh_omp_config','load_omp_config','save_settings_bundle','start_terminal','plugin:opener|open_path']){
   const q=await window.fetch('http://ipc.localhost/'+cmd,{method:'POST',body:'{}'});assert.equal(q.headers.get('Tauri-Response'),'error')
  }
  assert.equal(calls,1);assert.equal(p.read().bad,5);assert.equal(p.arm(expected(base,2,base+4000)),false)
 }finally{globalThis.window=prior}
})
test('receipt rejects incomplete or contaminated claims',()=>{
 const e={SOURCE_SHA:'6434f5a89ad368416cd72d26aaacf0b034c90afb',SOURCE_BRANCH:'dot/proof-usage-report-age-r1-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'}
 const c={actualRustUsage:true,syntheticAccounts:6,reportingAccounts:5,initialOld:1,initialUnknown:3,unreportedIgnored:true,
 reportTimeSeparate:true,foldedBadgesVisible:true,oldFetchedAtRetainedAfterRefresh:true,newerFetchedAtClearedOnlyAffected:true,
 routeStatusPercentUnchanged:true,initialLoads:1,explicitRefreshes:2,usageInvalidations:2,modelRefreshes:3,
 clockTriggeredConfigReads:0,configWrites:0,settingsWrites:0,ptyStarted:0,settingsHistoryUnchanged:true}
 const id=identity(e),r={...id,status:'passed',cases:[c],officialCliExecuted:false,pty:false,installer:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86'}
 const steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const x of [{...r,engine:'WebKitGTK'},{...r,raw:'synthetic'},{...r,cases:[{...c,clockTriggeredConfigReads:1}]},{...r,cases:[{...c,oldFetchedAtRetainedAfterRefresh:false}]}])assert.throws(()=>admit(e,x,steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)))
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'command-audit'}),'command-audit')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'raw-private-string'}),'unknown')
})
// Actual inert receiver executable control, before expensive cargo build on the disposable runners.
test('pinned source argv and compiled synthetic usage wire',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 const {readFile,lstat,mkdir,mkdtemp,realpath,writeFile}=await import('node:fs/promises')
 const {join,dirname,basename,normalize}=await import('node:path')
 const {spawnSync}=await import('node:child_process')
 const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
 assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop')
 assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-usage-report-age-r1-native')
 assert.equal(process.env.SOURCE_SHA,'6434f5a89ad368416cd72d26aaacf0b034c90afb')
 assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),ops=await readFile('product/src-tauri/src/operational_config.rs','utf8')
 const snap=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot('))
 const positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(x=>snap.indexOf(x))
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])))
 assert.ok(lib.includes('app.manage(omp_bridge::ModelCatalogState::default());')&&ops.includes('&["config", "list"]'))
 assert.ok(bridge.includes('let should_refresh = previous.is_none_or(')&&bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
 const manual=bridge.slice(bridge.indexOf('pub fn refresh_config_snapshot('),bridge.indexOf('fn snapshot_value_or_warning'))
 assert.ok(manual.includes('&["usage", "invalidate"]')&&manual.indexOf('&["usage", "invalidate"]')<manual.indexOf('load_config_snapshot_with_refresh('))
 const parent=await realpath(process.env.RUNNER_TEMP)
 assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 for(const d of ['workspace','workspace/.omp','workspace/.omp/agents','sessions','agent'])await mkdir(join(root,d),{mode:0o700})
 const agent=join(root,'agent'),settings=join(root,'settings.json')
 for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.13'],[join(agent,'config.yml'),mark],[settings,'{}']])await writeFile(path,value,{flag:'wx'})
 const f=await makeFixture(root,settings),exe=await realpath(join(parent,win?'receiver.exe':'receiver'))
 assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
 const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),
 HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
 const run=args=>{const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536});assert.ok(r.status===0&&r.stderr==='');return r.stdout}
 await f.verify(-1)
 for(let phase=0;phase<=2;phase++){
  const want=phase===0?f.initial:await f.advance(phase)
  if(phase>0)run(['usage','invalidate'])
  assert.ok(JSON.parse(run(['config','list','--json']))['input.confirmInterrupt'].value===true)
  assert.deepEqual(JSON.parse(run(['models','refresh','--json','--kind','all'])),{models:[]})
  const wire=JSON.parse(run(['usage','--json']))
  assert.equal(wire.generatedAt,want.report);assert.equal(wire.reports.length,5);assert.equal(wire.accountsWithoutUsage.length,1)
  for(const e of want.accounts.filter(x=>x.reporting)){
   const a=wire.reports.find(x=>x.accountId===e.name);assert.equal(a?.fetchedAt??null,e.fetchedAt);assert.equal(a?.limits?.[0]?.amount?.usedFraction,0.82)
  }
  assert.ok(run(['config','list']).includes('input.confirmInterrupt = true'))
  await f.verify(phase)
 }
})
