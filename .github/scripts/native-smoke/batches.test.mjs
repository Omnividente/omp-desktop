import test from 'node:test'
import assert from 'node:assert/strict'
import {observe,ready,heldProgress,metadataAudit,batchOK,mark} from './batches.mjs'
import {identity,admit,stepsExpected,safeFailurePhase} from './batches-receipt.mjs'
test('cold metadata audit requires exact joined thread order and refuses fallback',()=>{
 for(const a of ['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'])assert.ok(metadataAudit(a,true))
 assert.ok(metadataAudit('',false))
 for(const a of ['list\ntext\n','list\nmodel-list\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\nusage\n','list\nunexpected\nmodel-refresh\ntext\n'])assert.equal(metadataAudit(a,true),false)
})
test('actual response consumption and pending hold; extra or wrong IPC never forwards',async()=>{
 const prior={window:globalThis.window,document:globalThis.document};let dispatched=0
 const request={request:{path:'/synthetic/session.jsonl',id:'fixture',cwd:'/synthetic',createdAt:'2026-03-08T05:00:00.000Z'}}
 const body={files:[],omittedPaths:0,skippedRecords:0,revision:'a'.repeat(64)}
 try{
  globalThis.document={addEventListener(){}}
  globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{dispatched++;return new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})}}
  assert.ok(observe());const p=window.__batchesProof
  assert.ok(p.arm('cancel',[{cmd:'read_recorded_file_changes',args:request,body,hold:true}]))
  const call=(cmd='read_recorded_file_changes',args=request)=>window.fetch('http://ipc.localhost/'+cmd,{method:'POST',body:JSON.stringify(args)})
  const r=await call();assert.equal(ready(p.read(),1,0,'cancel'),false)
  const promise=r.json();for(let i=0;i<20&&!p.read().holding;i++)await new Promise(r=>setTimeout(r,5))
  assert.ok(p.read().holding);assert.equal(p.read().done,0);assert.equal(p.finish('cancel'),false)
  assert.ok(p.release());assert.deepEqual(await promise,body);assert.ok(ready(p.read(),1,0,'cancel'))
  const extra=await call();assert.equal(extra.headers.get('Tauri-Response'),'error');assert.equal(dispatched,1)
  assert.equal(ready(p.read(),1,0,'cancel'),false);assert.equal(p.finish('cancel'),false)
  // Wrong identity and unsafe commands in this exhausted queue cannot dispatch.
  const wrong=await call('read_recorded_file_changes',{request:{...request.request,id:'other'}});assert.equal(wrong.headers.get('Tauri-Response'),'error')
  for(const cmd of ['read_session_transcript','start_terminal','plugin:opener|open_path']){
   const b=await call(cmd,{});assert.equal(b.headers.get('Tauri-Response'),'error')
  }
  assert.equal(dispatched,1);assert.equal(p.read().bad,5)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('armed exact edit refuses substituted session, literal path, or revision before dispatch',async()=>{
 const prior={window:globalThis.window,document:globalThis.document}
 const args={request:{path:'/synthetic/session.jsonl',id:'fixture',cwd:'/synthetic',createdAt:'2026-03-08T05:00:00.000Z'},literalPath:'/synthetic/src/a.ts',expectedRevision:'a'.repeat(64)}
 try{
  globalThis.document={addEventListener(){}}
  for(const substituted of [{...args,request:{...args.request,id:'other'}},{...args,request:{...args.request,path:'/synthetic/other.jsonl'}},{...args,literalPath:'/synthetic/docs/a.ts'},{...args,expectedRevision:'b'.repeat(64)}]){
   let dispatched=0
   globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{dispatched++;return new Response('null')}}
   assert.ok(observe());const p=window.__batchesProof
   assert.ok(p.arm('edit',[{cmd:'read_recorded_file_edits',args,body:null}]))
   const response=await window.fetch('http://ipc.localhost/read_recorded_file_edits',{method:'POST',body:JSON.stringify(substituted)})
   assert.equal(response.headers.get('Tauri-Response'),'error');assert.equal(dispatched,0);assert.equal(p.read().bad,1)
  }
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('held older action requires transfer to query, committed repeat and observed keyup',async()=>{
 const down={kind:'down',target:'older',committed:false},repeat={kind:'repeat',target:'query',committed:false},post={kind:'repeat',target:'query',committed:true},up={kind:'up',target:'query',committed:true}
 const t={installed:true,bad:0,pending:0,remaining:0,holding:false,summary:16,edits:0,done:16,active:'older-hold',keyFault:null,keys:[down,repeat]}
 assert.equal(heldProgress(t,false),false);t.keys.push(post);assert.equal(heldProgress(t,false),true)
 assert.equal(heldProgress(t,true),false);await new Promise(r=>setTimeout(r,5));t.keys.push(up);assert.ok(heldProgress(t,true))
 for(const x of [{...t,bad:1},{...t,summary:17},{...t,done:17}])assert.throws(()=>heldProgress(x,true),/batches-held-ipc/)
 assert.throws(()=>heldProgress({...t,keyFault:'trust',bad:1},true),/batches-held-trust/)
 assert.throws(()=>heldProgress({...t,keyFault:'focus',bad:1},true),/batches-held-focus/)
 assert.throws(()=>heldProgress({...t,keys:[down,repeat,up]},true),/batches-held-repeat/)
 assert.throws(()=>heldProgress({...t,keys:[down,repeat,{kind:'repeat',target:'older',committed:true},up]},true),/batches-held-order/)
 assert.throws(()=>heldProgress(t,false),/batches-held-order/)
 const v={shell:true,open:true,query:'a.ts',readOnly:false,status:'Sessions 9–16 of 17 eligible, newest first. Sessions checked: 8. Journals unavailable: 0; partial: 0.',rows:[],older:'Search older sessions',texts:['Older eligible sessions not checked: 1.']}
 assert.ok(batchOK(v,9,16,'a.ts',0))
 for(const x of [{...v,status:v.status.replace('9–16','1–8')},{...v,texts:['Older eligible sessions not checked: 9.']},{...v,rows:[{}]}])assert.equal(batchOK(x,9,16,'a.ts',0),false)
})
test('receipt rejects incomplete or contaminated claims',()=>{
 const e={SOURCE_SHA:'e4933c6914d8e58b7d225dc97294d46ad66d4531',SOURCE_BRANCH:'dot/proof-project-file-journal-batches-r2-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'}
 const c={actualRustJournals:true,eligibleSessions:17,explicitBatchSizes:[8,8,1],summaryReads:26,editReads:1,
 exactSessionPathLiteralRevision:true,rangeAndRemaining:true,heldOlderSingleBatch:true,trustedRepeatAfterCommit:true,
 freshSpaceFinalBatch:true,finalFocusQuery:true,oldestOnlyMatch:true,visibleExactLiteral:true,
 restartReplacesResults:true,cap24of25:true,collapseCancelsSuccessor:true,settingsHistoryUnchanged:true,
 projectFilesOpened:0,transcriptsOpened:0,ptyStarted:0,configWrites:0}
 const id=identity(e),r={...id,status:'passed',cases:[c],officialCliExecuted:false,pty:false,installer:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86'}
 const steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const x of [{...r,engine:'WebKitGTK'},{...r,raw:'synthetic'},{...r,cases:[{...c,summaryReads:27}]},{...r,cases:[{...c,collapseCancelsSuccessor:false}]}])assert.throws(()=>admit(e,x,steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)))
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'held-keyup-missing'}),'held-keyup-missing')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'raw-private-string'}),'unknown')
})
// Narrow compiled inert receiver preflight on each hosted runner, prior to expensive cargo build.
test('pinned source journal bounds and cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 const {readFile,lstat,mkdir,mkdtemp,realpath,writeFile}=await import('node:fs/promises')
 const {join,dirname,basename,normalize}=await import('node:path')
 const {spawnSync}=await import('node:child_process')
 const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
 assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop')
 assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-project-file-journal-batches-r2-native')
 assert.equal(process.env.SOURCE_SHA,'e4933c6914d8e58b7d225dc97294d46ad66d4531')
 assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const m=await readFile('product/src/projectFileJournalSearchModel.ts','utf8'),s=await readFile('product/src-tauri/src/session_file_changes.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8')
 for(const val of ['PROJECT_FILE_JOURNAL_SESSIONS = 8','MAX_MATCHES = 24'])assert.ok(m.includes(val))
 for(const val of ['MAX_VISIBLE_PATHS: usize = 100','revision = journal_revision(bytes)','b.last_change_at'])assert.ok(s.includes(val))
 const x=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot('))
 const positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(v=>x.indexOf(v))
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])))
 assert.ok(bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
 // Canonical parent before mkdtemp; preserve #599 Windows alias guard.
 const parent=await realpath(process.env.RUNNER_TEMP)
 assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 const agent=join(root,'agent');await mkdir(agent,{mode:0o700});assert.ok(same(await realpath(agent),agent))
 for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.13'],[join(agent,'config.yml'),mark]])await writeFile(path,value,{flag:'wx'})
 const exe=await realpath(join(parent,win?'receiver.exe':'receiver'));assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
 const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),
 HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
 const run=args=>{const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536});assert.ok(r.status===0&&r.stderr==='');return r.stdout}
 assert.ok(JSON.parse(run(['config','list','--json']))['input.confirmInterrupt'].value===true)
 assert.deepEqual(JSON.parse(run(['models','refresh','--json','--kind','all'])),{models:[]})
 assert.deepEqual(JSON.parse(run(['usage','--json'])),{reports:[]})
 assert.ok(run(['config','list']).includes('input.confirmInterrupt = true'))
 assert.ok(metadataAudit(await readFile(join(root,'receipt.log'),'utf8'),true))
})
