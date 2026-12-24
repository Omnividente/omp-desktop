import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {makeFixture,mark,expectedBatch,expectedPreview,expectedArgs,answerRows,staleError,metadataAudit,validGesture,bindEventReceiver,observe,exactGroup,glyphGroup} from './same-answer.mjs'
import {identity,admit,caseExpected,stepsExpected,safeFailurePhase,safeCleanupFailure,applyCleanupFailure,validFocusRestore,focusRestorePass} from './same-answer-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
const unpack=x=>x.answers?{...x,answers:x.answers.map(unpack)}:x.body==='__LONG_CROP__'?{...x,body:'x'.repeat(131071)}:x
test('physical isolated JSONL, nine completed records, exact crop and contrary later records, arrival and controlled ABA/revisions only',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'same-answer-unit-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log');await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings),[a,b]=f.rows
  assert.deepEqual(await readdir(join(root,'sessions')),['answer-a.jsonl']);assert.deepEqual(f.catalog(),[a])
  const records=async r=>(await readFile(r.filePath,'utf8')).trimEnd().split('\n').map(l=>{try{return JSON.parse(l)}catch{return null}})
  const ar=await records(a),completed=ar.filter(r=>r?.message?.stopReason==='stop'&&!r.message.content.some(c=>c.type==='toolCall'))
  assert.equal(ar[0].id,a.id);assert.equal(ar[0].cwd,a.cwd);assert.equal(ar[0].timestamp,a.createdAt)
  assert.equal(completed.length,9);assert.equal(new Set(completed.map(r=>r.id)).size,1);assert.equal(new Set(completed.map(r=>r.timestamp)).size,1)
  assert.deepEqual(completed.slice(-3).map(r=>r.message.content[1].text),answerRows(0).slice(-3).map(r=>r.text))
  assert.equal(completed[1].message.content[1].text,'x'.repeat(131071)+'😀 end')
  assert.equal(Buffer.byteLength(completed[1].message.content[1].text),131079);assert.equal(ar.filter(r=>r===null).length,1)
  assert.equal(ar.find(x=>x?.message?.stopReason==='aborted').message.content[1].text,'LATER_ABORTED');assert.ok(ar.some(x=>x?.message?.content.some(c=>c.type==='toolCall')))
  const batch=unpack(expectedBatch(0));assert.equal(batch.answers.length,8);assert.equal(batch.answers[0].body,'x'.repeat(131071));assert.ok(batch.answers[0].cropped&&batch.partial&&batch.olderOmitted&&batch.answers.every(r=>r.partial))
  assert.deepEqual(batch.answers.slice(-3).map(r=>r.recordedTiming),[{requestMs:1234.5,firstTokenMs:250.25},{requestMs:5200},null])
  await f.verify(false);await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify()
  const aBefore=await readFile(a.filePath,'utf8');await f.arrive();const bBefore=await readFile(b.filePath,'utf8');assert.equal(f.catalog().length,2)
  await f.replace();assert.equal((await records(a))[0].id,f.replacement.id);await f.restoreA();assert.equal(await readFile(a.filePath,'utf8'),aBefore)
  await f.freshness(1);assert.equal(f.revision,1);await f.freshness(2);assert.equal(f.current,f.revisions[2]);assert.equal((await records(a)).find(r=>r?.message?.content?.some(c=>c.text==='Final fresh answer C')).id,'same-source-id')
  const final=await readFile(a.filePath,'utf8');await f.staleHeader();assert.equal((await records(a))[0].id,f.stale.id);await f.restoreFinal();assert.equal(await readFile(a.filePath,'utf8'),final);assert.equal(await readFile(b.filePath,'utf8'),bBefore)
  await assert.rejects(f.freshness(1),/same-answer-fixture/);await writeFile(b.filePath,'mutated');await assert.rejects(f.verify(),/same-answer-settings/)
 }finally{await rm(root,{recursive:true,force:true})}
})
const listenerWindow=(callback=()=>{})=>{
 const win={__TAURI_INTERNALS__:{runCallback:callback}}
 const map=Object.create(null),reg=Object.create(null)
 Object.defineProperty(map,'single-instance',{value:reg})
 Object.defineProperty(reg,'12',{value:{handlerId:55,target:{kind:'Any'}},configurable:true})
 Object.defineProperty(win,'__internal_unstable_listeners_object_id__',{value:map})
 Object.defineProperty(win,'__internal_unstable_listeners_function_id__',{value:function (eventData, ids) {
   const listeners = (window['__internal_unstable_listeners_object_id__'] && window['__internal_unstable_listeners_object_id__'][eventData.event]) || []
   for (const id of ids) {
     const listener = listeners[id]
     if (listener) {
       eventData.id = id
       window.__TAURI_INTERNALS__.runCallback(listener.handlerId, eventData)
     }
   }
 }})
 return {win,reg}
}
test('exact original registered event receiver; missing, additional, changed listener and foreign event fail',()=>{
 const prior=globalThis.window,received=[]
 try{
  const {win:w,reg}=listenerWindow((id,data)=>received.push({id,data}));globalThis.window=w;const bound=bindEventReceiver(w);assert.ok(bound?.valid())
  assert.equal(bound.emit({event:'single-instance',payload:{workspace:null,error:null}}),true)
  assert.deepEqual(received,[{id:55,data:{event:'single-instance',payload:{workspace:null,error:null},id:12}}])
  assert.equal(bound.emit({event:'other',payload:{}}),false)
  Object.defineProperty(reg,'13',{value:{handlerId:56,target:{kind:'Any'}},configurable:true});assert.equal(bound.valid(),false);assert.equal(bindEventReceiver(w),null);delete reg['13']
  reg['12'].target.kind='Window';assert.equal(bindEventReceiver(w),null);assert.equal(bound.valid(),false)
  assert.equal(bindEventReceiver({}),null)
 }finally{globalThis.window=prior}
})
test('real body-consumption barrier, held original batch, exact refresh/read shape and fail-closed unknown transport',async()=>{
 const prior={window:globalThis.window,document:globalThis.document},prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c)
 const row={id:'a',filePath:'/synthetic/A.jsonl',cwd:'/synthetic/Comparison',projectKey:'/synthetic/Comparison',createdAt:'2026-12-01T10:00:00Z',updatedAt:1,title:'A',hasMessages:true},rev={...row,updatedAt:2}
 const setup=({bypass=false,badBody=false,badRefresh=false}={})=>{
  const calls=[];let changed=false,refreshPromise
  const {win:w}=listenerWindow((id,data)=>{assert.equal(id,55);assert.deepEqual(data.payload,{workspace:null,error:null});changed=true;refreshPromise=w.__TAURI_INTERNALS__.invoke('bootstrap',{})})
  globalThis.window=w;globalThis.document={addEventListener(){}}
  w.console={warn(){}};w.fetch=async(url,opt)=>{
   const cmd=decodeURIComponent(url.slice(prefix.length)),args=JSON.parse(opt.body);calls.push({cmd,args});let value='0.11.10'
   if(cmd==='read_saved_answer_preview'){assert.deepEqual(args,expectedArgs(changed?rev:row,true));value=unpack(expectedBatch(changed?1:0));if(badBody)value={...value,olderOmitted:false}}
   else if(cmd==='bootstrap')value={sessions:[badRefresh?row:rev],workspaces:[{path:row.cwd}]}
   return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})
  }
  Object.assign(w.__TAURI_INTERNALS__,{convertFileSrc:uri,async invoke(cmd,args){if(bypass)return '0.11.10';return(await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})).json()}})
  assert.ok(observe({project:row.cwd,projectKey:row.projectKey},bindEventReceiver))
  return {p:w.__sameAnswerProof,call:(cmd,args={})=>w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)}),calls,refreshed:()=>refreshPromise}
 }
 const canary=async p=>{assert.ok(p.canary());for(let i=0;i<20&&p.read().canaryPending;i++)await tick()}
 const op={name:'actual-held',args:expectedArgs(row,true),body:expectedBatch(0),hold:true}
 try{
  let {p,call,calls,refreshed}=setup();await canary(p);assert.ok(p.read().ready);assert.ok(p.armRead([op]))
  let response=await call('read_saved_answer_preview',op.args);assert.equal(p.read().readDone,0);assert.equal(p.read().pending,1);assert.equal(p.read().held,null);assert.equal(p.armRefresh('before-consumption',[rev]),false)
  let settled=false;const body=response.json().then(v=>{settled=true;return v});for(let i=0;i<20&&!p.read().held;i++)await tick()
  assert.equal(p.read().held,'actual-held');assert.equal(settled,false);assert.equal(p.read().readDone,0);assert.ok(p.armRefresh('actual-refresh',[rev]));assert.ok(p.refresh());await refreshed();assert.equal(p.read().refreshDone,1);assert.equal(p.read().pending,1);assert.equal(p.read().readDone,0)
  assert.ok(p.release());assert.deepEqual(await body,unpack(expectedBatch(0)));assert.equal(p.read().ready,true);assert.equal(p.read().readDone,1);assert.equal(calls.length,3);assert.ok(p.canary());for(let i=0;i<20&&p.read().canaryPending;i++)await tick();assert.equal(p.read().canaries,2)
  ;({p,call,calls}=setup());await canary(p);assert.ok(p.armRead([op]));assert.equal((await call('read_saved_answer_preview',{...op.args,expectedId:'wrong'})).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,1)
  ;({p,call}=setup({badBody:true}));await canary(p);assert.ok(p.armRead([{...op,hold:false}]));await(await call('read_saved_answer_preview',op.args)).json();assert.ok(p.read().bad>0)
  ;({p,refreshed}=setup({badRefresh:true}));await canary(p);assert.ok(p.armRefresh('wrong',[rev]));assert.ok(p.refresh());await refreshed();assert.equal(p.read().refreshDone,0);assert.ok(p.read().bad>0)
  ;({p}=setup({bypass:true}));await canary(p);assert.equal(p.read().ready,false)
  ;({p}=setup());await canary(p);window.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead');assert.equal(p.read().ready,false)
  ;({p,call,calls}=setup());await canary(p);for(const cmd of ['read_saved_answer_preview','bootstrap','start_terminal','write_terminal','plugin:event|emit','plugin:opener|open_path'])assert.equal((await call(cmd)).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,6)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('gesture oracle rejects reused live node, unknown target, premature release, missing committed repeat and extra reads',()=>{
 const first={kind:'keydown',target:'old',active:'old',repeat:false,oldConnected:true,readCalls:3,readDone:3,newEnabled:true,held:false},repeat={kind:'keydown',target:'new',active:'new',repeat:true,oldConnected:false,readCalls:4,readDone:4,newEnabled:true,held:false},up={...repeat,kind:'keyup',repeat:false}
 const g={kind:'Enter',events:[first,repeat,up],oldConnected:false,sameNode:false,newEnabled:true}
 assert.ok(validGesture(g,'Enter','released',3));for(const bad of [{...g,oldConnected:true},{...g,sameNode:true},{...g,events:[first,up]},{...g,events:[first,{...repeat,readCalls:5},up]},{...g,events:[{...first,target:'other'},repeat,up]},{...g,events:[first,{...repeat,readDone:3},up]},{...g,events:[first,{...repeat,held:true},up]}])assert.equal(validGesture(bad,'Enter','released',3),false)
 const s={...g,kind:'Space',events:[first,{...up,readCalls:3,readDone:3}]};assert.ok(validGesture(s,'Space','released',3));assert.equal(validGesture({...s,events:[first,up]},'Space','released',3),false)
 const m={...g,kind:'mouse',events:[{...first,kind:'pointerdown'},{...up,kind:'pointerup',readCalls:3,readDone:3}]};assert.ok(validGesture(m,'mouse','released',3));assert.equal(validGesture({...m,events:[m.events[0],{...m.events[1],oldConnected:true}]},'mouse','released',3),false)
})
const restored={afterScroll:true,documentFocused:true,homeReady:true,projectIdentity:true,modalClosed:true,openerFocused:true,openerVisible:true,openerGlyph:true,openerEnabled:true,outlineStyle:true,outlineWidth:true,outlineOffset:true,outlineColor:true,outlineBounds:true,outlineSides:true,outlineContrast:true,focusVisible:false}
test('associated visible timing labels, real opener ink and bounded exact receipt required',()=>{
 const own=text=>({text,glyph:true,visible:true}),g={associated:true,label:own('Timings recorded by OMP:'),rows:[{dt:own('First token'),dd:own('Not recorded')},{dt:own('Full request'),dd:own('5.2 s')}]}
 assert.ok(exactGroup(g,'Timings recorded by OMP:',['First token','Full request'],['Not recorded','5.2 s'])&&glyphGroup(g));assert.equal(glyphGroup({...g,rows:[{...g.rows[0],dd:{...g.rows[0].dd,glyph:false}},g.rows[1]]}),false)
 assert.ok(focusRestorePass(restored));for(const k of Object.keys(restored).filter(x=>x!=='focusVisible'))assert.equal(focusRestorePass({...restored,[k]:false}),false);assert.equal(validFocusRestore({...restored,raw:'unexpected'}),false)
 const e={SOURCE_SHA:'c21d376f9aa768f9ac11e9d3c3170f29a01e8fbc',SOURCE_BRANCH:'dot/proof-same-session-answer-comparison-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'},id=identity(e),r={...id,status:'passed',cases:[{...caseExpected}],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86',focusRestore:restored},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const delta of [{actualPreviewReads:7},{actualBootstrapRefreshes:4},{actualUtf8Cropping:false},{actualHeldMouseABA:false},{actualHeldSpaceFreshness:false},{actualHeldEnterOldIgnored:false},{actualStaleHeaderRefused:false},{visibleEscapeFocus:false}])assert.throws(()=>admit(e,{...r,cases:[{...caseExpected,...delta}]},steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)));assert.throws(()=>admit(e,{...r,focusRestore:{...restored,outlineSides:false}},steps));assert.throws(()=>admit(e,{...r,focusRestore:{...restored,outlineContrast:false}},steps));assert.throws(()=>admit(e,{...r,focusRestore:{...restored,outlineContrast:'3:1'}},steps))
 const f={...id,status:'failed',failurePhase:'gesture',cleanupFailed:false};applyCleanupFailure(f);assert.equal(safeFailurePhase(id,f),'gesture');assert.equal(safeCleanupFailure(id,f),true);assert.throws(()=>admit(e,f,steps))
})
// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual scanner, strict read and compiled cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-same-session-answer-comparison-native');assert.equal(process.env.SOURCE_SHA,'c21d376f9aa768f9ac11e9d3c3170f29a01e8fbc');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const rust=await readFile('product/src-tauri/src/sessions.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),view=await readFile('product/src/SavedAnswerComparison.tsx','utf8'),models=await readFile('product/src-tauri/src/models.rs','utf8')
 assert.ok(rust.includes('verify_saved_answer_header(')&&rust.includes('recorded_answer_timing(record)')&&rust.includes('saved_answer_model(record)')&&rust.includes('saved_answer_tokens(record)')&&rust.includes('malformed_records += 1')&&lib.includes('sessions::read_saved_answer_preview(')&&models.includes('pub recorded_timing: Option<TranscriptAnswerTiming>')&&rust.includes('const SAVED_ANSWER_PREVIEW_BATCH: usize = 8;')&&rust.includes('const SAVED_ANSWER_PREVIEW_BYTES: usize = 128 * 1024;')&&lib.includes('sessions::read_saved_answer_previews(')&&lib.includes('recent_answers: Option<bool>')&&view.includes('key={readActivationKey}')&&view.includes('recordedTiming')&&view.includes('Promise.all([loadSavedAnswer(one), loadSavedAnswer(two)])'))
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
