import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {makeFixture,mark,answers,expectedArgs,expectedBody,staleError,exactGroup,glyphGroup,observe,cleanTransport,metadataAudit} from './answer-timing.mjs'
import {identity,admit,stepsExpected,safeFailurePhase,safeCleanupFailure,applyCleanupFailure,validFocusRestore,focusRestorePass,safeFailureRestore} from './answer-timing-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
test('canonical three physical JSONL files contain chosen and contrary timing; exact A same-path replacement only',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'answer-timing-unit-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log');await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings),[a,b,c]=f.rows
  assert.equal((await readdir(join(root,'sessions'))).length,3);assert.equal(new Set(f.rows.map(x=>x.filePath)).size,3)
  const records=async r=>(await readFile(r.filePath,'utf8')).trimEnd().split('\n').map(l=>{try{return JSON.parse(l)}catch{return null}})
  const ar=await records(a),br=await records(b),cr=await records(c)
  assert.equal(ar[0].id,a.id);assert.equal(ar[0].cwd,a.cwd);assert.equal(ar[0].timestamp,a.createdAt)
  const completed=ar.filter(r=>r?.message?.stopReason==='stop')
  assert.equal(completed.length,22);assert.ok(completed.slice(0,-1).every(r=>r.message.duration>1234.5));assert.equal(completed.at(-1).message.duration,1234.5);assert.equal(completed.at(-1).message.ttft,250.25);assert.equal(completed.at(-1).duration,999999)
  assert.equal(ar.find(x=>x?.message?.stopReason==='aborted').message.duration,88000);assert.equal(ar.find(x=>x?.message?.stopReason==='toolUse').message.duration,44000)
  const bb=br.filter(r=>r?.message?.stopReason==='stop').at(-1).message,cc=cr.filter(r=>r?.message?.stopReason==='stop').at(-1).message
  assert.equal(bb.duration,5200);assert.equal(bb.ttft,6000);assert.equal(cc.duration,undefined);assert.equal(cc.ttft,80);assert.equal(cr.filter(r=>r===null).length,1)
  await f.verify(false);await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify();const priorB=await readFile(b.filePath,'utf8'),priorC=await readFile(c.filePath,'utf8')
  await f.replace();await f.verify();assert.equal((await records(a))[0].id,f.replacement.id);assert.notEqual((await records(a))[0].timestamp,a.createdAt);assert.equal(await readFile(b.filePath,'utf8'),priorB);assert.equal(await readFile(c.filePath,'utf8'),priorC);await assert.rejects(f.replace(),/answer-timing-fixture/)
  await writeFile(b.filePath,'mutated');await assert.rejects(f.verify(),/answer-timing-files/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('exact associated timing groups and per-label/per-value glyph oracle rejects mislabeled, missing or hidden output',()=>{
 const own=text=>({text,glyph:true,visible:true}),g={associated:true,label:own('Timings recorded by OMP:'),rows:[{dt:own('First token'),dd:own('250.3 ms')},{dt:own('Full request'),dd:own('1.2 s')}]},terms=['First token','Full request'],values=['250.3 ms','1.2 s']
 assert.ok(exactGroup(g,'Timings recorded by OMP:',terms,values)&&glyphGroup(g))
 for(const wrong of [{...g,associated:false},{...g,label:own('Other label')},{...g,rows:[g.rows[1],g.rows[0]]},{...g,rows:[{...g.rows[0],dd:own('Not recorded')},g.rows[1]]},{...g,rows:[g.rows[0]]}])assert.equal(exactGroup(wrong,'Timings recorded by OMP:',terms,values),false)
 for(const hidden of [{...g,label:{...g.label,glyph:false}},{...g,rows:[{...g.rows[0],dt:{...g.rows[0].dt,visible:false}},g.rows[1]]},{...g,rows:[{...g.rows[0],dd:{...g.rows[0].dd,glyph:false}},g.rows[1]]}])assert.equal(glyphGroup(hidden),false)
})
test('two exact parallel reads per pair, original body-consumption barrier, exact stale error only, no fallback/unknown IPC',async()=>{
 const prior={window:globalThis.window,document:globalThis.document},prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c)
 const rows=answers.map(a=>({...a,filePath:'/synthetic/'+a.file,projectKey:'/synthetic/Comparison',createdAt:'2026-12-01T10:00:00Z'})),[a,b,c]=rows
 const op=(r,error=false)=>({args:expectedArgs(r),body:error?staleError:expectedBody(r),error})
 let calls=[]
 const setup=({bypass=false,badBody=false,genericError=false}={})=>{
  calls=[];globalThis.document={};let stale=false,w
  w={console:{warn(){}},fetch:async(url,opt)=>{const cmd=decodeURIComponent(url.slice(prefix.length)),args=JSON.parse(opt.body);calls.push({cmd,args});let value='0.11.10',error=false
   if(cmd==='read_saved_answer_preview'){const r=rows.find(x=>x.filePath===args.path);assert.ok(r);assert.deepEqual(args,expectedArgs(r));if(stale&&r.id===a.id){error=true;value=genericError?{code:'unrelated',message:'read failed'}:staleError}else value=badBody?{...expectedBody(r),recordedTiming:{requestMs:99999}}:expectedBody(r)}
   return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json','Tauri-Response':error?'error':'ok'}})
  },__TAURI_INTERNALS__:{convertFileSrc:uri,async invoke(cmd,args){if(bypass)return '0.11.10';return(await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})).json()}}};globalThis.window=w;assert.ok(observe());return {p:w.__answerProof,call:(cmd,args={})=>w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)}),stale:()=>stale=true}
 }
 const canary=async p=>{assert.ok(p.canary());for(let i=0;i<20&&p.read().canaryPending;i++)await tick()}
 const pair=async(p,call,a,b,stale=false)=>{assert.ok(p.arm([op(a,stale),op(b)]));const [r1,r2]=await Promise.all([call('read_saved_answer_preview',expectedArgs(a)),call('read_saved_answer_preview',expectedArgs(b))]);assert.equal(p.read().pending,2);assert.equal(p.read().done,p.read().calls-2);assert.deepEqual(await r2.json(),expectedBody(b));assert.equal(p.read().pending,1);assert.deepEqual(await r1.json(),stale?staleError:expectedBody(a));return p.read()}
 try{
  let {p,call,stale}=setup();await canary(p);assert.ok(cleanTransport(p.read(),0));assert.ok(cleanTransport(await pair(p,call,a,b),2));assert.ok(cleanTransport(await pair(p,call,a,c),4));stale();assert.ok(cleanTransport(await pair(p,call,a,c,true),6,1));await canary(p);assert.ok(cleanTransport(p.read(),6,1,2));assert.equal(calls.length,8)
  ;({p,call}=setup());await canary(p);assert.ok(p.arm([op(a),op(b)]));assert.equal((await call('read_saved_answer_preview',{...expectedArgs(a),expectedCreatedAt:'wrong'})).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,1)
  ;({p,call}=setup({badBody:true}));await canary(p);assert.ok(p.arm([op(a),op(b)]));await(await call('read_saved_answer_preview',expectedArgs(a))).json();assert.ok(p.read().bad>0)
  ;({p,call,stale}=setup({genericError:true}));await canary(p);stale();assert.ok(p.arm([op(a,true),op(c)]));await(await call('read_saved_answer_preview',expectedArgs(a))).json();assert.equal(p.read().errors,0);assert.ok(p.read().bad>0)
  ;({p,call}=setup({bypass:true}));await canary(p);assert.equal(cleanTransport(p.read(),0),false)
  ;({p,call}=setup());await canary(p);window.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead');assert.equal(cleanTransport(p.read(),0),false)
  ;({p,call}=setup());await canary(p);for(const cmd of ['read_saved_answer_preview','read_session_transcript','bootstrap','start_terminal','write_terminal','plugin:opener|open_path'])assert.equal((await call(cmd)).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,6)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
const restored={afterScroll:true,documentFocused:true,homeReady:true,projectIdentity:true,modalClosed:true,openerFocused:true,openerVisible:true,openerGlyph:true,openerEnabled:true,outlineStyle:true,outlineWidth:true,outlineOffset:true,outlineColor:true,outlineBounds:true,outlineSides:true,focusVisible:false}
test('real opener ring is required independently of the focus-visible pseudo state',()=>{
 assert.ok(focusRestorePass(restored));assert.ok(focusRestorePass({...restored,focusVisible:true}))
 for(const key of Object.keys(restored).filter(x=>x!=='focusVisible'))assert.equal(focusRestorePass({...restored,[key]:false}),false,key)
 for(const bad of [{...restored,outlineColor:'transparent'},{...restored,focusVisible:'false'},{...restored,raw:'unexpected'},null,[]])assert.equal(validFocusRestore(bad),false)
})
const expectedCase={witnessBackendAcl:true,transportCanaries:2,actualExplicitPairs:3,actualPreviewReads:6,zeroSelectionReads:true,exactASelectedTiming:true,invalidTtftUnknown:true,missingBothUnknown:true,recordedModelTokensAndBody:true,visibleTimingLabelsValuesAndScope:true,actualPartialDisclosure:true,selectionClearsBoth:true,actualStaleHeaderRefused:true,staleNoTiming:true,exactFixtureReplacementOnly:true,settingsOtherFilesUnchanged:true,keyboardSelectAndEscapeFocus:true,unexpectedRouteIpc:0}
test('bounded receipt cannot pass inferred timing, extra reads, stale error, hidden or cleanup failure',()=>{
 const e={SOURCE_SHA:'a72654cd468b8ba999cf9c0324fc48ba8819984b',SOURCE_BRANCH:'dot/proof-saved-answer-timing-r3-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'},id=identity(e),r={...id,status:'passed',cases:[expectedCase],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86',focusRestore:restored},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 assert.deepEqual(admit(e,{...r,focusRestore:{...restored,focusVisible:true}},steps).receipt.focusRestore,{...restored,focusVisible:true})
 for(const key of Object.keys(restored).filter(x=>x!=='focusVisible'))assert.throws(()=>admit(e,{...r,focusRestore:{...restored,[key]:false}},steps))
 assert.throws(()=>admit(e,{...r,focusRestore:{...restored,extra:true}},steps));assert.throws(()=>admit(e,{...r,focusRestore:null},steps))
 const failedFocus={...id,status:'failed',focusRestore:{...restored,outlineSides:false}}
 assert.deepEqual(safeFailureRestore(id,failedFocus),failedFocus.focusRestore);assert.equal(safeFailureRestore(id,{...failedFocus,source:'wrong'}),null);assert.equal(safeFailureRestore(id,{...failedFocus,focusRestore:{...restored,extra:true}}),null)
 for(const delta of [{actualPreviewReads:7},{actualExplicitPairs:2},{zeroSelectionReads:false},{invalidTtftUnknown:false},{missingBothUnknown:false},{visibleTimingLabelsValuesAndScope:false},{actualStaleHeaderRefused:false},{staleNoTiming:false}])assert.throws(()=>admit(e,{...r,cases:[{...expectedCase,...delta}]},steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)));assert.throws(()=>admit(e,{...r,cleanupFailed:true},steps))
 const f={...id,status:'failed',failurePhase:'recorded-timing',cleanupFailed:false};applyCleanupFailure(f);assert.equal(safeFailurePhase(id,f),'recorded-timing');assert.equal(safeCleanupFailure(id,f),true);assert.equal(safeCleanupFailure(id,{...f,cleanupFailed:'raw'}),null);assert.throws(()=>admit(e,f,steps))
})
// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual scanner, strict read and compiled cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-saved-answer-timing-r3-native');assert.equal(process.env.SOURCE_SHA,'a72654cd468b8ba999cf9c0324fc48ba8819984b');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const rust=await readFile('product/src-tauri/src/sessions.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),view=await readFile('product/src/SavedAnswerComparison.tsx','utf8'),models=await readFile('product/src-tauri/src/models.rs','utf8')
 assert.ok(rust.includes('verify_saved_answer_header(')&&rust.includes('recorded_answer_timing(record)')&&rust.includes('saved_answer_model(record)')&&rust.includes('saved_answer_tokens(record)')&&rust.includes('malformed_records += 1')&&lib.includes('sessions::read_saved_answer_preview(')&&models.includes('pub recorded_timing: Option<TranscriptAnswerTiming>')&&view.includes('recordedTiming')&&view.includes('Promise.all([loadSavedAnswer(one), loadSavedAnswer(two)])'))
 const x=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot(')),positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(v=>x.indexOf(v));assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])));assert.ok(bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
 const parent=await realpath(process.env.RUNNER_TEMP);assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child);assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 const agent=join(root,'agent');await mkdir(agent,{mode:0o700});assert.ok(same(await realpath(agent),agent))
 for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.14'],[join(agent,'config.yml'),mark]])await writeFile(path,value,{flag:'wx'})
 const exe=await realpath(join(parent,win?'receiver.exe':'receiver'));assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
 const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
 const run=args=>{const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536});assert.ok(r.status===0&&r.stderr==='');return r.stdout}
 assert.ok(JSON.parse(run(['config','list','--json']))['input.confirmInterrupt'].value===true);assert.deepEqual(JSON.parse(run(['models','refresh','--json','--kind','all'])),{models:[]});assert.deepEqual(JSON.parse(run(['usage','--json'])),{reports:[]});assert.ok(run(['config','list']).includes('input.confirmInterrupt = true'));assert.ok(metadataAudit(await readFile(join(root,'receipt.log'),'utf8'),true))
})
