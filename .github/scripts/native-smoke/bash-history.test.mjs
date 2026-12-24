import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdir,mkdtemp,writeFile,rm,realpath,symlink,link,chmod} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {runInNewContext} from 'node:vm'
import {setTimeout as delay} from 'node:timers/promises'
import {product615,tree615,witness615,lineAuxiliary615,expected615,private615,created615,timestamp615,mtime615,fixtureTitle615,copy615,query615,journal615,transcriptBody615,seed615,audit615,observe615} from './bash-history.mjs'
import {bashAxSelector615} from './host.mjs'
import {clipboardMatches615,ownedClipboard615,sentinel615} from './bash-clipboard.mjs'
const row={id:'bash-history-615',title:fixtureTitle615,cwd:'/fixture/workspace/Bash',projectKey:'/fixture/workspace/Bash',filePath:'/fixture/sessions/bash.jsonl',createdAt:created615,updatedAt:mtime615}
const copySelector='.transcript-panel article[data-virtual-index="1"][data-role="bashExecution"] .markdown-copy-button[aria-label="Copy output"]'
const f={windows:false,row,expected:expected615,private:private615,timestamp:timestamp615,copy:copy615,copySelector}
const projected=()=>({session:{...row,hasMessages:true},entries:expected615.map(e=>({...e,timestamp:timestamp615,model:null,dialogueText:e.role==='user'?e.text:null,...(e.role==='user'&&{bookmarkable:true})})),updatedAt:mtime615,sourceIdentityVerified:true,truncated:false,malformedRecords:0,incompleteLastRecord:false})
const log='version\npath\nconfig-json\nmodels-refresh\nusage\nconfig-text\nagents-empty\n'
test('exact Linux-only branch source workflow and prior proof selectors before dependency build',async()=>{
 const expected='dot/proof-bash-history-native-linux-r4',ref='refs/heads/'+expected
 assert.equal(witness615,expected,'scenario branch selector');assert.equal(process.env.GITHUB_REF,ref,'actual workflow ref');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1','one-shot attempt')
 assert.equal(process.env.RUNNER_OS,'Linux','Linux-only job')
 const workflow=await readFile(new URL('../../workflows/native-bash-history-once.yml',import.meta.url),'utf8'),job=await readFile(new URL('./bash-job.ps1',import.meta.url),'utf8'),run=await readFile(new URL('./run.mjs',import.meta.url),'utf8'),cap=await readFile(new URL('./bash-cap.mjs',import.meta.url),'utf8')
 const refs=s=>s.match(/(?:refs\/heads\/)?dot\/proof-bash-history-native-[a-z0-9-]+/g)??[]
 assert.deepEqual(refs(workflow),[expected,ref],'workflow admission selectors');assert.deepEqual(refs(job),['refs/heads/dot/proof-bash-history-native-once'],'unchanged prior Job selector')
 assert.ok(workflow.includes('branches: ['+expected+']')&&workflow.includes("github.ref == '"+ref+"'")&&workflow.includes('runs-on: ubuntu-24.04')&&!workflow.includes('windows-2022')&&!workflow.includes('matrix:')&&!workflow.includes('Native Windows witness')&&!workflow.includes('bash-job.ps1 -Mode'))
 assert.ok(workflow.includes('SOURCE_SHA: '+product615)&&workflow.includes(tree615)&&workflow.includes('SOURCE_BRANCH: refs/pull/615/head'))
 assert.ok(workflow.includes('prior=e7dc6c721d4deba628915eac779ebfd0a037762c')&&workflow.includes('diag=7bb400f1cb633d35bce07dfbcfb3958d7ac74852')&&workflow.includes('abd15cb75e1bc595028c2d68d632c83741a35ded')&&workflow.includes('1f32cbfebe98f02218ec2d09cedf49506d1545dd0257afe12dabd6602ce682ac'))
 assert.ok(workflow.includes('version=2.52.6-0ubuntu0.24.04.2')&&workflow.includes("font='1:20230817+repack1-3'"))
 assert.ok(run.includes('env.GITHUB_REF === `refs/heads/${witness615}`')&&run.includes('env.SOURCE_SHA === product615')&&run.includes("!windows && process.platform==='linux'")&&run.includes("host.engine==='WebKitGTK'&&host.version==='2.52.6-0ubuntu0.24.04.2'"))
 assert.ok(cap.includes("'read_session_transcript'")&&cap.includes("'clipboard-manager:allow-write-text':'write_text'")&&!cap.includes('opener:default')&&!cap.includes('start_terminal'))
 assert.equal(bashAxSelector615(copySelector),true);for(const wrong of [copySelector.replace('"1"','"3"'),copySelector.replace('"1"','"0"'),copySelector.replace('bashExecution','user'),copySelector.replace('Copy output','Copy message')])assert.equal(bashAxSelector615(wrong),false)
})
test('exact 26 synthetic JSONL lines: five retained, twenty excluded, no private projection',()=>{
 const rows=journal615(row).trimEnd().split('\n').map(JSON.parse);assert.equal(rows.length,26);assert.equal(rows[0].type,'session');assert.deepEqual(rows.slice(1,6).map(v=>v.id),expected615.map(v=>v.id));assert.equal(rows[2].message.meta.truncation.artifactId,'PRIVATE_ARTIFACT_615');assert.equal(rows[2].message.images[0].data,'PRIVATE_IMAGE_615');assert.equal(rows[3].message.truncated,true);assert.equal(rows[3].message.meta,undefined);assert.equal(rows[4].message.content[0].text,rows[1].message.output);assert.equal(rows.slice(6).length,20);assert.equal(new Set(rows.map(v=>v.id)).size,26);assert.ok(rows.some(v=>v.id==='outer-true-conflict'&&v.excludeFromContext===true&&v.message.excludeFromContext===false));assert.ok(rows.some(v=>v.id==='nested-true-conflict'&&v.excludeFromContext===false&&v.message.excludeFromContext===true));assert.ok(rows.some(v=>v.id==='flat-envelope'&&!v.message));assert.equal(transcriptBody615(projected(),f),true)
 for(const change of [v=>v.entries.push({...v.entries[0],id:'hidden'}),v=>v.entries[1].kind=null,v=>v.entries[1].text+='extra',v=>v.entries[1].meta={artifactId:'PRIVATE_ARTIFACT_615'},v=>v.entries[1].dialogueText='wrong',v=>v.entries[1].bookmarkable=true,v=>v.entries[3].dialogueText='changed',v=>v.session.filePath='/other.jsonl',v=>v.sourceIdentityVerified=false,v=>v.entries[0].role='user']){const v=projected();change(v);assert.equal(transcriptBody615(v,f),false)}
 assert.equal(clipboardMatches615(copy615,copy615,false),true);assert.equal(clipboardMatches615(copy615.replaceAll('\n','\r\n'),copy615,true),true);for(const wrong of [copy615.trim(),copy615+'\n',sentinel615,copy615.replace('\u001b[31m','')])assert.equal(clipboardMatches615(wrong,copy615,true),false)
})
test('actual owned file fixture, one startup ctime, exact raw sidecar/history/metadata, alias/link/late mutations refuse',async()=>{
 const root=await mkdtemp(join(await realpath(tmpdir()),'bash615-'));const create=async()=>{const r=await mkdtemp(join(root,'case-'));for(const n of ['workspace','sessions','agent'])await mkdir(join(r,n));const settings=join(r,'settings.json'),fixture=await seed615(r,settings,join(r,'receiver'));await writeFile(fixture.audit,log);return {r,settings,fixture}}
 try{
  const a=await create();assert.equal(a.fixture.row.title,fixtureTitle615);assert.equal((await readFile(a.fixture.row.filePath,'utf8')).trimEnd().split('\n').length,26);assert.ok(audit615(log));assert.equal(audit615(log+'unexpected\n'),null);assert.equal(audit615(log+'\n'),null);assert.equal(audit615(log+'models-list\n'),null);await assert.rejects(a.fixture.verify(),/startup-fixture-required/);if(process.platform!=='win32'){await delay(30);await chmod(a.settings,0o600)}const baseline=await a.fixture.admitStartup();assert.equal(baseline.counts['models-refresh'],1);assert.deepEqual((await a.fixture.verify()).counts,baseline.counts);await assert.rejects(a.fixture.admitStartup(),/startup-fixture-once/);await writeFile(join(a.r,'sessions','PRIVATE_ARTIFACT_615.log'),'changed');await assert.rejects(a.fixture.verify(),/fixture-sidecar-bytes/)
  const b=await create();await link(b.fixture.row.filePath,join(b.r,'hardlink'));await assert.rejects(b.fixture.admitStartup(),/fixture-journal-regular/)
  const target=join(root,'target'),alias=join(root,'alias');await mkdir(target);await symlink(target,alias,process.platform==='win32'?'junction':'dir');const via=await mkdtemp(join(alias,'case-'));for(const n of ['workspace','sessions','agent'])await mkdir(join(via,n));await assert.rejects(seed615(via,join(via,'settings.json'),join(via,'receiver')),/fixture-project-alias/)
  if(process.platform!=='win32'){const c=await create();await delay(30);await chmod(c.settings,0o600);const baseline=await c.fixture.admitStartup();assert.equal(baseline.settingsCtimeChanged,true);await delay(30);await chmod(c.settings,0o600);await assert.rejects(c.fixture.verify(),/fixture-settings-ctimens/)}
 }finally{await rm(root,{recursive:true,force:true})}
})
test('actual observer code projected transport: one read/copy/canary, wrong path/body/gesture/storage/open refused',async()=>{
 function setup(mutate=v=>v){const calls=[],events={};class S{constructor(){this.map=new Map()}get length(){return this.map.size}key(i){return [...this.map.keys()][i]??null}getItem(k){return this.map.get(k)??null}setItem(k,v){this.map.set(k,v)}removeItem(k){this.map.delete(k)}clear(){this.map.clear()}}const localStorage=new S(),sessionStorage=new S();const target={disabled:false,closest(){return this}};const document={hasFocus:()=>true,querySelector:()=>target,addEventListener:(k,v)=>{events[k]=v}};let window;const api={convertFileSrc:c=>'ipc://localhost/'+c,invoke(c,a={}){return window.fetch(this.convertFileSrc(c),{method:'POST',body:JSON.stringify(a)})}}
 window={__TAURI_INTERNALS__:api,fetch:async(url,request)=>{const cmd=url.slice('ipc://localhost/'.length);calls.push({cmd,a:JSON.parse(request.body)});const body=cmd==='plugin:app|version'?'0.11.10':cmd==='read_session_transcript'?mutate(projected()):null;return new Response(JSON.stringify(body),{headers:{'Tauri-Response':'ok','Content-Type':'application/json'}})}};const env={window,document,console:{warn(){}},Storage:S,localStorage,sessionStorage,Response};assert.equal(runInNewContext('('+observe615.toString()+')('+JSON.stringify(f)+',('+transcriptBody615.toString()+'))',env),true);return{window,api,calls,events,target,localStorage}}
 const tick=()=>new Promise(r=>setImmediate(r));const open=async a=>{assert.equal(a.window.__bash615.test(),true);await tick();assert.equal(a.window.__bash615.get().proofs,1);assert.equal(a.window.__bash615.armRead(),true)}
 const good=setup();await open(good);await good.api.invoke('read_session_transcript',{path:row.filePath});assert.equal(good.window.__bash615.get().readDone,1);assert.equal(good.window.__bash615.armCopy(),true);good.events.click({target:good.target,isTrusted:true});await good.api.invoke('plugin:clipboard-manager|write_text',{text:copy615});assert.equal(good.window.__bash615.get().copyDone,1);assert.equal(good.window.__bash615.test(),true);await tick();assert.equal(good.window.__bash615.get().proofs,2);assert.equal(good.window.__bash615.get().fault,null);assert.equal(good.calls.length,4)
 const wrong=setup();await open(wrong);void wrong.api.invoke('read_session_transcript',{path:'/other'});assert.equal(wrong.window.__bash615.get().fault,'read-shape');assert.equal(wrong.calls.length,1)
 const bad=setup(v=>{v.entries.push({...v.entries[0],text:'PRIVATE_HIDDEN_615'});return v});await open(bad);await bad.api.invoke('read_session_transcript',{path:row.filePath});assert.equal(bad.window.__bash615.get().fault,'read-body')
 const untrusted=setup();await open(untrusted);await untrusted.api.invoke('read_session_transcript',{path:row.filePath});assert.equal(untrusted.window.__bash615.armCopy(),true);untrusted.events.click({target:untrusted.target,isTrusted:false});void untrusted.api.invoke('plugin:clipboard-manager|write_text',{text:copy615});assert.equal(untrusted.window.__bash615.get().fault,'copy-gesture');assert.equal(untrusted.calls.length,2)
 for(const [cmd,args] of [['open_path',{path:'/other'}],['plugin:opener|open_url',{url:'https://example.invalid'}],['start_terminal',{}],['read_session_answers',{path:row.filePath}],['save_workspace_selection',{path:'/other'}]]){const a=setup();void a.api.invoke(cmd,args);assert.equal(a.calls.length,0);assert.match(a.window.__bash615.get().fault,/^unadmitted-/)}
 const write=setup();write.localStorage.setItem('unexpected','v');assert.equal(write.window.__bash615.get().fault,'storage-write');assert.equal(write.localStorage.getItem('unexpected'),null)
})

// Exact affected groups from the independently authenticated synthetic receipt
// run 51659215665, attempt 1, SHA256 1f32cbfebe98f02218ec2d09cedf49506d1545dd0257afe12dabd6602ce682ac.
// These are geometry controls, not another native run. Full raw/ink/hit validation is private.
const measuredAux615=[{"name":"baseline","box":[558,459,1338,505],"clip":[529,409,1372,912],"lineHeight":23.1,"groups":[{"offset":56,"cp":[108],"rects":[[1018,462,1018,478,0,16],[558,485,566,501,8,16]],"previous":[1002,462,1010,478,8,16],"between":"\n","cell":8}]},{"name":"forced-wrap","box":[558,459,738,597],"clip":[529,409,1372,912],"lineHeight":23.1,"groups":[{"offset":21,"cp":[25991],"rects":[[732,462,732,478,0,16],[558,485,572,501,14,16]],"previous":[718,462,732,478,14,16],"between":"","cell":0},{"offset":28,"cp":[40],"rects":[[620,485,620,501,0,16],[558,508,566,524,8,16]],"previous":[612,485,620,501,8,16],"between":"","cell":0},{"offset":50,"cp":[105],"rects":[[734,508,734,524,0,16],[558,531,566,547,8,16]],"previous":[726,508,734,524,8,16],"between":"","cell":0},{"offset":56,"cp":[108],"rects":[[606,531,606,547,0,16],[558,554,566,570,8,16]],"previous":[590,531,598,547,8,16],"between":"\n","cell":8},{"offset":70,"cp":[60],"rects":[[670,554,670,570,0,16],[558,577,566,593,8,16]],"previous":[654,554,662,570,8,16],"between":" ","cell":8}]}]
const rect615=([left,top,right,bottom,width,height])=>({left,top,right,bottom,width,height})
const bounds615=([left,top,right,bottom])=>({left,top,right,bottom})
test('actual measured zero-width previous-line pairs pass only with separate valid adjacent printable rect',()=>{
 assert.deepEqual(measuredAux615.map(c=>c.groups.map(g=>g.offset)),[[56],[21,28,50,56,70]])
 for(const c of measuredAux615)for(const g of c.groups){
  const rs=g.rects.map(rect615),clip=bounds615(c.clip),box=bounds615(c.box),line=c.lineHeight,previous=rect615(g.previous),contentLeft=box.left
  const admit=(r,cl=clip,b=box,prev=previous,gap=g.between,cell=g.cell,left=contentLeft)=>lineAuxiliary615(r,cl,b,line,prev,gap,cell,left)
  assert.equal(rs.every(r=>r.width>=1&&r.height>=8),false,'old size refusal')
  assert.equal(admit(rs),true,'measured pair accepted')
  for(const [name,mutate] of [
   ['zero-only',x=>x.pop()],['duplicate',x=>x.push({...x[0]})],['reversed',x=>x.reverse()],
   ['nonzero-tiny',x=>{x[0].width=.5;x[0].right+=.5}],['nonzero-ink-tiny',x=>{x[1].width=.5;x[1].right=x[1].left+.5}],
   ['negative-width',x=>{x[0].width=-1;x[0].right-=1}],['short',x=>{x[0].height=7;x[0].bottom=x[0].top+7}],
   ['zero-height',x=>{x[0].height=0;x[0].bottom=x[0].top}],['nonfinite',x=>{x[0].left=NaN}],
   ['forged-dimensions',x=>{x[0].right+=1}],['same-line',x=>{x[1].top=x[0].top;x[1].bottom=x[0].bottom}],
   ['later-line',x=>{x[0].top-=23;x[0].bottom-=23}],['outside',x=>{x[0].left=-1;x[0].right=-1}],
   ['wrong-direction',x=>{x[0].left=x[1].left-1;x[0].right=x[0].left}],
   ['wrong-previous-line-x',x=>{x[0].left-=2;x[0].right-=2}],['displaced-next-line',x=>{x[1].left+=2;x[1].right+=2}]
  ]){const x=structuredClone(rs);mutate(x);assert.equal(admit(x),false,name)}
  assert.equal(admit(rs,{...clip,right:rs[0].left-1}),false,'actual clip')
  assert.equal(admit(rs,clip,{...box,top:rs[0].top+1}),false,'owned box')
  assert.equal(admit(rs,{...clip,left:NaN}),false,'invalid bound')
  assert.equal(admit(rs,clip,box,null),false,'missing previous printable')
  assert.equal(admit(rs,clip,box,previous,'  ',g.cell),false,'unmeasured multiple whitespace')
  if(g.between)assert.equal(admit(rs,clip,box,previous,g.between,NaN),false,'missing measured space')
 }
})
