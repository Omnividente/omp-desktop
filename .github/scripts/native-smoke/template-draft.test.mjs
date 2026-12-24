import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {makeFixture,mark,templates,sourceFile,rawSource,otherSource,oldA,oldB,seedDrafts,observeStorage,cleanStorage,observe,cleanTransport,deferredKey,mixedProgress,staleKey,metadataAudit} from './template-draft.mjs'
import {identity,admit,stepsExpected,safeFailurePhase,safeCleanupFailure,applyCleanupFailure} from './template-draft-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
test('canonical physical isolated scanner fixture two same-basename projects and exact literal UTF16 boundary',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'template-unit-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log');await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings),[a,b]=f.projects
  assert.notEqual(a.path,b.path);assert.equal(basename(a.path),basename(b.path));assert.equal(templates['boundary.md'].length,16384);assert.equal(templates['large.md'].length,16385);assert.equal(templates['blank.md'].trim(),'')
  const template=p=>join(p.path,'.omp','prompts',...sourceFile.split('/'));assert.equal(await readFile(template(a),'utf8'),rawSource);assert.equal(await readFile(template(b),'utf8'),otherSource)
  await f.verify(false);await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify(true)
  await writeFile(template(b),'changed');await assert.rejects(f.verify(true),/template-draft-files/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('real Storage methods guard only one exact armed A save, same B and all keys, one exact absent reminder no-op',()=>{
 const prior=globalThis.window,paths=['/synthetic/Alpha/Project','/synthetic/Bravo/Project'],keys=paths.map(p=>'omp-desktop.project-prompt-draft.v1:'+JSON.stringify(p)),reminder='omp-desktop:omp-update-snoozed-until'
 const setup=(existing=false)=>{
  class Store{constructor(){this.map=new Map()} get length(){return this.map.size} key(i){return [...this.map.keys()][i]??null} getItem(k){return this.map.get(k)??null} setItem(k,v){this.map.set(k,v)} removeItem(k){this.map.delete(k)} clear(){this.map.clear()}}
  const ls=new Store;globalThis.window={localStorage:ls};ls.setItem('synthetic-other','unchanged');if(existing)ls.setItem(reminder,'12345')
  assert.ok(seedDrafts(paths,oldA,oldB));assert.equal(seedDrafts(paths,oldA,oldB),false);assert.ok(observeStorage(paths,oldA,oldB,rawSource));return {ls,g:window.__draftStorage}
 }
 try{
  let {ls,g}=setup();assert.ok(cleanStorage(g.read()));ls.removeItem(reminder);assert.equal(g.read().reminderNoops,1);assert.ok(cleanStorage(g.read()));assert.ok(g.arm());ls.setItem(keys[0],JSON.stringify(rawSource));assert.ok(cleanStorage(g.read(),true));assert.equal(ls.getItem(keys[1]),JSON.stringify(oldB));assert.equal(ls.getItem('synthetic-other'),'unchanged');ls.removeItem(reminder);assert.ok(cleanStorage(g.read(),true))
  assert.throws(()=>ls.setItem(keys[0],JSON.stringify(rawSource)),/witness refused/);assert.equal(cleanStorage(g.read(),true),false)
  for(const action of [x=>x.setItem(keys[0],JSON.stringify(rawSource)),x=>x.removeItem(keys[0]),x=>x.clear(),x=>x.setItem('synthetic-other','different'),x=>x.removeItem('omp-desktop:client-update-snoozed-until')]){({ls,g}=setup());assert.throws(()=>action(ls),/witness refused/);assert.equal(cleanStorage(g.read()),false)}
  ;({ls,g}=setup());assert.ok(g.arm());assert.throws(()=>ls.setItem(keys[1],JSON.stringify(rawSource)),/witness refused/);assert.equal(ls.getItem(keys[1]),JSON.stringify(oldB))
  ;({ls,g}=setup(true));assert.throws(()=>ls.removeItem(reminder),/witness refused/);assert.equal(ls.getItem(reminder),'12345')
  ;({ls,g}=setup());ls.map.set('synthetic-other','bypass');assert.equal(cleanStorage(g.read()),false);assert.equal(g.arm(),false)
 }finally{globalThis.window=prior}
})
test('strict consumed actual catalog/source response, before-after canaries, no accidental read, clipboard or fallback',async()=>{
 const prior={window:globalThis.window,document:globalThis.document},prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c),path='/synthetic/Alpha/Project'
 const args={workspacePath:path,relativePath:sourceFile},list={workspacePath:path},catalog={paths:Object.keys(templates).sort(),partial:false};let calls=[]
 const setup=({bypass=false,badBody=false}={})=>{
  calls=[];globalThis.document={addEventListener(){}};let w
  w={console:{warn(){}},fetch:async(url,opt)=>{const cmd=decodeURIComponent(url.slice(prefix.length)),args=JSON.parse(opt.body);calls.push({cmd,args});const value=cmd==='plugin:app|version'?'0.11.10':cmd==='list_project_prompts'?catalog:badBody?rawSource+'\n':rawSource;return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})},__TAURI_INTERNALS__:{convertFileSrc:uri,async invoke(cmd,a){if(bypass)return '0.11.10';return(await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(a)})).json()}}};globalThis.window=w;assert.ok(observe());return {p:w.__draftProof,call:(cmd,args={})=>w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})}
 }
 const canary=async p=>{assert.ok(p.canary());for(let i=0;i<20&&p.read().canaryPending;i++)await tick()}
 try{
  let {p,call}=setup();await canary(p);assert.ok(cleanTransport(p.read(),0));assert.ok(p.arm({cmd:'list_project_prompts',args:list,body:catalog}));let r=await call('list_project_prompts',list);assert.equal(p.read().done,0);assert.equal(cleanTransport(p.read(),1),false);assert.deepEqual(await r.json(),catalog);assert.ok(cleanTransport(p.read(),1))
  assert.ok(p.arm({cmd:'read_project_prompt',args,body:rawSource}));r=await call('read_project_prompt',args);assert.equal(await r.json(),rawSource);await canary(p);assert.ok(cleanTransport(p.read(),2,2))
  ;({p,call}=setup());await canary(p);assert.ok(p.arm({cmd:'read_project_prompt',args,body:rawSource}));assert.equal((await call('read_project_prompt',{...args,relativePath:'wrong.md'})).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,1)
  ;({p,call}=setup({badBody:true}));await canary(p);assert.ok(p.arm({cmd:'read_project_prompt',args,body:rawSource}));await(await call('read_project_prompt',args)).json();assert.equal(cleanTransport(p.read(),1),false)
  ;({p,call}=setup({bypass:true}));await canary(p);assert.equal(cleanTransport(p.read(),0),false)
  ;({p,call}=setup());await canary(p);window.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead');assert.equal(cleanTransport(p.read(),0),false)
  ;({p,call}=setup());await canary(p);for(const cmd of ['read_project_prompt','list_project_prompts','plugin:clipboard-manager|write_text','save_workspace_selection','start_terminal','write_terminal','plugin:opener|open_path'])assert.equal((await call(cmd)).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,7)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('held Enter requires original control through trusted repeat and release; mixed clicks and stale Space generation exact',()=>{
 const down={kind:'down',oldTarget:true,oldFocused:true,oldConnected:true,panel:true,editorExact:true,done:2},repeat={...down,kind:'repeat'},up={...repeat,kind:'up'},trace={installed:true,bad:0,events:[down,repeat],clicks:[]}
 assert.ok(deferredKey(trace));assert.equal(deferredKey(trace,true),false);assert.ok(deferredKey({...trace,events:[down,repeat,up]},true))
 assert.throws(()=>deferredKey({...trace,events:[down,{...repeat,oldFocused:false,editorExact:false},up]},true),/key-order/)
 assert.equal(mixedProgress(trace),false);const click={position:2,target:true,focused:true,connected:true,editorExact:true}
 assert.equal(mixedProgress({...trace,clicks:[click]}),false);assert.ok(mixedProgress({...trace,clicks:[click],events:[down,repeat,repeat,up]},true))
 assert.throws(()=>mixedProgress({...trace,clicks:[click,click],events:[down,repeat,repeat,up]},true),/mixed-key/)
 assert.throws(()=>mixedProgress({...trace,clicks:[{...click,target:false}],events:[down,repeat,repeat,up]},true),/mixed-key/)
 const s={...down,panel:false,editorExact:false},a={...s,kind:'repeat'},b={...a,oldConnected:false,oldFocused:false,oldTarget:false,done:3},u={...b,kind:'up'},v={...trace,targetConnected:false,targetFocused:false,events:[s,a,b]}
 assert.ok(staleKey(v,2,3));assert.equal(staleKey(v,2,3,true),false);assert.ok(staleKey({...v,events:[s,a,b,u]},2,3,true));assert.equal(staleKey({...v,events:[s,a,{...b,oldConnected:true},u]},2,3,true),false);assert.throws(()=>staleKey({...v,events:[s,a,{...b,panel:true},u]},2,3,true),/key-order/)
})
const expectedCase={witnessBackendAcl:true,transportCanaries:2,actualTemplateCatalog:true,actualTemplateReads:6,rawLiteralSource:true,explicitDraftStage:true,heldReplacementEnterRelease:true,freshEditorEnterOnce:true,heldKeepEditingRelease:true,discardPreserved:true,explicitSaveOnly:1,exactProjectDraftStorage:true,otherProjectUnchanged:true,blankDisabled:true,overlimitDisabled:true,boundary16384HeldRelease:true,mixedPointerEnterDeferred:true,staleHeldSpaceNoOpen:true,visibleLabelsAndTextarea:true,visibleCopyAndAssociatedEditorLabel:true,visibleCloseConfirmation:true,keyboardFocusVisible:true,noClipboard:true,noUnexpectedIpc:true,settingsTemplatesUnchanged:true,reminderNoops:15}
test('bounded receipt cannot pass incomplete route, hidden text, wrong storage, bad no-op count or failed cleanup',()=>{
 const e={SOURCE_SHA:'555eff26350317456e315a103c3b1cbd01b90afa',SOURCE_BRANCH:'dot/proof-project-template-draft-r3-witness-r4-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'},id=identity(e),r={...id,status:'passed',cases:[expectedCase],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:'b'.repeat(64),engine:'WebView2',engineVersion:'131.0.2903.86'},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const delta of [{actualTemplateReads:7},{explicitSaveOnly:2},{mixedPointerEnterDeferred:false},{noClipboard:false},{reminderNoops:513},{reminderNoops:'15'},{visibleLabelsAndTextarea:false},{visibleCopyAndAssociatedEditorLabel:false},{visibleCloseConfirmation:false}])assert.throws(()=>admit(e,{...r,cases:[{...expectedCase,...delta}]},steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)));assert.throws(()=>admit(e,{...r,cleanupFailed:true},steps))
 const f={...id,status:'failed',failurePhase:'held-key-order',cleanupFailed:false};applyCleanupFailure(f);assert.equal(safeFailurePhase(id,f),'held-key-order');assert.equal(safeCleanupFailure(id,f),true);assert.equal(safeCleanupFailure(id,{...f,cleanupFailed:'raw'}),null);assert.throws(()=>admit(e,f,steps))
})
// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual scanner, strict read and compiled cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-project-template-draft-r3-witness-r4-native');assert.equal(process.env.SOURCE_SHA,'555eff26350317456e315a103c3b1cbd01b90afa');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const rust=await readFile('product/src-tauri/src/project_prompts.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),view=await readFile('product/src/ProjectPromptTemplates.tsx','utf8'),draft=await readFile('product/src/projectPromptDraft.ts','utf8')
 assert.ok(rust.includes('recent_workspaces')&&rust.includes('prompts_root(path)')&&rust.includes('result.paths.sort_unstable()')&&rust.includes('String::from_utf8(data)')&&rust.includes('MAX_FILE_BYTES: u64 = 128 * 1024')&&lib.includes('project_prompts::list_project_prompts')&&lib.includes('project_prompts::read_project_prompt')&&view.includes('key={preview.requestId}')&&draft.includes('omp-desktop.project-prompt-draft.v1:')&&draft.includes('previous !== expectedText')&&draft.includes('profile.setItem(key, JSON.stringify(nextText))'))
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
