import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {makeFixture,mark,projectPlan,scheduleSnapshot,exactRows,observe,cleanTransport,metadataAudit} from './schedules.mjs'
import {identity,admit,stepsExpected,safeFailurePhase} from './schedules-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
test('canonical isolated JSONL fixture, 24 actual project identities and seven omitted records',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'schedule-unit-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log')
  await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings);await f.verify(false);assert.equal(f.projects.length,24);assert.equal(f.rows.length,31);assert.equal((await readdir(join(root,'sessions'))).length,31)
  const {projects}=projectPlan(root);assert.deepEqual(f.projects,projects);assert.equal(projects[12].name,projects[23].name);assert.notEqual(projects[12].path,projects[23].path);await assert.rejects(lstat(projects[22].path),e=>e.code==='ENOENT')
  assert.deepEqual(f.eligible.map(r=>r.title),Array.from({length:24},(_,i)=>'Schedule '+(24-i)));assert.equal(f.eligible[0].sessionId,f.eligible.at(-1).sessionId);assert.notEqual(f.eligible[0].projectPath,f.eligible.at(-1).projectPath)
  const earliest=(await readFile(f.eligible[0].filePath,'utf8')).trimEnd().split('\n').map(JSON.parse);assert.deepEqual(earliest.map(x=>x.type),['session','custom']);assert.equal(earliest[1].data.prompts.length,3);assert.equal(Math.min(...earliest[1].data.prompts.map(x=>x.dueAt)),f.eligible[0].due);assert.notEqual(earliest[1].data.prompts[0].dueAt,f.eligible[0].due)
  const rows=f.rows.filter(r=>!f.eligible.includes(r));assert.equal(rows.length,7);const alias=rows.find(r=>r.title==='Wrong folder alias');assert.notEqual(alias.cwd,alias.projectPath);assert.ok(same(await realpath(alias.cwd),alias.projectPath))
  const dup=rows.filter(r=>r.title.startsWith('Duplicate ID'));assert.equal(dup[0].sessionId,dup[1].sessionId);assert.notEqual(dup[0].filePath,dup[1].filePath)
  const cancel=JSON.parse((await readFile(rows.find(r=>r.title==='Cancelled queue').filePath,'utf8')).trimEnd().split('\n').at(-1));assert.deepEqual(cancel.data.prompts,[])
  await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify(true);await writeFile(f.eligible[0].filePath,'mutated');await assert.rejects(f.verify(true),/schedules-history/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('exact ordered rows bind title, project name/path, literal session path, count and local due',()=>{
 const es=[{title:'Schedule 24',project:'Shared',projectPath:'/a/Shared',filePath:'/sessions/a.jsonl',count:3},{title:'Schedule 13',project:'Shared',projectPath:'/b/Shared',filePath:'/sessions/b.jsonl',count:1}],times=['Jan 2, 2027, 12:01 PM','Jan 2, 2027, 12:12 PM']
 const rows=es.map((e,i)=>({title:e.title,project:e.project,projectPath:e.projectPath,summary:e.count+' saved · next '+times[i],filePath:e.filePath})),v={rows,times,privateBody:false,rowLayouts:true,chromeGlyphs:true}
 assert.ok(exactRows(v,es,true));for(const bad of [{...v,rows:[...rows].reverse()},{...v,privateBody:true},{...v,rowLayouts:false},{...v,chromeGlyphs:false},{...v,rows:[{...rows[0],filePath:rows[1].filePath},rows[1]]},{...v,rows:[{...rows[0],projectPath:rows[1].projectPath},rows[1]]},{...v,rows:[{...rows[0],summary:'1 saved · next '+times[0]},rows[1]]},{...v,rows:[...rows,rows[0]]},{...v,times:[times[1],times[0]]}])assert.equal(exactRows(bad,es,true),false)
 assert.ok(metadataAudit('list\nusage\nmodel-refresh\ntext\n',true));assert.ok(metadataAudit('list\nmodel-refresh\nusage\ntext\n',true));assert.equal(metadataAudit('list\nmodel-list\nusage\ntext\n',true),false);assert.deepEqual(scheduleSnapshot(10,0).data.prompts,[])
})
test('custom protocol canaries prove interception before/after; prelatched bypass or fallback and extra scan/terminal requests rejected',async()=>{
 const prior=globalThis.window;let calls=[]
 const create=(bypass=false)=>{
  calls=[];const prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c)
  const w={console:{warn(){}},fetch:async(url)=>{calls.push(decodeURIComponent(url.slice(prefix.length)));return new Response('"0.11.10"',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})},__TAURI_INTERNALS__:{convertFileSrc:uri,async invoke(cmd,args){if(bypass)return '0.11.10';return (await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})).json()}}};globalThis.window=w;assert.ok(observe());return w.__schedulesProof
 }
 const run=async p=>{assert.ok(p.canary());for(let i=0;i<20&&p.read().pending;i++)await tick()}
 try{
  let p=create();await run(p);assert.ok(cleanTransport(p.read(),1));await run(p);assert.ok(cleanTransport(p.read(),2));assert.deepEqual(calls,['plugin:app|version','plugin:app|version'])
  p=create(true);await run(p);assert.equal(cleanTransport(p.read(),1),false);assert.equal(p.read().canaryCalls,0);assert.equal(p.read().bad,1)
  p=create();await run(p);window.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead');assert.equal(cleanTransport(p.read(),1),false);assert.equal(p.canary(),false)
  p=create();await run(p);for(const cmd of ['bootstrap','load_omp_config','save_workspace_selection','read_session_transcript','start_terminal','write_terminal','plugin:opener|open_path']){const r=await window.fetch('http://ipc.localhost/'+encodeURIComponent(cmd),{method:'POST',body:'{}'});assert.equal(r.headers.get('Tauri-Response'),'error')}
  assert.deepEqual(calls,['plugin:app|version']);assert.equal(p.read().bad,7);assert.equal(cleanTransport(p.read(),1),false)
 }finally{globalThis.window=prior}
})
test('bounded receipt cannot pass missing, contaminated or diagnostic-only evidence',()=>{
 const e={SOURCE_SHA:'c35edcf482fd15872e5f99d17ac7bf6f5ac923e2',SOURCE_BRANCH:'dot/proof-saved-schedules-all-projects-r2-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'}
 const c={witnessBackendAcl:true,transportCanaries:2,visibleProjects:24,currentRows:1,allRows:24,exactDueOrderCountPaths:true,earliestScheduleOnly:true,distinctSameNameProjects:true,independentSharedId:true,visibleMissingDirectory:true,hiddenAliasAmbiguousCancelledInvalidUnknownOmitted:true,promptBodiesAbsent:true,allRowTextLayoutPresent:true,firstLastGlyphsVisible:true,nativeLabelTextVisible:true,lastRowReachable:true,nativeLabelAndFocus:true,escapeFromSelectKeepsModal:true,currentResetAndReopen:true,escapeRestoresTrigger:true,unexpectedRouteIpc:0,additionalBootstrapOrSessionReads:0,projectSwitches:0,settingsHistoryUnchanged:true}
 const id=identity(e),r={...id,status:'passed',cases:[c],officialCliExecuted:false,pty:false,installer:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86'},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r);for(const bad of [{...r,engine:'WebKitGTK'},{...r,raw:'synthetic'},{...r,cases:[{...c,transportCanaries:1}]},{...r,cases:[{...c,allRows:23}]},{...r,cases:[{...c,promptBodiesAbsent:false}]},{...r,cases:[{...c,firstLastGlyphsVisible:false}]},{...r,cases:[{...c,allRowTextLayoutPresent:false}]},{...r,cases:[{...c,additionalBootstrapOrSessionReads:1}]},{...r,cases:[{...c,lastRowReachable:false}]}])assert.throws(()=>admit(e,bad,steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)));assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'transport-canary'}),'transport-canary');assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'raw-private-string'}),'unknown')
 const linux={...e,RUNNER_OS:'Linux'},lr={...r,...identity(linux),engine:'WebKitGTK',engineVersion:'2.52.6-0ubuntu0.24.04.2'};assert.deepEqual(admit(linux,lr,steps).receipt,lr)
})
// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual scanner and compiled cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-saved-schedules-all-projects-r2-native');assert.equal(process.env.SOURCE_SHA,'c35edcf482fd15872e5f99d17ac7bf6f5ac923e2');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const rust=await readFile('product/src-tauri/src/sessions.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8')
 assert.ok(rust.includes('scan_sessions_with_mode(Path::new(&runtime.session_root), recover_history)?')&&rust.includes('project_key: path_key(&cwd)')&&rust.includes('cwd = value.get("cwd").and_then(Value::as_str).map(str::to_owned)')&&rust.includes('Ok(custom) if custom.kind == "scheduled_prompts"')&&rust.includes('and_then(|value| saved_schedule_summary(&value))')&&rust.includes('if hidden.contains(&key)'))
 const x=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot(')),positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(v=>x.indexOf(v))
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])));assert.ok(bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
 const parent=await realpath(process.env.RUNNER_TEMP);assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child);assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 const agent=join(root,'agent');await mkdir(agent,{mode:0o700});assert.ok(same(await realpath(agent),agent))
 for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.14'],[join(agent,'config.yml'),mark]])await writeFile(path,value,{flag:'wx'})
 const exe=await realpath(join(parent,win?'receiver.exe':'receiver'));assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
 const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
 const run=args=>{const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536});assert.ok(r.status===0&&r.stderr==='');return r.stdout}
 assert.ok(JSON.parse(run(['config','list','--json']))['input.confirmInterrupt'].value===true);assert.deepEqual(JSON.parse(run(['models','refresh','--json','--kind','all'])),{models:[]});assert.deepEqual(JSON.parse(run(['usage','--json'])),{reports:[]});assert.ok(run(['config','list']).includes('input.confirmInterrupt = true'));assert.ok(metadataAudit(await readFile(join(root,'receipt.log'),'utf8'),true))
})
