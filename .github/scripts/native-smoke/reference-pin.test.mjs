import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {makeFixture,mark,entries,metadata,refKey,metadataAudit,transcriptBody,observeStorage,cleanStorage,observe,validGesture,readerSample,rowTextSample} from './reference-pin.mjs'
import {identity,admit,caseExpected,stepsExpected,safeFailurePhase,safeCleanupFailure,applyCleanupFailure,validFocusRestore,focusRestorePass,readerChecksPass,validReaderChecks,safeFailureReaders} from './reference-pin-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
const row={id:'reference-session',filePath:'/synthetic/reference.jsonl',cwd:'/synthetic/References',createdAt:'2026-12-01T10:00:00Z',projectKey:'/synthetic/References',title:'Reference fixture',updatedAt:1234,hasMessages:true}
const f={row,entries,project:row.cwd,legacy:JSON.stringify([metadata(row,'pin-c')],null,2)+'\n',invalid:'{"invalid":',cap:Array.from({length:128},(_,i)=>({...metadata(row,'source-'+i),path:'/synthetic/missing-'+i+'.jsonl',sessionId:'missing-'+i}))}
const wire=(partial=false)=>({session:{...row,updatedAt:row.updatedAt+(partial?2000:0)},updatedAt:row.updatedAt+(partial?2000:0),truncated:false,incompleteLastRecord:false,malformedRecords:partial?1:0,...(!partial?{sourceIdentityVerified:true}:{}),entries:entries.map(e=>({...e,timestamp:'2026-12-02T10:00:00Z',dialogueText:e.text,category:'dialogue',kind:'message',...(!partial?{bookmarkable:true}:{})}))})
test('actual physical isolated JSONL and precise metadata, controlled malformed row restored byte-identically',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'reference-pin-unit-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log');await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings),original=await readFile(f.row.filePath,'utf8'),records=original.trimEnd().split('\n').map(l=>JSON.parse(l))
  assert.equal(records[0].id,f.row.id);assert.equal(records[0].cwd,f.row.cwd);assert.equal(records[0].timestamp,f.row.createdAt)
  assert.deepEqual(records.slice(1).map(r=>[r.id,r.message.role,r.message.content[0].text]),entries.map(e=>[e.id,e.role,e.text]))
  assert.equal(new Set(records.map(r=>r.id)).size,5);assert.equal(f.cap.length,128);assert.equal(new Set(f.cap.map(refKey)).size,128);assert.deepEqual(await readdir(join(root,'sessions')),['reference.jsonl'])
  for(const m of [...f.marks,...f.cap])assert.deepEqual(Object.keys(m),['path','cwd','sessionId','createdAt','entryId'])
  assert.equal(JSON.stringify(f.marks).includes(entries[0].text),false);await f.verify(false)
  await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify();await f.damage();assert.equal((await readFile(f.row.filePath,'utf8')),original+'{malformed synthetic record}\n');await f.restore();assert.equal(await readFile(f.row.filePath,'utf8'),original)
  await writeFile(f.row.filePath,'mutated');await assert.rejects(f.verify(),/reference-pin-settings/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('wire requires exact ordered source IDs and strict complete/partial evidence',()=>{
 assert.ok(transcriptBody(wire(),f,false));assert.ok(transcriptBody(wire(true),f,true))
 for(const wrong of [{...wire(),sourceIdentityVerified:false},{...wire(),truncated:true},{...wire(),session:{...row,id:'wrong'}},{...wire(),session:{...row,filePath:'wrong'}},{...wire(),entries:[...wire().entries.slice(0,3)]},{...wire(),entries:[wire().entries[1],wire().entries[0],...wire().entries.slice(2)]},{...wire(),entries:wire().entries.map(e=>({...e,bookmarkable:false}))},{...wire(true),sourceIdentityVerified:true}])assert.equal(transcriptBody(wrong,f,wrong.malformedRecords===1),false)
})
class FakeStorage{
 constructor(){this.data=new Map([['other','untouched']])}
 get length(){return this.data.size}
 key(i){return [...this.data.keys()][i]??null}
 getItem(k){return this.data.get(k)??null}
 setItem(k,v){this.data.set(String(k),String(v))}
 removeItem(k){this.data.delete(k)}
 clear(){this.data.clear()}
}
test('delegate-only Storage interface guard distinguishes fixture seeds, exact writes and direct other-key mutation',()=>{
 const prior={window:globalThis.window,document:globalThis.document},legacy='omp-desktop:transcript-bookmarks-v1',pins='omp-desktop:transcript-reference-marks-v1'
 const original={set:FakeStorage.prototype.setItem,remove:FakeStorage.prototype.removeItem,clear:FakeStorage.prototype.clear}
 const setup=()=>{Object.assign(FakeStorage.prototype,{setItem:original.set,removeItem:original.remove,clear:original.clear});const ls=new FakeStorage();globalThis.window={localStorage:ls};globalThis.document={querySelector:()=>null};assert.ok(observeStorage({legacy:f.legacy,cap:f.cap,invalid:f.invalid}));return {ls,p:window.__pinStorage}}
 try{
  let {ls,p}=setup();assert.ok(cleanStorage(p.read(),null,0,0));assert.equal(ls.getItem(legacy),f.legacy)
  for(let i=1;i<=5;i++){const raw=JSON.stringify([metadata(row,'pin-'+i)]);assert.ok(p.arm(raw));ls.setItem(pins,raw);assert.ok(cleanStorage(p.read(),raw,i,0))}
  assert.ok(p.seed('invalid'));assert.ok(cleanStorage(p.read(),f.invalid,5,1));assert.ok(p.seed('capacity'));assert.ok(cleanStorage(p.read(),JSON.stringify(f.cap),5,2));assert.equal(p.read().writes,5)
  const raw=JSON.stringify(f.cap.slice(1));assert.ok(p.arm(raw));ls.setItem(pins,raw);assert.ok(cleanStorage(p.read(),raw,6,2))
  ls.removeItem('omp-desktop:omp-update-snoozed-until');assert.equal(p.read().reminderNoops,1);assert.equal(ls.getItem('other'),'untouched')
  ;({ls,p}=setup());assert.throws(()=>ls.setItem(pins,'[]'));assert.equal(p.read().bad,1)
  ;({ls,p}=setup());assert.throws(()=>ls.setItem(legacy,'[]'));assert.equal(ls.getItem(legacy),f.legacy)
  ;({ls,p}=setup());assert.ok(p.arm('[]'));assert.throws(()=>ls.setItem(pins,'[{"text":"private"}]'));assert.equal(p.read().writes,0)
  ;({ls,p}=setup());original.set.call(ls,'other','changed');assert.equal(p.read().unchanged,false)
  ;({ls,p}=setup());assert.throws(()=>ls.clear());assert.throws(()=>ls.removeItem('other'))
 }finally{Object.assign(FakeStorage.prototype,{setItem:original.set,removeItem:original.remove,clear:original.clear});globalThis.window=prior.window;globalThis.document=prior.document}
})
test('body consumption, exact per-read args and transport fail closed before dispatch',async()=>{
 const prior={window:globalThis.window,document:globalThis.document},prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c)
 const setup=({bypass=false,badBody=false}={})=>{
  const calls=[];let partial=false,w
  globalThis.document={addEventListener(){}}
  w={console:{warn(){}},fetch:async(url,opt)=>{const cmd=decodeURIComponent(url.slice(prefix.length)),args=JSON.parse(opt.body);calls.push({cmd,args});let value='0.11.10'
   if(cmd==='read_session_transcript'){assert.deepEqual(args,{path:row.filePath});value=wire(partial);if(badBody)value={...value,entries:[]}}
   return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})
  },__TAURI_INTERNALS__:{convertFileSrc:uri,async invoke(cmd,args){if(bypass)return '0.11.10';return(await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})).json()}}};globalThis.window=w;assert.ok(observe(f,transcriptBody))
  return {p:w.__pinProof,call:(cmd,args={})=>w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)}),calls,partial:()=>partial=true}
 }
 const canary=async p=>{assert.ok(p.canary());for(let i=0;i<20&&p.read().canaryPending;i++)await tick()}
 try{
  let {p,call,calls,partial}=setup();await canary(p);assert.ok(p.read().ready);assert.ok(p.arm('first',false));let r=await call('read_session_transcript',{path:row.filePath});assert.equal(p.read().pending,1);assert.equal(p.read().done,0);assert.equal(p.arm('bad',false),false);await r.json();assert.equal(p.read().done,1);partial();assert.ok(p.arm('partial',true));await(await call('read_session_transcript',{path:row.filePath})).json();assert.deepEqual(p.read().readTrace,['first','partial'])
  ;({p,call,calls}=setup());await canary(p);assert.ok(p.arm('first',false));assert.equal((await call('read_session_transcript',{path:row.filePath,expectedIdentity:{id:row.id}})).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.ok(p.read().bad)
  ;({p,call}=setup({badBody:true}));await canary(p);assert.ok(p.arm('first',false));await(await call('read_session_transcript',{path:row.filePath})).json();assert.ok(p.read().bad)
  ;({p}=setup({bypass:true}));await canary(p);assert.equal(p.read().ready,false)
  ;({p,call,calls}=setup());await canary(p);for(const cmd of ['read_session_transcript','read_transcript_page','bootstrap','start_terminal','write_terminal','plugin:event|emit','plugin:opener|open_path'])assert.equal((await call(cmd)).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,7)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
function readerView(partial=false,lf=false){
 return {shell:true,terminalPanes:0,activeProject:[f.project],projectPaths:[f.project],modal:true,valid:true,title:{text:f.row.title},path:{text:f.row.filePath},rows:entries.map((e,index)=>({index,hasExactIndex:true,role:e.role,category:'dialogue',body:{text:e.text+(lf?'\n':''),plain:{owned:true,paragraphInnerText:e.text,paragraphTextContent:e.text,containerTextContent:e.text,layout:true,viewport:true,contrast:true}},star:{present:!partial,ownedCount:partial?0:1,ownedButton:!partial,label:'Pin message (separate from reading bookmark)',pressed:partial?null:'false'}})),starCount:partial?0:4}
}
test('exact owned single-paragraph WebKit terminal LF only; no trim, extra text, malformed DOM, invisible glyph or wrong row accepts',()=>{
 const pass=(v,p=false)=>Object.values(readerSample(v,f,p)).every(Boolean)
 assert.ok(pass(readerView()));assert.ok(pass(readerView(false,true)));assert.ok(pass(readerView(true,true),true))
 assert.equal(readerView(false,true).rows.every(r=>r.body.text===entries[r.index].text),false,'prior exact-container comparison rejects the observed single LF')
 const negative=(change,field)=>{const v=readerView(false,true);change(v.rows[0],v);const sample=readerSample(v,f,false);assert.equal(sample[field],false,field);assert.equal(Object.values(sample).every(Boolean),false)}
 for(const text of [' '+entries[0].text,entries[0].text+' ',entries[0].text+'\n\n',entries[0].text.replace('first ','first\n'),'Wrong synthetic paragraph'])negative(r=>{r.body.text=text},'containerInnerText')
 for(const field of ['paragraphInnerText','paragraphTextContent','containerTextContent']){
  negative(r=>{r.body.plain[field]=entries[0].text+'\n'},field)
  negative(r=>{r.body.plain[field]='Wrong synthetic paragraph'},field)
 }
 for(const [which,field] of [['owned','ownedPlain'],['layout','paragraphLayout'],['contrast','paragraphContrast']])negative(r=>{r.body.plain[which]=false},field)
 negative(r=>{r.role='assistant'},'roleCategory');negative(r=>{r.category='service'},'roleCategory');negative(r=>{r.hasExactIndex=false},'orderedIndices')
 negative((r,v)=>{v.rows[1].index=0},'orderedIndices');negative((r,v)=>{v.rows.push({...r})},'rowCount')
 negative(r=>{r.star.ownedCount=2},'ownedStars');negative(r=>{r.star.ownedButton=false},'ownedStars')
 assert.equal(Object.values(rowTextSample(undefined,entries[0].text)).every(Boolean),false)
})
test('retired held native-target trace and bounded receipt reject stale node/extra write/hidden focus',()=>{
 const d={kind:'pointerdown',target:'old',repeat:false,oldConnected:true,otherConnected:true,calls:1,writes:2},e={...d,kind:'keydown'},up={...d,kind:'pointerup',target:'new',oldConnected:false,writes:3}
 const g={events:[d,e,up],oldConnected:false,otherConnected:true,sameOld:false,sameOther:true}
 assert.ok(validGesture(g,'same','released',1,2))
 for(const q of [{...g,oldConnected:true},{...g,sameOther:false},{...g,events:[d,up]},{...g,events:[d,e,{...up,writes:4}]},{...g,events:[d,{...e,target:'else'},up]},{...g,events:[d,e,{...up,oldConnected:true}]}])assert.equal(validGesture(q,'same','released',1,2),false)
 const cross={...g,otherConnected:false,sameOther:false,events:[d,{...e,target:'other'},{...up,otherConnected:false}]};assert.ok(validGesture(cross,'cross','released',1,2))
 const focus={documentFocused:true,modalOpen:true,exactStar:true,starFocused:true,starVisible:true,starIcon:true,starEnabled:true,focusVisible:true,outlineStyle:true,outlineWidth:true,outlineOffset:true,outlineColor:true,outlineBounds:true,outlineSides:true,outlineContrast:true}
 assert.ok(focusRestorePass(focus));for(const k of Object.keys(focus))assert.equal(focusRestorePass({...focus,[k]:false}),false,k);assert.equal(validFocusRestore({...focus,raw:'unexpected'}),false)
 const e0={SOURCE_SHA:'fe7708d29a37ec41443ce9d749ed457c34164563',SOURCE_BRANCH:'dot/proof-reference-pins-linux-r3',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux'},id=identity(e0),readerChecks=Object.fromEntries(['initial','reopen','partial-refresh','malformed-storage','capacity'].map(name=>[name,readerSample(readerView(name==='partial-refresh'),f,name==='partial-refresh')])),r={...id,status:'passed',cases:[{...caseExpected,reminderNoops:15}],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:'b'.repeat(64),engine:'WebKitGTK',engineVersion:'2.52.6-0ubuntu0.24.04.2',focusRestore:focus,readerChecks},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e0,r,steps).receipt,r)
 assert.throws(()=>identity({...e0,RUNNER_OS:'Windows'}));assert.throws(()=>admit(e0,{...r,engineVersion:'2.52.7'},steps))
 assert.ok(readerChecksPass(readerChecks));assert.equal(readerChecksPass({initial:readerChecks.initial}),false)
 for(const k of Object.keys(readerChecks.initial)){const bad={...readerChecks,initial:{...readerChecks.initial,[k]:false}};assert.equal(readerChecksPass(bad),false,k);assert.throws(()=>admit(e0,{...r,readerChecks:bad},steps))}
 assert.equal(validReaderChecks({capacity:readerChecks.capacity}),false)
 assert.equal(validReaderChecks({...readerChecks,initial:{...readerChecks.initial,raw:'unexpected'}}),false)
 assert.deepEqual(safeFailureReaders(id,{...id,status:'failed',readerChecks:{initial:{...readerChecks.initial,containerInnerText:false}}}),{initial:{...readerChecks.initial,containerInnerText:false}})
 assert.equal(safeFailureReaders(id,{...id,status:'failed',readerChecks:{initial:{...readerChecks.initial,raw:'unexpected'}}}),null)
 for(const delta of [{actualTranscriptReads:6},{exactExplicitMetadataWrites:8},{sameStarMixedOldReleaseNoWrite:false},{crossStarCapReleaseNoWrite:false},{legacyV1ByteIdentical:false},{reminderNoops:513}])assert.throws(()=>admit(e0,{...r,cases:[{...caseExpected,reminderNoops:15,...delta}]},steps))
 assert.throws(()=>admit(e0,r,steps.slice(0,-1)));assert.throws(()=>admit(e0,{...r,focusRestore:{...focus,outlineContrast:false}},steps))
 const fail={...id,status:'failed',failurePhase:'gesture',cleanupFailed:false};applyCleanupFailure(fail);assert.equal(safeFailurePhase(id,fail),'gesture');assert.equal(safeCleanupFailure(id,fail),true);assert.throws(()=>admit(e0,fail,steps))
})
// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual scanner, strict read and compiled cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-reference-pins-linux-r3');assert.equal(process.env.SOURCE_SHA,'fe7708d29a37ec41443ce9d749ed457c34164563');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const rust=await readFile('product/src-tauri/src/sessions.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),view=await readFile('product/src/TranscriptModal.tsx','utf8'),storage=await readFile('product/src/transcriptReferenceMarks.ts','utf8')
 assert.ok(rust.includes('read_transcript_with_source_binding(')&&rust.includes('source_binding && result.malformed_records == 0')&&lib.includes('sessions::read_session_transcript(&path, &root)?')&&view.includes('function TranscriptReferencePin(')&&view.includes('managing={manageReferences}')&&storage.includes('referenceMarkDeviceLimit = 128')&&storage.includes('referenceMarkSessionLimit = 8'))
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
