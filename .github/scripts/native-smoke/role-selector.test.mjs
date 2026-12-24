import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdir,mkdtemp,writeFile,rm,realpath,symlink,link,chmod,utimes,rename} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {runInNewContext} from 'node:vm'
import {setTimeout as delay} from 'node:timers/promises'
import {cases614,modelList614,usage614,audit614,seed614,observe614,homeSurface614,axFailure614,warningRows614,witness614,product614,tree614,fixtureFileSnapshot614,fixtureIdentityFailure614,privateSettingsDaclFailure614,readPrivateSettingsDacl614} from './role-selector.mjs'
import {roleAxSelector614} from './host.mjs'
test('exact branch, source and native AX selectors before native dependencies/build',async()=>{
 const expected='dot/proof-role-selector-native-r4',ref='refs/heads/'+expected
 assert.equal(witness614,expected,'scenario branch selector');assert.equal(process.env.GITHUB_REF,ref,'actual workflow ref');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1','one-shot attempt')
 const workflow=await readFile(new URL('../../workflows/native-role-selector-once.yml',import.meta.url),'utf8'),job=await readFile(new URL('./role-job.ps1',import.meta.url),'utf8'),run=await readFile(new URL('./run.mjs',import.meta.url),'utf8')
 const refs=s=>s.match(/(?:refs\/heads\/)?dot\/proof-role-selector-native-r\d+\b/g)??[]
 assert.deepEqual(refs(workflow),[expected,ref,ref],'workflow admission selectors');assert.deepEqual(refs(job),[ref],'Job branch selector')
 assert.ok(workflow.includes('branches: ['+expected+']')&&workflow.includes("github.ref == '"+ref+"'")&&workflow.includes("$env:GITHUB_REF -cne '"+ref+"'"))
 assert.ok(job.includes("$env:GITHUB_REF -ceq '"+ref+"'")&&job.includes("$env:SOURCE_SHA -ceq '"+product614+"'"))
 assert.ok(workflow.includes('SOURCE_SHA: '+product614)&&workflow.includes(tree614)&&workflow.includes('SOURCE_BRANCH: refs/pull/614/head'))
 assert.ok(run.includes('env.GITHUB_REF === `refs/heads/${witness614}`')&&run.includes('env.SOURCE_SHA === product614'))
 for(const c of cases614)assert.equal(roleAxSelector614('.role-row[data-role="'+c.role+'"] .model-picker-trigger'),true)
 for(const bad of ['.role-row[data-role="other"] .model-picker-trigger','.role-row[data-role="slow"] button','.saved-work-tabs-list li:nth-child(1) .saved-work-tabs-resume'])assert.equal(roleAxSelector614(bad),false)
})
test('fixture identities and actual order, read-only audit exact and disk mutation rejects',async()=>{
 const temp=await realpath(tmpdir()),root=await mkdtemp(join(temp,'role614-'))
 const comparable=p=>process.platform==='win32'?p.toLowerCase():p
 assert.equal(comparable(await realpath(root)),comparable(root));assert.equal(dirname(root),temp)
 try{
  for(const name of ['workspace','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json'),f=await seed614(root,settings,join(root,'receiver'))
  const models=JSON.parse(await readFile(join(root,'models.json'),'utf8')).models
  assert.deepEqual(models,modelList614);assert.deepEqual(models.filter(m=>m.id==='gpt-6.1-sol').map(m=>m.provider),['openai','openai-codex']);assert.deepEqual(models.filter(m=>m.id==='gpt-5.5').map(m=>m.provider),['openai-codex','openai'])
  const roles=JSON.parse(await readFile(join(root,'roles.json'),'utf8')).modelRoles.value;assert.deepEqual(roles,Object.fromEntries(cases614.map(r=>[r.role,r.selector])))
  assert.deepEqual(usage614(100).reports.map(r=>r.limits[0].status),['exhausted','ok','ok'])
  const log='version\npath\nconfig-json\nmodels-refresh\nusage\nconfig-text\nagents-empty\n';assert.ok(audit614(log))
  for(const bad of ['forbidden-pty\n','config-json\n','models-list\n','forbidden-command\n'])assert.equal(audit614(log+bad),null)
  await writeFile(join(root,'audit.log'),log);await assert.rejects(f.verify(),/startup-identity-required/)
  if(process.platform==='win32'){
   // Real read-only Get-Acl on the fresh owned file, before any native build.
   // The inherited DACL is not expected to pass; a malformed reader never passes.
   try{assert.match(await readPrivateSettingsDacl614(settings),/^[a-f0-9]{64}$/)}catch(e){assert.match(e.message,/^role-614-settings-acl-(?:present|protected|trustees|count|ace-type|inheritance|access-mask)$/)}
   await writeFile(settings,'{}');await assert.rejects(f.admitStartup(),/raw-file-settings-bytes/)
   await assert.rejects(f.verify(),/startup-identity-required/)
  }else{
   const before=await fixtureFileSnapshot614(settings,'settings');assert.equal(before.stat.mode&0o7777n,0o600n)
   // Source-equivalent Unix chmod(0600), not a product application launch.
   await delay(50);await chmod(settings,0o600)
   const after=await fixtureFileSnapshot614(settings,'settings');assert.notEqual(before.stat.ctimeNs,after.stat.ctimeNs)
   assert.deepEqual({...before.stat,ctimeNs:after.stat.ctimeNs},after.stat);assert.deepEqual(before.bytes,after.bytes)
   const baseline=await f.admitStartup();assert.equal(baseline.settingsCtimeChanged,true);assert.deepEqual(await f.verify(),baseline)
   await assert.rejects(f.admitStartup(),/startup-identity-once/)
   await writeFile(settings,'{}');await assert.rejects(f.verify(),/raw-file-settings-bytes/)
  }
 }finally{await rm(root,{recursive:true,force:true})}
})
test('observer probes actual forwarded canary, rejects write/PTY/live config/refresh and wrong workspace before dispatch',async()=>{
 function setup(){const calls=[],events={};let env;const api={convertFileSrc:c=>'ipc://localhost/'+c,invoke(c){return env.window.fetch(this.convertFileSrc(c),{method:'POST',body:'{}'})}}
  const w={__TAURI_INTERNALS__:api,fetch:async(url)=>{calls.push(url);return new Response('"0.11.10"',{headers:{'Tauri-Response':'ok','Content-Type':'application/json'}})}};const doc={addEventListener:(k,v)=>{events[k]=v}};env={window:w,document:doc,console:{warn(){}},Response};assert.equal(runInNewContext('('+observe614.toString()+')({windows:false,workspace:"/fixture/workspace"})',env),true);return {w,calls,events}}
 const a=setup();assert.equal(a.w.__role614.test(),true);await new Promise(r=>setImmediate(r));assert.equal(a.w.__role614.get().proofs,1);assert.equal(a.w.__role614.get().fault,null)
 await a.w.fetch('ipc://localhost/save_workspace_selection',{method:'POST',body:JSON.stringify({path:'/fixture/workspace'})});assert.equal(a.w.__role614.get().counts.save_workspace_selection,1)
 for(const [cmd,args] of [['save_workspace_selection',{path:'/other'}],['save_settings_bundle',{}],['start_terminal',{}],['load_omp_config',{}],['refresh_omp_config',{}],['desktop_update_check',{}],['apply_model_context',{}]]){const b=setup();void b.w.fetch('ipc://localhost/'+cmd,{method:'POST',body:JSON.stringify(args)});assert.equal(b.calls.length,0);assert.match(b.w.__role614.get().fault,/^unadmitted-/)}
})

test('specific plan warning and typed engine AX gate reject incorrect detail/role/name or unsupported',()=>{
 const good=['model-role: Роль plan: Provider: 0/1','model-role: Роль commit: Model not found in catalog: absent/model']
 const check=values=>runInNewContext('('+warningRows614.toString()+')()',{document:{querySelectorAll:()=>values.map(textContent=>({textContent}))}})
 assert.equal(check(good),true);assert.equal(check(['model-role: Роль plan: Wrong provider detail',good[1]]),false);assert.equal(check([...good,'model-role: Роль slow: wrong']),false)
 assert.equal(axFailure614({role:'button',name:'A   B'},'A B'),null);assert.equal(axFailure614({unsupported:true},'A B'),'unsupported');assert.equal(axFailure614({role:'generic',name:'A B'},'A B'),'role');assert.equal(axFailure614({role:'button',name:'A wrong'},'A B'),'name')
})

test('canonical seed admits real path only; actual directory alias and hardlink refuse',async()=>{
 const temp=await realpath(tmpdir()),root=await mkdtemp(join(temp,'role614-links-'))
 try{
  const target=join(root,'target'),alias=join(root,'alias');await mkdir(target);await symlink(target,alias,process.platform==='win32'?'junction':'dir')
  const lexical=await mkdtemp(join(alias,'case-'));for(const name of ['workspace','sessions','agent'])await mkdir(join(lexical,name))
  await assert.rejects(seed614(lexical,join(lexical,'settings.json'),join(lexical,'receiver')),/role-614-fixture-file-(?:settings|config|roles|models|usage)-alias/)
  const clean=await mkdtemp(join(root,'case-'));for(const name of ['workspace','sessions','agent'])await mkdir(join(clean,name))
  const settings=join(clean,'settings.json'),f=await seed614(clean,settings,join(clean,'receiver'))
  const log='version\npath\nconfig-json\nmodels-refresh\nusage\nconfig-text\nagents-empty\n';await writeFile(join(clean,'audit.log'),log)
  await link(settings,join(clean,'settings-hardlink'));await assert.rejects(f.admitStartup(),/role-614-fixture-file-settings-links/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('empty home admission depends on actual visible Settings opener, not continuation; fail closed by reason',()=>{
 class Button{constructor(title){this.isConnected=true;this.disabled=false;this.title=title;this.parentElement=null}getAttribute(k){return k==='title'?this.title:k==='type'?'button':null}closest(){return null}getBoundingClientRect(){return {left:20,right:60,top:20,bottom:40,width:40,height:20}}contains(e){return this===e}}
 const verify=change=>{const ready=new Button('Settings'),opener=new Button('Settings');const doc={title:'OMP Desktop',querySelector:()=>null,querySelectorAll:s=>s==='.runtime-pill.is-ready'?[ready]:[opener],elementFromPoint:()=>undefined};let visible=ready;let active=null
  const scope={document:doc,location:{origin:'http://tauri.localhost'},innerWidth:100,innerHeight:100,HTMLButtonElement:Button,getComputedStyle:e=>{active=e;return {display:'block',visibility:'visible',opacity:'1'}}};doc.elementFromPoint=()=>active
  change?.(scope,doc,ready,opener);return runInNewContext('('+homeSurface614.toString()+')(true)',scope)
 }
 assert.equal(verify().ok,true);assert.equal(verify((s)=>s.location.origin='http://wrong.invalid').reason,'origin');assert.equal(verify((s,d)=>d.title='Other').reason,'title');assert.equal(verify((s,d,r,o)=>o.disabled=true).reason,'opener-disabled')
 assert.equal(verify((s,d,r,o)=>{const before=s.getComputedStyle;s.getComputedStyle=e=>e===o?{display:'none',visibility:'visible',opacity:'1'}:before(e)}).reason,'opener-style')
 assert.equal(verify((s,d)=>{const read=d.querySelectorAll;d.querySelectorAll=q=>q==='.runtime-pill.is-ready'?[]:read(q)}).reason,'runtime-count')
 assert.equal(verify((s,d)=>d.querySelector=()=>({})).reason,'not-empty-home')
})


test('only settings ctime at startup can differ; exact bytes and every other member remain required',()=>{
 const stat={dev:1n,ino:2n,size:3n,mtimeNs:4n,birthtimeNs:5n,mode:0o100600n,uid:6n,gid:7n,nlink:1n,rdev:0n,blksize:4096n,blocks:8n,ctimeNs:8n}
 const make=()=>Array.from({length:5},()=>({stat:{...stat},bytes:Buffer.from('abc')}))
 const a=make(),b=make();b[0].stat.ctimeNs++
 assert.equal(fixtureIdentityFailure614(a,b,true),null);assert.equal(fixtureIdentityFailure614(a,b,false),'raw-file-settings-ctimens')
 for(const field of Object.keys(stat).filter(k=>k!=='ctimeNs')){const b=make();b[0].stat[field]++;assert.equal(fixtureIdentityFailure614(a,b,true),'raw-file-settings-'+field.toLowerCase())}
 for(const [i,kind] of ['config','roles','models','usage'].entries()){const b=make();b[i+1].stat.ctimeNs++;assert.equal(fixtureIdentityFailure614(a,b,true),'raw-file-'+kind+'-ctimens')}
 const content=make();content[0].bytes=Buffer.from('xyz');assert.equal(fixtureIdentityFailure614(a,content,true),'raw-file-settings-bytes')
 const contentOther=make();contentOther[3].bytes=Buffer.from('xyz');assert.equal(fixtureIdentityFailure614(a,contentOther,true),'raw-file-models-bytes')
})

test('private Windows raw DACL exact protected three distinct full-access noninherited ACEs, including digest',()=>{
 const good=()=>({present:true,protected:true,distinct:true,count:3,digest:'a'.repeat(64),entries:['user','system','administrators'].map(role=>({common:true,callback:false,type:0,qualifier:0,flags:0,mask:0x001f01ff,role}))})
 assert.equal(privateSettingsDaclFailure614(good()),null)
 for(const [field,value,reason] of [['present',false,'present'],['protected',false,'protected'],['distinct',false,'trustees'],['count',4,'count'],['digest','bad','shape']]){const v=good();v[field]=value;assert.equal(privateSettingsDaclFailure614(v),reason)}
 for(const [field,value,reason] of [['common',false,'ace-type'],['callback',true,'ace-type'],['type',1,'ace-type'],['qualifier',1,'ace-type'],['flags',16,'inheritance'],['flags',1,'inheritance'],['mask',0x00120089,'access-mask'],['role','other','trustees'],['role','system','trustees']]){const v=good();v.entries[0][field]=value;assert.equal(privateSettingsDaclFailure614(v),reason)}
 const extra=good();extra.entries.push({...extra.entries[0]});assert.equal(privateSettingsDaclFailure614(extra),'count');assert.equal(privateSettingsDaclFailure614({}),'shape')
})

test('actual prestartup replacement, mtime, unrelated fixture and private-mode mutations refuse before any ACL admission',async()=>{
 const temp=await realpath(tmpdir()),root=await mkdtemp(join(temp,'role614-identity-'))
 const create=async()=>{const r=await mkdtemp(join(root,'case-'));for(const n of ['workspace','sessions','agent'])await mkdir(join(r,n));const settings=join(r,'settings.json'),f=await seed614(r,settings,join(r,'receiver'));await writeFile(join(r,'audit.log'),'version\npath\nconfig-json\nmodels-refresh\nusage\nconfig-text\nagents-empty\n');return {r,settings,f}}
 try{
  const replacement=await create(),q=join(replacement.r,'replacement.json'),bytes=await readFile(replacement.settings);const old=await fixtureFileSnapshot614(replacement.settings,'settings');await writeFile(q,bytes,{flag:'wx',...((process.platform!=='win32')&&{mode:0o600})});const fresh=await fixtureFileSnapshot614(q,'settings');assert.notEqual(fresh.stat.ino,old.stat.ino);await rename(q,replacement.settings);await assert.rejects(replacement.f.admitStartup(),/raw-file-settings-ino/)
  const changed=await create();await utimes(changed.settings,1,1);await assert.rejects(changed.f.admitStartup(),/raw-file-settings-mtimens/)
  const sibling=await create();await utimes(join(sibling.r,'agent','config.yml'),1,1);await assert.rejects(sibling.f.admitStartup(),/raw-file-config-mtimens/)
  if(process.platform!=='win32'){
   const privateMode=await create();await chmod(privateMode.settings,0o644);await assert.rejects(privateMode.f.admitStartup(),/fixture-file-settings-private-mode/)
   const otherCtime=await create(),cfg=join(otherCtime.r,'agent','config.yml'),meta=await fixtureFileSnapshot614(cfg,'config');await delay(50);await chmod(cfg,Number(meta.stat.mode&0o777n));await assert.rejects(otherCtime.f.admitStartup(),/raw-file-config-ctimens/)
   const later=await create();await delay(50);await chmod(later.settings,0o600);const baseline=await later.f.admitStartup();assert.equal(baseline.settingsCtimeChanged,true);assert.deepEqual(await later.f.verify(),baseline);await delay(50);await chmod(later.settings,0o600);await assert.rejects(later.f.verify(),/raw-file-settings-ctimens/);await assert.rejects(later.f.admitStartup(),/startup-identity-once/)
  }
 }finally{await rm(root,{recursive:true,force:true})}
})
