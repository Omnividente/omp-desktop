import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {makeFixture,mark,plans,A,B,bindEventReceiver,observe,confirmed,absent,metadataAudit} from './provider.mjs'
import {identity,admit,stepsExpected,caseExpected,safeFailurePhase,safeCleanupFailure,applyCleanupFailure} from './provider-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
test('exact canonical three read-only synthetic journals and phase-specific read/refresh/wire plan',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'provider-unit-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log')
  await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings),p=plans(f)
  assert.equal((await readdir(join(root,'sessions'))).length,3)
  for(const r of f.rows){const lines=(await readFile(r.filePath,'utf8')).trimEnd().split('\n').map(JSON.parse);assert.equal(lines[0].id,r.id);assert.equal(lines[0].cwd,f.project);assert.equal(lines[0].timestamp,r.createdAt);assert.equal(lines[1].message.role,'user')}
  assert.deepEqual(p.filter(x=>x.op).map(x=>x.op.cmd),['start_terminal','switch_terminal','set_terminal_primary_provider_pin','start_terminal'])
  assert.deepEqual(p.flatMap(x=>(x.reads??[]).map(r=>[x.name,r.id])),[['legacy-bind','synthetic-legacy'],['legacy-effort-ack','synthetic-legacy'],['legacy-restart','synthetic-legacy'],['fresh-preack','synthetic-fresh'],['fresh-handoff','synthetic-handoff']])
  assert.equal(p.reduce((n,x)=>n+(x.bootstrap??0),0),5);assert.equal(p.flatMap(x=>x.events??[]).length,15)
  assert.equal(p[8].preAck,true);assert.equal(p[8].op.hold,true);assert.deepEqual(p[8].events.map(x=>[x.event,x.payload.scope??x.payload.toolApprovalScope,x.payload.through??x.payload.selectorThrough??null]),[['pty-session',11,null],['pty-selection',11,110],['pty-runtime',11,120]])
  assert.equal(p[8].events[1].payload.state.model,B);assert.equal(p[8].events[2].payload.model,null);assert.equal(p[8].events[2].payload.thinkingLevel,'medium')
  await f.verify(false);await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify()
  await writeFile(f.rows[1].filePath,'mutated');await assert.rejects(f.verify(),/provider-settings/)
 }finally{await rm(root,{recursive:true,force:true})}
})
// Exact source shape; operate only on a fake JS event map in this test.
// Actual native globals and callback identities must be verified before wire injection.
const fnName='__internal_unstable_listeners_function_id__',mapName='__internal_unstable_listeners_object_id__'
function fakeWindow({badTarget=false,badMap=false,badFunction=false}={}){
 const w={},got=[],map=Object.create(null)
 Object.defineProperty(w,mapName,{value:map,configurable:badMap})
 Object.defineProperty(w,fnName,{value:badFunction?function(){}:function (eventData, ids) {
   const listeners = (window['__internal_unstable_listeners_object_id__'] && window['__internal_unstable_listeners_object_id__'][eventData.event]) || []
   for (const id of ids) {
     const listener = listeners[id]
     if (listener) {
       eventData.id = id
       window.__TAURI_INTERNALS__.runCallback(listener.handlerId, eventData)
     }
   }
 }})
 w.__TAURI_INTERNALS__={runCallback:(handler,data)=>got.push({handler,data:{...data}})}
 for(const [i,name] of ['pty-session','pty-selection','pty-runtime'].entries()){
  const listeners=Object.create(null)
  Object.defineProperty(map,name,{value:listeners})
  Object.defineProperty(listeners,String(i+1),{value:{target:{kind:badTarget&&i===0?'App':'Any'},handlerId:i+11},configurable:true})
 }
 return {w,map,got}
}
test('exact original Tauri event function, stable owned registrations and precise wire delivery; fail closed on ambiguity or changes',()=>{
 const prior=globalThis.window
 try{
  const {w,map,got}=fakeWindow();globalThis.window=w;const b=bindEventReceiver(w);assert.ok(b?.valid())
  const op={event:'pty-selection',payload:{kind:'snapshot',terminalId:'synthetic',scope:2,through:110}}
  assert.ok(b.emit(op));assert.deepEqual(got,[{handler:12,data:{...op,id:2}}]);assert.equal(op.id,undefined)
  assert.equal(b.emit({event:'single-instance',payload:{}}),false);assert.equal(got.length,1)
  Object.defineProperty(map['pty-runtime'],'99',{value:{target:{kind:'Any'},handlerId:99},configurable:true});assert.equal(b.valid(),false);assert.equal(b.emit(op),false);assert.equal(got.length,1);assert.equal(bindEventReceiver(w),null)
  for(const opts of [{badTarget:true},{badMap:true},{badFunction:true}]){const {w}=fakeWindow(opts);globalThis.window=w;assert.equal(bindEventReceiver(w),null)}
  const other=fakeWindow();globalThis.window=other.w;const b2=bindEventReceiver(other.w);other.w.__TAURI_INTERNALS__.runCallback=()=>{};assert.equal(b2.valid(),false);assert.equal(b2.emit(op),false)
 }finally{globalThis.window=prior}
})
test('transport never forwards synthetic terminal requests, unknown calls or wrong args; body consumption and fallback guard',async()=>{
 const prior=globalThis.window,prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c)
 const r={project:'/synthetic',rows:[{id:'legacy',filePath:'/synthetic/legacy.jsonl',cwd:'/synthetic',createdAt:'synthetic'}],plans:[{name:'legacy-start',op:{cmd:'start_terminal',args:{request:{cwd:'/synthetic'}},response:{terminalId:'fixture-legacy'},hold:false},attach:['fixture-legacy']}]}
 const setup=()=>{
  const calls=[],w={console:{warn(){}},fetch:async(url,opt)=>{calls.push(url);assert.equal(url,uri('plugin:app|version'));return new Response('"0.11.10"',{headers:{'Tauri-Response':'ok','Content-Type':'application/json'}})}}
  w.__TAURI_INTERNALS__={convertFileSrc:uri,invoke:async(cmd,args)=>(await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})).json()}
  globalThis.window=w;assert.ok(observe(r,()=>({valid:()=>true,emit:()=>false})))
  return {w,calls,proof:w.__providerProof,call:(cmd,args)=>w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})}
 }
 const canary=async x=>{assert.ok(x.proof.canary());for(let i=0;i<20&&x.proof.read().canaryPending;i++)await tick();assert.equal(x.proof.read().canaries,1);assert.ok(x.proof.begin(0))}
 try{
  let x=setup();await canary(x);const reply=await x.call('start_terminal',r.plans[0].op.args)
  assert.equal(x.proof.read().pending,1);assert.equal(x.proof.read().phase.opDone,false);assert.equal(x.proof.finish(),false)
  assert.deepEqual(await reply.json(),r.plans[0].op.response);assert.equal(x.proof.read().pending,0);assert.equal(x.proof.read().phase.opDone,true)
  const attach=await x.call('attach_terminal',{request:{terminalId:'fixture-legacy',attachmentId:'a'.repeat(36),generation:null,afterSeq:null}})
  assert.equal(x.proof.finish(),false);assert.equal((await attach.json()).success,true);assert.ok(x.proof.finish());assert.equal(x.calls.length,1)
  x=setup();await canary(x);assert.equal((await x.call('start_terminal',{request:{cwd:'/wrong'}})).headers.get('Tauri-Response'),'error');assert.equal(x.proof.read().fault,'synthetic-args');assert.equal(x.calls.length,1)
  x=setup();await canary(x);for(const cmd of ['write_terminal','close_terminal','read_session_transcript','plugin:event|emit','set_terminal_primary_provider_pin','bootstrap','read_session_answers'])assert.equal((await x.call(cmd,{})).headers.get('Tauri-Response'),'error');assert.equal(x.calls.length,1);assert.equal(x.proof.read().bad,7)
  x=setup();await canary(x);x.w.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead');assert.equal(x.proof.read().fault,'protocol-fallback');assert.equal(x.proof.finish(),false)
 }finally{globalThis.window=prior}
})
test('exact provider and associated visible glyph, never false absence or badge',()=>{
 const v={ready:true,model:{value:B,option:'GPT-6.1 Sol',group:'openai-codex',label:'Current session model',title:'Current session model: '+B,associated:true,description:'Catalog entry: '+B,visible:true,disabled:false},effort:{value:'medium',disabled:false},badgeCount:1,badge:{text:'openai-codex',hidden:'true',owned:true,visible:true,glyph:true}}
 assert.ok(confirmed(v,B,'medium'));assert.equal(absent(v),false)
 for(const delta of [{badge:{...v.badge,glyph:false}},{badge:{...v.badge,visible:false}},{badge:{...v.badge,text:'openai'}},{badgeCount:0},{model:{...v.model,associated:false}},{model:{...v.model,description:'Catalog entry: '+A}}])assert.equal(confirmed({...v,...delta},B,'medium'),false)
 const none={...v,badgeCount:0,model:{...v.model,title:'Current session model',description:null}}
 assert.ok(absent(none));assert.equal(absent({...none,badgeCount:1}),false);assert.equal(absent({...none,model:{...none.model,title:'Current session model: '+B}}),false)
})
test('bounded receipt cannot confuse mock or missing wire/read/visibility with native acceptance',()=>{
 const e={SOURCE_SHA:'7b90ab77921954120a05dafb37ceb7901da2c1e2',SOURCE_BRANCH:'dot/proof-provider-identity-r2-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'},id=identity(e),r={...id,status:'passed',cases:[caseExpected],officialCliExecuted:false,pty:false,installer:false,routingVerified:false,cleanupFailed:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86'},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const delta of [{nativeAclCanaries:0},{normalFixtureReads:6},{normalBootstrapRefreshes:4},{syntheticEvents:14},{preAckSnapshotEffortPreserved:false},{effortOnlyNoBadge:false},{visibleExactBadgeAndAria:false},{narrowKeyboardFocus:false},{unexpectedRouteIpc:1}])assert.throws(()=>admit(e,{...r,cases:[{...caseExpected,...delta}]},steps))
 assert.throws(()=>admit(e,{...r,routingVerified:true},steps));assert.throws(()=>admit(e,r,steps.slice(0,-1)));assert.throws(()=>admit(e,{...r,cleanupFailed:true},steps))
 const f={...id,status:'failed',failurePhase:'fresh-preack',cleanupFailed:false};applyCleanupFailure(f);assert.equal(safeFailurePhase(id,f),'fresh-preack');assert.equal(safeCleanupFailure(id,f),true);assert.equal(safeCleanupFailure(id,{...f,cleanupFailed:'raw'}),null)
})
// Actual inert metadata receiver preflight before cargo build. No real OMP.
test('pinned source actual read-only parser/receiver contract',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-provider-identity-r2-native');assert.equal(process.env.SOURCE_SHA,'7b90ab77921954120a05dafb37ceb7901da2c1e2');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),app=await readFile('product/src/App.tsx','utf8'),ctl=await readFile('product/src/SessionControls.tsx','utf8')
 assert.ok(bridge.includes('fn parse_model(')&&bridge.includes('fn extract_roles(')&&bridge.includes('pointer("/modelRoles/value")')&&lib.includes('sessions::read_session_answers(&path, &root)')&&app.includes('pendingSelection.effortOnlyThrough === earlyState.selection.through')&&ctl.includes('className="session-model-provider"'))
 const x=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot(')),positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(v=>x.indexOf(v));assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])));assert.ok(bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
 const parent=await realpath(process.env.RUNNER_TEMP);assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child);assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 const agent=join(root,'agent');await mkdir(agent,{mode:0o700});assert.ok(same(await realpath(agent),agent))
 try{
  for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.14'],[join(agent,'config.yml'),mark]])await writeFile(path,value,{flag:'wx'})
  const exe=await realpath(join(parent,win?'receiver.exe':'receiver'));assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
  const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
  const run=args=>{const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536});assert.ok(r.status===0&&r.stderr==='');return r.stdout}
  const config=JSON.parse(run(['config','list','--json']));assert.equal(config.modelRoles.value.default,A);assert.equal(config.defaultThinkingLevel.value,'medium')
  const models=JSON.parse(run(['models','refresh','--json','--kind','all'])).models;assert.deepEqual(models.map(m=>[m.provider+'/'+m.id,m.name,m.kind,m.reasoning,m.thinking]),[[A,'GPT-6.1 Sol','chat',true,['low','medium','high']],[B,'GPT-6.1 Sol','chat',true,['low','medium','high']]])
  assert.deepEqual(JSON.parse(run(['usage','--json'])),{reports:[]});assert.ok(run(['config','list']).includes('input.confirmInterrupt = true'));assert.ok(metadataAudit(await readFile(join(root,'receipt.log'),'utf8'),true))
 }finally{await rm(root,{recursive:true,force:true})}
})
