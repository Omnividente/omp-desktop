import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdir,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {seedRefresh592,raw613,observe613,names613,phase1Complete613,scheduleReload613,witness592} from './saved-restore-collision.mjs'

// Executed by the existing cheap Node test gate before native dependencies or
// builds. Check the actual imported run.mjs selector and every admission ref
// in the checked-in active workflow/Job, against the exact hosted ref.
test('one-shot branch selectors are exact before native build',async()=>{
 const expected='dot/proof-saved-restore-collision-native-r4',ref='refs/heads/'+expected
 assert.equal(witness592,expected,'scenario witness592 selector')
 assert.equal(process.env.GITHUB_REF,ref,'actual workflow ref')
 assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1','one-shot workflow attempt')
 const workflow=await readFile(new URL('../../workflows/native-saved-restore-collision-once.yml',import.meta.url),'utf8')
 const job=await readFile(new URL('./saved-restore-job.ps1',import.meta.url),'utf8')
 const run=await readFile(new URL('./run.mjs',import.meta.url),'utf8')
 const selectors=source=>source.match(/(?:refs\/heads\/)?dot\/proof-saved-restore-collision-native-r\d+\b/g)??[]
 assert.deepEqual(selectors(workflow),[expected,ref,ref],'workflow admission selectors')
 assert.ok(workflow.includes('branches: ['+expected+']')&&workflow.includes("github.ref == '"+ref+"'")&&workflow.includes("$env:GITHUB_REF -cne '"+ref+"'"),'workflow trigger/job/Windows admission checks')
 assert.deepEqual(selectors(job),[ref],'Windows Job admission selector')
 assert.ok(job.includes("$env:GITHUB_REF -ceq '"+ref+"'"),'Windows Job exact ref check')
 assert.ok(run.includes('env.GITHUB_REF === `refs/heads/${witness592}`'),'runtime uses imported scenario selector')
})

test('synthetic colliding paths remain distinct raw files, stale generation changes only one, and unavailable target stays stored',async()=>{
 const root=await mkdtemp(join(tmpdir(),'omp613-'))
 try{
  for(const n of ['workspace','sessions'])await mkdir(join(root,n))
  const f=await seedRefresh592(join(root,'workspace'),join(root,'sessions'),join(root,'settings.json'),join(root,'receiver'))
  await f.verify(false)
  const rows=JSON.parse(raw613(f.rows));assert.equal(rows.length,5)
  assert.equal(new Set(rows.map(r=>r.filePath)).size,5)
  assert.equal(rows[0].filePath.normalize('NFC').replace(/\s+/gu,' '),rows[1].filePath.normalize('NFC').replace(/\s+/gu,' '))
  assert.notEqual(rows[0].filePath,rows[1].filePath)
  assert.equal(rows[2].id,f.rows[2].id)
  assert.ok((await readFile(rows[2].filePath)).equals(f.rows[2].bytes))
  assert.equal(rows[4].cwd,join(root,'hidden'))
 }finally{await rm(root,{recursive:true,force:true})}
})
test('unarmed dangerous IPC and forced restore never leave observer',async()=>{
 const {runInNewContext}=await import('node:vm');class Storage{getItem(){return 'fixture-v2'}setItem(){}removeItem(){}clear(){}}
 for(const [cmd,args] of [['write_terminal',{terminalId:'terminal-1-1',data:'x'}],['start_terminal',{request:{cwd:'/no',forceSessionLease:true}}],['delete_session',{path:'/no'}],['capture_saved_work_tab_stamps',{requests:[{}]}],['plugin:dialog|message',{message:'unexpected'}]]){
 let sent=0;const w={fetch(){sent++;throw Error('must never be forwarded')},__TAURI_INTERNALS__:{invoke(){},convertFileSrc:s=>'ipc://localhost/'+s}}
 const c={window:w,Storage,localStorage:new Storage(),console:{warn(){}},document:{addEventListener(){}}}
 assert.ok(runInNewContext('('+observe613.toString()+')('+JSON.stringify({rows:[],windows:false,raw:'fixture-v2',phase:1})+')',c));void w.fetch('ipc://localhost/'+cmd,{method:'POST',body:JSON.stringify(args)})
 assert.equal(sent,0);assert.ok(w.__sw613.get().fault)
 }
})
test('only intended one synthetic history may spawn the inert receiver',async()=>{
 const raw=await readFile(new URL('./receiver.rs',import.meta.url),'utf8')
 for(const v of ['("workspace", "re\\u{301}sume\\u{301}  note.jsonl", "b1")','["--cwd", cwd, "--resume", file]','io::stdin().is_terminal()','std::thread::park()'])assert.ok(raw.includes(v))
 for(const v of ['a1.jsonl','stale.jsonl','hidden.jsonl','Command::new','TcpStream','stdin().lock()','io::copy('])assert.ok(!raw.includes(v))
})


test('phase1 final native canary/trace must be exact and a late observer fault prevents old-document replacement',async()=>{
 const {runInNewContext}=await import('node:vm')
 const raw='four-fixture-records',marker='00000000-0000-0000-0000-000000000001'
 const good=()=>({installed:true,fault:null,armed:null,pending:0,proofs:2,dialog:1,dialogDone:true,removed:1,started:null,attach:0,reads:0,focus:0,trace:[{action:'cancel',result:'session_lease_stale'},{action:'stale',result:'reopen_session_unavailable'}],gestures:['cancel','stale','remove'],raw})
 assert.equal(phase1Complete613(good(),raw),true)
 for(const change of [{fault:'forbidden'},{pending:1},{proofs:1},{raw:'changed'},{dialogDone:false},{removed:0},{trace:[]},{gestures:['remove']},{started:{pid:9}}])assert.equal(phase1Complete613({...good(),...change},raw),false)
 for(const late of [false,true]){
  const state=good(),win={__sw613:{get:()=>state}},timer=[];let reloads=0
  const env={window:win,document:{hasFocus:()=>true,querySelector:()=>null},localStorage:{getItem:()=>raw},location:{reload(){reloads++}},setTimeout:f=>timer.push(f)}
  assert.equal(runInNewContext('('+scheduleReload613.toString()+')('+JSON.stringify(marker)+','+JSON.stringify(raw)+',1,('+phase1Complete613.toString()+'))',env),true)
  if(late)state.fault='forbidden'
  timer.shift()()
  assert.equal(reloads,late?0:1)
  assert.equal(win.__sw613OldDocument.phase,late?'refused':'reloading')
  assert.equal(state.raw,raw)
 }
})
