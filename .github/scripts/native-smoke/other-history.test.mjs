import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,lstat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {spawnSync} from 'node:child_process'
import {clipboardOwnerValue} from './host.mjs'
import {makeFixture,mark,exactRows,observe,cleanTransport,keyProgress,metadataAudit,oldId,newId,oldText,newText,model,armOversizePaste,pasteDelivered} from './other-history.mjs'
import {identity,admit,stepsExpected,safeFailurePhase,safeCleanupFailure,applyCleanupFailure} from './other-history-receipt.mjs'
const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const tick=()=>new Promise(r=>setImmediate(r))
test('canonical physical isolated scanner fixture, long NFC/NFD paths, exact one controlled same-file replacement',async()=>{
 const parent=await realpath(tmpdir()),child=await mkdtemp(join(parent,'history-unit-')),root=await realpath(child);assert.ok(same(root,child)&&same(dirname(root),parent)&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),cfg=join(root,'agent','config.yml'),log=join(root,'receipt.log');await writeFile(settings,'{}',{flag:'wx'});await writeFile(cfg,mark,{flag:'wx'});await writeFile(log,'',{flag:'wx'})
  const f=await makeFixture(root,settings);await f.verify(false);assert.equal(f.rows.length,31);assert.equal(f.newer.length,22);assert.ok(f.target.filePath.length>200&&f.target.filePath.length<=240);assert.notEqual(f.target.filePath,f.neighbor.filePath);assert.equal(f.target.filePath.normalize('NFC'),f.neighbor.filePath.normalize('NFC'));assert.notEqual(await realpath(f.target.filePath),await realpath(f.neighbor.filePath));assert.equal(f.shared[0].id,f.shared[1].id);assert.notEqual(f.shared[0].cwd,f.shared[1].cwd)
  const old=await readFile(f.target.filePath,'utf8'),rows=old.trimEnd().split('\n').map(JSON.parse);assert.equal(rows[0].id,oldId);assert.equal(rows[1].model,model);assert.ok(old.includes(oldText));assert.ok(f.newer.every(r=>r.updatedAt>f.target.updatedAt&&r.title.includes(oldId)))
  await writeFile(log,'list\nmodel-refresh\nusage\ntext\n');await f.verify(true);await f.replace();await f.verify(true);const replacement=await readFile(f.target.filePath,'utf8');assert.equal(JSON.parse(replacement.split('\n')[0]).id,newId);assert.ok(replacement.includes(newText)&&!replacement.includes(oldText));await assert.rejects(f.replace(),/other-history-fixture/)
  await writeFile(f.neighbor.filePath,'mutated');await assert.rejects(f.verify(true),/other-history-history/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('identity result oracle binds labels, literal paths, ID and recorded model, rejects invisible layout and conflation',()=>{
 const a={title:'Repeated review',project:'Alpha',projectPath:'/project/Alpha',filePath:'/sessions/résumé.jsonl',id:oldId,model},b={...a,filePath:'/sessions/re\u0301sume\u0301.jsonl',id:'neighbor'},mk=r=>({title:r.title,projectDate:r.project+' · now',projectPath:r.projectPath,file:r.filePath,id:r.id,model:r.model,fileLabel:'History file: '+r.filePath,idLabel:'Session ID: '+r.id,modelLabel:'Saved model: '+r.model,buttonTitle:r.filePath,read:'Read',layout:true}),v={results:[mk(a),mk(b)]}
 assert.ok(exactRows(v,[a,b],true));for(const bad of [{results:[mk(b),mk(a)]},{results:[{...mk(a),id:b.id},mk(b)]},{results:[{...mk(a),layout:false},mk(b)]},{results:[{...mk(a),file:b.filePath},mk(b)]},{results:[mk(a),{...mk(b),model:null}]},{results:[mk(a)]}])assert.equal(exactRows(bad,[a,b],true),false)
 assert.ok(metadataAudit('list\nusage\nmodel-refresh\ntext\n',true));assert.ok(metadataAudit('list\nmodel-refresh\nusage\ntext\n',true));assert.equal(metadataAudit('list\nmodel-list\nusage\ntext\n',true),false)
})
test('original response body consumption and held bootstrap barrier; strict identity/route denial and canaries',async()=>{
 const prior={window:globalThis.window,document:globalThis.document},row={filePath:'/synthetic/sessions/a.jsonl',id:oldId,cwd:'/synthetic/Alpha',createdAt:'2026-12-01T00:00:00Z',model,text:oldText},replacement={...row,id:newId,createdAt:'2026-12-02T00:00:00Z',text:newText}
 const readArgs=r=>({path:r.filePath,expectedIdentity:{id:r.id,cwd:r.cwd,createdAt:r.createdAt}})
 let calls=[]
 const make=({bypass=false,badBody=false}={})=>{
  calls=[];globalThis.document={addEventListener(){}};const prefix='http://ipc.localhost/',uri=c=>prefix+encodeURIComponent(c)
  const w={console:{warn(){}},fetch:async(url,opt)=>{const cmd=decodeURIComponent(url.slice(prefix.length)),args=JSON.parse(opt.body);calls.push({cmd,args});let value
   if(cmd==='plugin:app|version')value='0.11.10';else if(cmd==='bootstrap')value={sessions:[replacement],workspaces:[{path:replacement.cwd}]};else{const r=args.expectedIdentity.id===row.id?row:replacement;value={session:badBody?{...r,id:'wrong'}:r,entries:[{category:'dialogue',role:'user',dialogueText:r.text}],truncated:false,malformedRecords:0,incompleteLastRecord:false}}
   return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})},__TAURI_INTERNALS__:{convertFileSrc:uri,async invoke(cmd,args){if(bypass)return '0.11.10';return(await w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})).json()}}};globalThis.window=w;assert.ok(observe());return {p:w.__otherProof,call:(cmd,args={})=>w.fetch(uri(cmd),{method:'POST',body:JSON.stringify(args)})}
 }
 const canary=async p=>{assert.ok(p.canary());for(let i=0;i<20&&p.read().canaryPending;i++)await tick()}
 try{
  let {p,call}=make();await canary(p);assert.ok(cleanTransport(p.read(),0,0));assert.ok(p.armRead(row));let r=await call('read_session_transcript',readArgs(row));assert.equal(p.read().done,0);assert.equal(p.read().pending,1);assert.equal((await r.json()).session.id,row.id);assert.ok(cleanTransport(p.read(),1,0));assert.ok(p.armRefresh(replacement));r=await call('bootstrap');const delayed=r.json();for(let i=0;i<20&&!p.read().holding;i++)await tick();assert.ok(p.read().holding);assert.equal(p.read().refreshDone,0);assert.equal(p.read().pending,1);assert.equal(cleanTransport(p.read(),1,1),false);assert.ok(p.release());const real=await delayed;assert.deepEqual(real.sessions,[replacement]);assert.ok(cleanTransport(p.read(),1,1));assert.ok(p.armRead(replacement));assert.equal((await(await call('read_session_transcript',readArgs(replacement))).json()).session.id,newId);await canary(p);assert.ok(cleanTransport(p.read(),2,1,2));assert.deepEqual(calls.map(x=>x.cmd),['plugin:app|version','read_session_transcript','bootstrap','read_session_transcript','plugin:app|version'])
  ;({p,call}=make());await canary(p);assert.ok(p.armRead(row));assert.equal((await call('read_session_transcript',{...readArgs(row),expectedIdentity:{...readArgs(row).expectedIdentity,id:'wrong'}})).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,1)
  ;({p,call}=make({badBody:true}));await canary(p);assert.ok(p.armRead(row));await(await call('read_session_transcript',readArgs(row))).json();assert.equal(cleanTransport(p.read(),1,0),false)
  ;({p,call}=make({bypass:true}));await canary(p);assert.equal(cleanTransport(p.read(),0,0),false);assert.equal(p.read().canaryCalls,0)
  ;({p,call}=make());await canary(p);window.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead');assert.equal(cleanTransport(p.read(),0,0),false)
  ;({p,call}=make());await canary(p);for(const c of ['bootstrap','read_session_transcript','save_workspace_selection','read_scoped_session_transcript','start_terminal','write_terminal','plugin:opener|open_path'])assert.equal((await call(c)).headers.get('Tauri-Response'),'error');assert.equal(calls.length,1);assert.equal(p.read().bad,7)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('trusted held Enter and stale Space require actual repeat, held refresh commit, removed old node and delivered release; extra read rejected',()=>{
 const down={kind:'down',targetOld:true,oldConnected:true,oldFocused:true,reads:0,done:0,refreshDone:0,holding:false,panel:false},repeat={...down,kind:'repeat',targetOld:false,oldFocused:false,reads:1,done:1,panel:true},up={...repeat,kind:'up'},trace={installed:true,bad:0,keyMode:'enter',keyFault:null,keys:[down,repeat]}
 assert.ok(keyProgress(trace,'enter'));assert.equal(keyProgress(trace,'enter',true),false);assert.ok(keyProgress({...trace,keys:[down,repeat,up]},'enter',true));assert.throws(()=>keyProgress({...trace,keys:[down,{...repeat,reads:2},up]},'enter',true),/key-read/)
 const s={...down,reads:1,done:1,holding:true},a={...s,kind:'repeat'},b={...a,holding:false,oldConnected:false,oldFocused:false,targetOld:false,refreshDone:1},u={...b,kind:'up'},t={...trace,keyMode:'space',keys:[s,a,b]}
 assert.ok(keyProgress(t,'space'));assert.equal(keyProgress(t,'space',true),false);assert.ok(keyProgress({...t,keys:[s,a,b,u]},'space',true));assert.throws(()=>keyProgress({...t,keys:[s,a,{...b,oldConnected:true},u]},'space',true),/key-repeat/);assert.throws(()=>keyProgress({...t,keys:[s,a,{...b,reads:2},u]},'space',true),/key-read/);assert.throws(()=>keyProgress({...t,keys:[s,b,u]},'space',true),/key-repeat/)
})
const expectedCase={witnessBackendAcl:true,transportCanaries:2,defaultBoundedEight:true,olderExactFilePath:true,unicodeDistinct:true,folderExact:true,recordedModelMatches:true,exactIdRanked:true,ambiguousIdsExplicitOnly:true,oversize4097Rejected:true,trustedNativePaste:true,allResultTextLayoutPresent:true,selectedResultGlyphsVisible:true,keyboardFocusVisible:true,heldEnterReads:1,explicitRefreshes:1,staleHeldSpaceReads:0,replacementExactFreshReads:1,oldNodeDisconnected:true,visibleOriginalAndReplacementTranscript:true,escapeRestoresFocus:true,unexpectedRouteIpc:0,projectSwitches:0,fixtureMutationOnly:true,settingsOtherHistoryUnchanged:true}
test('bounded receipt cannot pass incomplete or false identity/held/visible read evidence',()=>{
 const e={SOURCE_SHA:'c37f9d0052e9c7476e7d2a535a73c478214e0fb7',SOURCE_BRANCH:'dot/proof-other-project-identity-search-r3-linux-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux'},id=identity(e),r={...id,status:'passed',cases:[expectedCase],officialCliExecuted:false,pty:false,installer:false,cleanupFailed:false,binarySha256:'b'.repeat(64),engine:'WebKitGTK',engineVersion:'2.52.6-0ubuntu0.24.04.2'},steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r);for(const delta of [{transportCanaries:1},{staleHeldSpaceReads:1},{heldEnterReads:2},{oldNodeDisconnected:false},{visibleOriginalAndReplacementTranscript:false},{selectedResultGlyphsVisible:false}])assert.throws(()=>admit(e,{...r,cases:[{...expectedCase,...delta}]},steps));assert.throws(()=>admit(e,r,steps.slice(0,-1)));assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'held-key-read'}),'held-key-read');assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'raw-private-string'}),'unknown')
 assert.throws(()=>admit(e,{...r,cleanupFailed:true},steps));assert.throws(()=>admit(e,{...r,cases:[{...expectedCase,trustedNativePaste:false}]},steps))
 const failed={...id,status:'failed',failurePhase:'paste-delivery',cleanupFailed:false};applyCleanupFailure(failed);assert.equal(safeFailurePhase(id,failed),'paste-delivery');assert.equal(safeCleanupFailure(id,failed),true);assert.equal(safeCleanupFailure(id,{...failed,cleanupFailed:'raw'}),null);assert.equal(safeCleanupFailure(id,{...failed,source:'wrong'}),null);assert.throws(()=>admit(e,failed,steps))
 const cleanFailure={...id,status:'running',cleanupFailed:false};applyCleanupFailure(cleanFailure);assert.equal(cleanFailure.failurePhase,'cleanup');assert.equal(cleanFailure.status,'failed');assert.equal(cleanFailure.cleanupFailed,true)
})
test('oversize native paste observer rejects wrong focus, no paste, truncation, duplicate and stale target',()=>{
 const prior={window:globalThis.window,document:globalThis.document},expected='x'.repeat(4096)+'!',handlers=new Map()
 const q={isConnected:true,readOnly:false,disabled:false,value:''},other={}
 const setup=(focused=true)=>{q.value='';q.isConnected=true;handlers.clear();globalThis.window={};globalThis.document={querySelector:()=>q,activeElement:focused?q:other,hasFocus:()=>true,addEventListener:(k,fn)=>handlers.set(k,fn),removeEventListener:(k,fn)=>{if(handlers.get(k)===fn)handlers.delete(k)}}}
 const arm=()=>assert.ok(armOversizePaste(expected)),run=(key,patch={})=>handlers.get(key)({target:q,isTrusted:true,clipboardData:{getData:()=>expected},inputType:'insertFromPaste',...patch}),verdict=()=>pasteDelivered(window.__otherPaste.read())
 try{
  setup(false);assert.equal(armOversizePaste(expected),false)
  setup();arm();run('paste');q.value=expected;run('input');assert.ok(verdict());assert.ok(pasteDelivered(window.__otherPaste.finish()));assert.equal(handlers.size,0)
  setup();arm();q.value=expected;run('input');assert.equal(verdict(),false)
  setup();arm();run('paste');q.value=expected.slice(0,-1);run('input');assert.equal(verdict(),false)
  setup();arm();run('paste');run('paste');q.value=expected;run('input');assert.equal(verdict(),false)
  setup();arm();run('paste');q.value=expected;run('input');run('input');assert.equal(verdict(),false)
  setup();arm();run('paste',{isTrusted:false});q.value=expected;run('input');assert.equal(verdict(),false)
  setup();arm();run('paste');q.isConnected=false;q.value=expected;run('input');assert.equal(verdict(),false)
  setup();arm();run('paste',{target:other});q.value=expected;run('input');assert.equal(verdict(),false)
  setup();arm();run('paste');q.value=expected;run('input',{inputType:'insertText'});assert.equal(verdict(),false)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('X11 selection-owner reply is strict bounded uint32, error cannot mean empty',()=>{
 const reply=stdout=>({status:0,stdout})
 assert.equal(clipboardOwnerValue(reply('0\n')),0);assert.equal(clipboardOwnerValue(reply('12345678\n')),12345678)
 for(const bad of [{status:1,stdout:'0\n'},{...reply('0\n'),error:Error('timeout')},reply('0'),reply('00\n'),reply('4294967296\n'),reply('0\n123\n'),reply('unknown\n'),reply('-1\n')])assert.throws(()=>clipboardOwnerValue(bad),/clipboard-owner-query/)
})
// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual scanner, strict read and compiled cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-other-project-identity-search-r3-linux-native');assert.equal(process.env.SOURCE_SHA,'c37f9d0052e9c7476e7d2a535a73c478214e0fb7');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const rust=await readFile('product/src-tauri/src/sessions.rs','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8'),lib=await readFile('product/src-tauri/src/lib.rs','utf8'),view=await readFile('product/src/OtherProjectHistory.tsx','utf8')
 assert.ok(rust.includes('scan_sessions_with_mode(Path::new(&runtime.session_root), recover_history)?')&&rust.includes('project_key: path_key(&cwd)')&&rust.includes('read_verified_session_transcript(')&&rust.includes('transcript_header_matches(&regions.prefix, expected)')&&rust.includes('session.created_at == expected.created_at')&&lib.includes('sessions::read_verified_session_transcript(&path, &root, expected)?')&&view.includes('key={JSON.stringify([')&&view.includes('session.createdAt,'))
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
