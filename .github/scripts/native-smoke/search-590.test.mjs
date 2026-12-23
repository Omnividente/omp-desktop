import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createContext, runInContext } from 'node:vm'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { seedSessions590, seedBaseline590, baselineUnchanged590, validateTrace590, observe590, visibleText590 } from './search-590.mjs'

const q='batchneedle'
async function make(t){
  const root=await mkdtemp(join(tmpdir(),'batch-590-')); t.after(()=>rm(root,{recursive:true,force:true}))
  const settings=join(root,'settings.json'),dir=join(root,'sessions'),workspace=join(root,'workspace')
  await mkdir(dir); await mkdir(workspace); await writeFile(settings,'{"language":"en"}')
  const fixture=await seedSessions590(workspace,dir)
  return {settings,dir,fixture}
}

test('45 ordered, one same-day cohort, a unique real target and independently derived byte anchor', async t=>{
  const {fixture:f,dir}=await make(t)
  assert.equal((await readdir(dir)).length,45)
  assert.equal(new Set(f.rows.map(r=>r.id)).size,45)
  let prev=Infinity, matches=0; const dates=new Set()
  for (const r of f.rows){
    const data=await readFile(r.path), meta=await stat(r.path,{bigint:true})
    const t=Number(meta.mtimeNs/1000000n); assert.ok(t<prev); prev=t; dates.add(new Date(t).toDateString())
    const [header,...lines]=data.toString('utf8').trimEnd().split('\n')
    assert.equal(JSON.parse(header).id,r.id)
    if(data.includes(q)){
      matches++;assert.equal(r,f.target)
      const row=lines.find(l=>l.includes(q)),bytes=Buffer.from(row)
      assert.equal(r.anchor.byteOffset,String(data.indexOf(bytes)))
      assert.equal(r.anchor.rowSha256,createHash('sha256').update(bytes).digest('hex'))
    }
  }
  assert.equal(dates.size,1);assert.equal(matches,1)
  await assert.rejects(seedSessions590(f.workspace,dir),{code:'EEXIST'})
})

function good(f) {
 const result={installed:true,bad:0,fulfilled:4,rejected:0,fallback:0,events:[{kind:'open'}]}
 for(const [kind,start,n] of [['first',0,20],['more',20,20],['more',40,5]]) result.events.push({kind},
   {kind:'search',args:{workspacePath:f.workspace,query:f.query,candidates:f.rows.slice(start,start+n).map(r=>({path:r.path,sessionId:r.id}))}})
 const t=f.target
 result.events.push({kind:'hit'},{kind:'read',args:{path:t.path,projectDialogueScope:{sessionId:t.id,createdAt:t.timestamp,
   cwd:f.workspace,workspacePath:f.workspace},dialogueAnchor:{...t.anchor}}})
 return result
}
test('exact traces refuse background, repeated or implicit batches and mismatched archive anchors',async t=>{
  const {fixture:f}=await make(t), original=good(f)
  for(const n of [1,3,5,7,9]) validateTrace590({...original,fulfilled:[1,3,5,7,9].indexOf(n),events:original.events.slice(0,n)},f,n,false)
  for(const mutate of [
    t=>t.bad++, t=>t.installed=false, t=>t.fallback++, t=>t.rejected++, t=>t.fulfilled--, t=>t.events.splice(1,0,t.events[2]), t=>t.events[3].kind='search',
    t=>t.events[4].args.candidates=t.events[2].args.candidates, t=>t.events[2].args.candidates.pop(),
    t=>t.events[6].args.candidates[4].path+='x', t=>t.events[2].args.candidates[3].sessionId+='x',
    t=>t.events[2].args.query+='x',t=>t.events[8].args.projectDialogueScope.createdAt+='x',
    t=>t.events[8].args.projectDialogueScope.sessionId+='x', t=>t.events[8].args.path+='x',
    t=>t.events[8].args.dialogueAnchor.rowSha256='0'.repeat(64), t=>t.events[8].args.dialogueAnchor.byteOffset='0',
    t=>t.events.push(t.events[8]),
  ]) {const s=structuredClone(original); mutate(s);assert.throws(()=>validateTrace590(s,f,9,false),/search-590-/)}
})

test('observer forwards native calls unchanged, rejects untrusted events, malformed payloads, terminal/write and unrecognized IPC',async()=>{
  let hook;const expectedReturn=Promise.resolve({returned:true}),calls=[]
  const window={console:{warn(){}},__TAURI_INTERNALS__:{convertFileSrc:(s)=>'ipc://localhost/'+s},fetch(...args){calls.push([this,args]);return expectedReturn}}
  const document={addEventListener:(name,fn)=>{assert.equal(name,'click');hook=fn}}
  const init=Function('window','document','return ('+observe590+')()')
  assert.equal(init(window,document),true)
  hook({isTrusted:true,target:{closest:()=>({matches:s=>s==='.project-dialogue-trigger'})}})
  const args=['ipc://localhost/search_project_dialogue',{method:'POST',body:'{"query":"batchneedle"}'}]
  assert.equal(window.fetch(...args),expectedReturn);assert.equal(calls[0][0],window);assert.deepEqual(calls[0][1],args)
  assert.deepEqual(window.__proof590Read().events,[{kind:'open'},{kind:'search',args:{query:q}}])
  for(const [cmd,b] of [['read_session_transcript','{}'],['read_session_transcript','!'],['start_terminal','{}'],
    ['save_settings_bundle','{}'],['mystery','{}']])window.fetch('ipc://localhost/'+cmd,{method:'POST',body:b})
  hook({isTrusted:false,target:{closest:()=>({matches:s=>s==='.project-dialogue-trigger'})}})
  assert.equal(window.__proof590Read().bad,5)
  assert.equal(init(window,document),false)
})
test('real fixture baseline rejects pre-open history/settings modification, rename, addition and same-byte rewrite',async t=>{
 const {fixture:f,settings,dir}=await make(t),base=await seedBaseline590(settings,dir)
 const check=()=>baselineUnchanged590(settings,dir,base)
 await chmod(settings,0o600);await check()
 const a=f.rows[0].path,b=join(dir,'other.jsonl')
 await rename(a,b);await assert.rejects(check(),/history-entries/);await rename(b,a)
 await writeFile(a,'lost');await assert.rejects(check(),/history-changed/)
 await writeFile(a,base.history.get('batch-01.jsonl').bytes);await utimes(a,1,1);await assert.rejects(check(),/history-changed/)
 const fresh=await seedBaseline590(settings,dir);await mkdir(join(dir,'unexpected'))
 await assert.rejects(baselineUnchanged590(settings,dir,fresh),/history-entries/)
 await writeFile(settings,'changed');await assert.rejects(check(),/settings-changed/)
})
test('non-hosted entry refuses before reading profile or starting any executable',()=>{
 const r=spawnSync(process.execPath,['.github/scripts/native-smoke/run.mjs','--search-590'],
  {env:{...process.env,GITHUB_ACTIONS:'false'},encoding:'utf8'})
 assert.equal(r.status,1);assert.match(r.stderr,/Error: search-590-admission/)
})

test('ink oracle fails closed for hidden, occluded or offscreen mark/status/button and lost highlight',()=>{
  function visible(change,mark){
    const text='Batch evidence', style={color:'rgb(12, 21, 13)',backgroundColor:'rgb(173, 246, 122)',
      filter:'none',opacity:'1',display:'inline',visibility:'visible',getPropertyValue:()=>''}
    const el={innerText:text,matches:()=>true,parentElement:null}
    const child={parentElement:el,contains:x=>x===child}
    const rc={left:10,top:10,right:100,bottom:25,width:90,height:15}
    const doc={hasFocus:()=>true,fonts:{status:'loaded'},querySelectorAll:()=>[el],
      createTreeWalker:()=>{let used=false;return {nextNode(){if(used)return null;used=true;return {parentElement:child,textContent:text}}}},
      createRange:()=>({setStart(){},setEnd(){},getClientRects:()=>[change==='viewport'?{...rc,top:-900,bottom:-885}:rc]}),
      elementFromPoint:()=>change==='covered'?{}:child}
    const css=n=>({...style,...(change==='opacity'&&n===el?{opacity:'0'}:{}),
      ...(change==='ink'&&n===child?{color:'rgba(0, 0, 0, 0)'}:{}),
      ...(change==='fill'&&n===child?{getPropertyValue:()=> 'rgba(0, 0, 0, 0)'}:{}),
      ...(change==='mark-wash'&&n===el?{backgroundColor:'rgba(0, 0, 0, 0)'}:{})})
    return Function('document','NodeFilter','getComputedStyle','innerWidth','innerHeight','isMark',
      'return ('+visibleText590+')(".e","Batch evidence",isMark)')(doc,{SHOW_TEXT:4},css,1040,710,mark)
  }
  for(const mark of [true,false]){
    assert.equal(visible('',mark),true)
    for(const c of ['viewport','covered','opacity','ink','fill']) assert.equal(visible(c,mark),false,c)
  }
  assert.equal(visible('mark-wash',true),false)
})

// The native job runs this after Cargo has fetched the locked crate. Test the
// actual runtime's JS fallback branch, not a reconstruction of its warning.
if (process.env.BATCH590_TAURI_SOURCE) test('pinned real Tauri IPC protocol detects rejected fetch and post-fulfillment JSON fallback',async()=>{
  let source
  if(process.env.BATCH590_TAURI_SOURCE==='registry'){
    const dir=join(process.env.CARGO_HOME || join(homedir(),'.cargo'),'registry','src')
    for(const sub of await readdir(dir,{withFileTypes:true})){
      if(!sub.isDirectory())continue
      const path=join(dir,sub.name,'tauri-2.13.1','scripts','ipc-protocol.js')
      try{source=await readFile(path);break}catch(e){if(e.code!=='ENOENT')throw e}
    }
  }else source=await readFile(process.env.BATCH590_TAURI_SOURCE)
  assert.ok(source)
  assert.equal(createHash('sha256').update(source).digest('hex'),'68ae690606006f733bde75dd8bb6748464954a22c7e83914a93b1abc221d7072')
  const template=source.toString().replace('__TEMPLATE_invoke_key__','"synthetic-local-test"')
    .replace('__TEMPLATE_os_name__','"linux"').replace('__TEMPLATE_fetch_channel_data_command__','"fetch_test_channel"')
    .replace('__RAW_process_ipc_message_fn__','(p)=>({contentType:"application/json", data:JSON.stringify(p)})')
  for(const mode of ['ok','network-error','parse-error']){
    let calls=0,fallbacks=0,nativeCallback=0,warnings=0
    const host={Headers,console:{warn(){warnings++}},document:{addEventListener(){}},
      fetch:async()=>{calls++;if(mode==='network-error')throw Error('network');
        return new Response(mode==='parse-error'?'bad':'{}',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})},
      ipc:{postMessage(){fallbacks++}},__TAURI_INTERNALS__:{convertFileSrc:s=>'ipc://localhost/'+s,runCallback(){nativeCallback++}}}
    host.window=host
    const ctx=createContext(host)
    runInContext(template,ctx)
    assert.equal(runInContext('('+observe590+')()',ctx),true)
    const send=()=>runInContext('__TAURI_INTERNALS__.postMessage({cmd:"read_session_transcript",callback:1,error:2,payload:{}})',ctx)
    send();await new Promise(r=>setImmediate(r))
    const result=host.__proof590Read()
    assert.equal(calls,1);assert.equal(result.events.length,1)
    if(mode==='ok'){
      assert.equal(nativeCallback,1);assert.equal(result.fulfilled,1);assert.equal(result.rejected,0)
      assert.equal(result.fallback,0);assert.equal(warnings,0);assert.equal(fallbacks,0)
    }else{
      // Even if the old transport successfully delivers this and later opens, the lane is inadmissible.
      send();await new Promise(r=>setImmediate(r))
      assert.equal(calls,1);assert.equal(fallbacks,2);assert.equal(warnings,1);assert.equal(nativeCallback,0)
      assert.equal(result.fallback,1);assert.equal(result.fulfilled,mode==='parse-error'?1:0)
      assert.equal(result.rejected,mode==='network-error'?1:0)
      assert.throws(()=>validateTrace590(result,{},9,false),/search-590-transport/)
    }
    host.console.warn=()=>{};assert.equal(host.__proof590Read().installed,false)
  }
})
