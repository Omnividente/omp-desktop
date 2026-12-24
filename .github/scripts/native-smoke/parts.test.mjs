import test from 'node:test'
import assert from 'node:assert/strict'
import {observe,ready,heldBatch,heldProgress,metadataAudit,mark} from './parts.mjs'
import {identity,admit,stepsExpected,safeFailurePhase} from './parts-receipt.mjs'
test('cold metadata audit requires exact joined thread order and refuses fallback',()=>{
 for(const a of ['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'])assert.ok(metadataAudit(a,true))
 assert.ok(metadataAudit('',false))
 for(const a of ['list\ntext\n','list\nmodel-list\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\nusage\n','list\nunexpected\nmodel-refresh\ntext\n'])assert.equal(metadataAudit(a,true),false)
})
test('actual response consumption, withheld page and wrong-cursor and unknown dispatch negatives',async()=>{
 const prior={window:globalThis.window,document:globalThis.document};let dispatched=0
 const f={path:'/synthetic/target.jsonl',workspace:'/synthetic',id:'fixture',createdAt:'2026-02-16T12:00:00.000Z',ms:1771243200000,title:'Part search archive',markers:['Overview witness']}
 const request={request:{path:f.path,expectedIdentity:{id:f.id,cwd:f.workspace,createdAt:f.createdAt},overviewUpdatedAt:f.ms,continuation:{index:5,snapshot:'a'.repeat(64)}}}
 const body={index:5,total:22,snapshot:'a'.repeat(64),dialogue:[{role:'user',text:'Numbered part 6'}],skippedLongRecord:false,unreadableRecords:0}
 try{
  globalThis.document={addEventListener(){}}
  globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{dispatched++;return new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})}}
  const install=()=>{delete window.__partsProof;return observe(f,false)}
  assert.ok(install());const p=window.__partsProof
  assert.ok(p.arm('cancel',[{cmd:'read_transcript_page',args:request,body,hold:true}]))
  const r=await window.fetch('http://ipc.localhost/read_transcript_page',{method:'POST',body:JSON.stringify(request)})
  assert.equal(ready(p.read(),0,1,'cancel'),false)
  const promise=r.json();for(let i=0;i<20&&!p.read().holding;i++)await new Promise(r=>setTimeout(r,5))
  assert.ok(p.read().holding);assert.equal(p.read().done,0);assert.equal(p.finish('cancel'),false)
  assert.ok(p.release());assert.deepEqual(await promise,body);assert.ok(ready(p.read(),0,1,'cancel')&&p.finish('cancel')&&ready(p.read(),0,1))
  assert.equal(dispatched,1)
  assert.ok(p.arm('wrong',[{cmd:'read_transcript_page',args:request,body}]))
  const wrong={request:{...request.request,continuation:{...request.request.continuation,snapshot:'b'.repeat(64)}}}
  const bad=await window.fetch('http://ipc.localhost/read_transcript_page',{method:'POST',body:JSON.stringify(wrong)})
  assert.equal(bad.headers.get('Tauri-Response'),'error');assert.equal(dispatched,1)
  for(const cmd of ['save_settings_bundle','start_terminal','plugin:opener|open_path']){
   const b=await window.fetch('http://ipc.localhost/'+cmd,{method:'POST',body:'{}'});assert.equal(b.headers.get('Tauri-Response'),'error')
  }
  assert.equal(dispatched,1);assert.equal(p.read().bad,4)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('held Enter must repeat after completed first batch',()=>{
 const t={installed:true,bad:0,keys:[{kind:'down',committed:false},{kind:'repeat',committed:false},{kind:'repeat',committed:true},{kind:'up',committed:true}]}
 assert.ok(heldBatch(t))
 assert.equal(heldBatch({...t,keys:t.keys.map(x=>({...x,committed:false}))}),false)
 assert.equal(heldBatch({...t,keys:[t.keys[0],t.keys.at(-1)]}),false)
 assert.equal(heldBatch({...t,bad:1}),false)
})
test('held Linux repeat and keyup barriers reject delayed/missing events and post-commit extra action',async()=>{
 const down={kind:'down',committed:false},repeat={kind:'repeat',committed:false},post={kind:'repeat',committed:true},up={kind:'up',committed:true}
 const t={installed:true,bad:0,pending:0,remaining:0,holding:false,overview:1,pages:5,done:6,active:'batch',keyFault:null,keys:[down,repeat]}
 assert.equal(heldProgress(t,false),false) // completed batch but no committed repeat
 t.keys.push(post);assert.equal(heldProgress(t,false),true)
 assert.equal(heldProgress(t,true),false) // OS keyup sent, DOM event not yet delivered
 await new Promise(resolve=>setTimeout(resolve,5));t.keys.push(up)
 assert.equal(heldProgress(t,true),true);assert.ok(heldBatch(t))
 // The same old PASS trace is invalidated by an extra post-commit request or bad transport.
 for(const state of [{...t,bad:1},{...t,pages:6},{...t,done:7}])
  assert.throws(()=>heldProgress(state,true),/parts-held-ipc/)
 assert.throws(()=>heldProgress({...t,keyFault:'trust',bad:1},true),/parts-held-trust/)
 assert.throws(()=>heldProgress({...t,keyFault:'focus',bad:1},true),/parts-held-focus/)
 assert.throws(()=>heldProgress({...t,keys:[down,repeat,up]},true),/parts-held-repeat/)
 assert.throws(()=>heldProgress({...t,keys:[down,repeat,up,post]},true),/parts-held-order/)
 assert.throws(()=>heldProgress(t,false),/parts-held-order/) // release before barrier
})
test('an additional request after exact queue completion is refused before dispatch',async()=>{
 const prior={window:globalThis.window,document:globalThis.document};let dispatched=0
 const f={path:'/synthetic/target.jsonl',workspace:'/synthetic',id:'fixture',createdAt:'2026-02-16T12:00:00.000Z',ms:1771243200000,title:'Part search archive',markers:['Overview witness']}
 const request={request:{path:f.path,expectedIdentity:{id:f.id,cwd:f.workspace,createdAt:f.createdAt},overviewUpdatedAt:f.ms,continuation:{index:5,snapshot:'a'.repeat(64)}}}
 const body={index:5,total:22,snapshot:'a'.repeat(64),dialogue:[{role:'user',text:'Numbered part 6'}],skippedLongRecord:false,unreadableRecords:0}
 try{
  globalThis.document={addEventListener(){}}
  globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{dispatched++;return new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})}}
  assert.ok(observe(f,false));const p=window.__partsProof
  assert.ok(p.arm('batch',[{cmd:'read_transcript_page',args:request,body}]))
  const call=()=>window.fetch('http://ipc.localhost/read_transcript_page',{method:'POST',body:JSON.stringify(request)})
  const r=await call();assert.deepEqual(await r.json(),body);assert.ok(ready(p.read(),0,1,'batch'))
  const extra=await call();assert.equal(extra.headers.get('Tauri-Response'),'error');assert.equal(dispatched,1)
  assert.equal(p.read().bad,1);assert.equal(ready(p.read(),0,1,'batch'),false);assert.equal(p.finish('batch'),false)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('receipt rejects incomplete or contaminated claims',()=>{
 const e={SOURCE_SHA:'6afe7cabdd6b79c413c3a6fa6b07cdabc829bd5b',SOURCE_BRANCH:'dot/proof-transcript-parts-search-r1-linux-witness2',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux'}
 const c={actualRustPaging:true,partsBefore:22,partsAfter:23,overviewReads:2,pageReads:12,currentPartExtraReads:0,heldEnterBatchReads:4,repeatAfterBatchCommit:true,adjacentExactCursors:true,
 noMatchRetainsCurrent:true,continuationReads:1,adoptedFetchedPageWithoutReread:true,visibleExactLiteral:true,manualNumberJump:true,backCancelsSuccessor:true,oldSnapshotRefused:true,freshSamePageAccepted:true,
 overviewQueryRetained:true,settingsOtherHistoryUnchanged:true,driverOnlyOneByteAppend:true,configWrites:0,projectFilesOpened:0,ptyStarted:0}
 const id=identity(e),r={...id,status:'passed',cases:[c],officialCliExecuted:false,pty:false,installer:false,binarySha256:'b'.repeat(64),engine:'WebKitGTK',engineVersion:'2.52.6-0ubuntu0.24.04.2'}
 const steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const x of [{...r,engine:'WebView2'},{...r,raw:'synthetic'},{...r,cases:[{...c,pageReads:13}]},{...r,cases:[{...c,backCancelsSuccessor:false}]}])assert.throws(()=>admit(e,x,steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)))
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'stale-refusal'}),'stale-refusal')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'held-keyup-missing'}),'held-keyup-missing')
 assert.throws(()=>admit({...e,RUNNER_OS:'Windows'},r,steps))
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'raw-private-string'}),'unknown')
})
// Narrow compiled inert receiver preflight on each hosted runner, prior to expensive cargo build.
test('pinned source paging thresholds and cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 const {readFile,lstat,mkdir,mkdtemp,realpath,writeFile}=await import('node:fs/promises')
 const {join,dirname,basename,normalize}=await import('node:path')
 const {spawnSync}=await import('node:child_process')
 const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
 assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop')
 assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-transcript-parts-search-r1-linux-witness2')
 assert.equal(process.env.SOURCE_SHA,'6afe7cabdd6b79c413c3a6fa6b07cdabc829bd5b')
 assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const s=await readFile('product/src-tauri/src/sessions.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8')
 for(const val of ['const TRANSCRIPT_PREFIX_BYTES: usize = 4 * 1024 * 1024;','const TRANSCRIPT_TAIL_BYTES: usize = 12 * 1024 * 1024;','const TRANSCRIPT_PAGE_BYTES: u64 = 1024 * 1024;','Some(next) if next.snapshot == snapshot => next.index','token.update(request.path.as_bytes());'])assert.ok(s.includes(val))
 const x=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot('))
 const positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(v=>x.indexOf(v))
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])))
 assert.ok(bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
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
