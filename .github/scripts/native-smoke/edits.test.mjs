import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,readFile,lstat,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename,normalize} from 'node:path'
import {runInNewContext} from 'node:vm'
import {observe,ready,resultRows,chosen,makeFixture,mark} from './edits.mjs'
const prefix='http://ipc.localhost/'
const cmd='read_recorded_file_edits'
const args={request:{path:'owned',id:'synthetic',cwd:'owned-project',createdAt:'stamp'},literalPath:'owned-project/src/unit.ts',expectedRevision:'a'.repeat(64)}
function transport(response={writes:[]}){
 const forwarded=[],w={fetch:async(u,o)=>{forwarded.push([u,o]);return new Response(JSON.stringify(response),{headers:{'Tauri-Response':'ok','Content-Type':'application/json'}})},console:{warn(){}},__TAURI_INTERNALS__:{convertFileSrc:s=>prefix+s}}
 assert.ok(runInNewContext('('+observe+')({open:[{cmd:'+JSON.stringify(cmd)+',args:'+JSON.stringify(args)+',body:{writes:[]}}]})',{window:w,Response,document:{addEventListener(){}}}))
 return {w,forwarded,hit:(c,a)=>w.fetch(prefix+encodeURIComponent(c),{method:'POST',body:JSON.stringify(a)})}
}
test('exact explicit request and response consumption; unarmed, duplicate and foreign commands never forward',async()=>{
 const {w,forwarded,hit}=transport()
 assert.ok(w.__editsProof.arm('open'))
 const r=await hit(cmd,args);assert.equal(r.headers.get('Tauri-Response'),'ok')
 assert.equal(ready(w.__editsProof.read(),0,1,'open'),false);assert.equal(w.__editsProof.finish('open'),false)
 assert.deepEqual(await r.json(),{writes:[]});assert.ok(ready(w.__editsProof.read(),0,1,'open'));assert.ok(w.__editsProof.finish('open'))
 assert.ok(ready(w.__editsProof.read(),0,1));assert.equal(w.__editsProof.arm('open'),false)
 for(const op of [cmd,'open_content_link','read_session_transcript','start_terminal','plugin:opener|open_path']){
  assert.equal((await hit(op,args)).headers.get('Tauri-Response'),'error')
 }
 assert.equal(forwarded.length,1);assert.equal(ready(w.__editsProof.read(),0,1),false)
})
test('same-length changed revision, wrong literal path, wrong session and wrong response all fail closed',async()=>{
 for(const nope of [{...args,expectedRevision:'b'.repeat(64)},{...args,literalPath:'wrong'},{...args,request:{...args.request,id:'other'}}]){
  const {w,forwarded,hit}=transport();assert.ok(w.__editsProof.arm('open'));assert.equal((await hit(cmd,nope)).headers.get('Tauri-Response'),'error');assert.equal(forwarded.length,0);assert.equal(w.__editsProof.finish('open'),false)
 }
 const {w,hit}=transport(null);assert.ok(w.__editsProof.arm('open'));await (await hit(cmd,args)).json();assert.equal(w.__editsProof.finish('open'),false)
})
test('four exact distinct rows; no hidden or second expanded pane',()=>{
 const rows=['Alpha','Beta'].flatMap(title=>['src/unit.ts','docs/unit.ts'].map(path=>({title,path,expanded:false,pane:false,pre:null,status:null,parsedLiteral:false})))
 const v={shell:true,open:true,input:'unit.ts',summary:'Sessions checked: 2. Journals unavailable: 0; partial: 0.',rows,panes:0}
 assert.ok(resultRows(v));assert.equal(resultRows({...v,rows:rows.slice(1)}),false)
 const target={...rows[2],expanded:true,pane:true,pre:'Beta-src/unit.ts-<literal>',focused:true,visibleAction:true}
 const open={...v,panes:1,rows:[...rows.slice(0,2),target,rows[3]]}
 assert.ok(chosen(open,'Beta','src/unit.ts','Beta-src/unit.ts-<literal>',true))
 assert.equal(chosen({...open,panes:2},'Beta','src/unit.ts',target.pre),false)
 assert.equal(chosen({...open,rows:open.rows.map((r,i)=>i===2?{...r,parsedLiteral:true}:r)},'Beta','src/unit.ts',target.pre),false)
})
// os.tmpdir() may be spelled through an alias on Windows. Establish the
// canonical parent before creating the unit fixture, then prove it is an
// owned direct child. Do not relax makeFixture's strict realpath invariants.
export async function canonicalUnitRoot(tempInput=tmpdir()){
 const same=(a,b)=>process.platform==='win32'?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
 const parent=await realpath(tempInput),parentStat=await lstat(parent)
 assert.ok(parentStat.isDirectory()&&!parentStat.isSymbolicLink())
 const root=await mkdtemp(join(parent,'edits-journal-control-'))
 const canonical=await realpath(root),stat=await lstat(root)
 assert.ok(same(dirname(root),parent)&&same(dirname(canonical),parent)&&same(root,canonical)&&
   /^edits-journal-control-[A-Za-z0-9]{6}$/.test(basename(canonical))&&stat.isDirectory()&&!stat.isSymbolicLink())
 return canonical
}
test('owned fixture journals have exact old/new SHA and same length, restore succeeds',async()=>{
 const root=await canonicalUnitRoot()
 try{
  for(const name of ['workspace','workspace/.omp','workspace/.omp/agents','sessions','agent'])await mkdir(join(root,name))
  const settings=join(root,'settings.json');await writeFile(settings,'{}');await writeFile(join(root,'agent','config.yml'),mark);await writeFile(join(root,'receipt.log'),'')
  const f=await makeFixture(root,settings);await f.verify()
  const b=f.history[1],old=await readFile(b.journal);await f.mutate(true)
  const fresh=await readFile(b.journal);assert.equal(fresh.length,old.length);assert.notDeepEqual(fresh,old)
  assert.notEqual(f.plans.hold[0].args.expectedRevision,f.plans.fresh[0].args.expectedRevision);assert.equal(f.plans.stale[0].body,null)
  await f.restore();assert.deepEqual(await readFile(b.journal),old);await f.verify()
 }finally{await rm(root,{recursive:true,force:true})}
})
