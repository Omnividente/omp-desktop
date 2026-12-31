// Pure publication controls using synthetic buffers only; no native evidence claim.
import test from 'node:test'
import assert from 'node:assert/strict'
import {deflateSync,crc32} from 'node:zlib'
import {HEAD,TREE,INDICES,HIT_ORDER,RETAINED_BATCHES,IMAGES,ACTIONS,spec,png,sha,verifyPassed} from './contract.mjs'
import {makePublication} from './publication.mjs'
const e={GITHUB_SHA:'c'.repeat(40),SOURCE_SHA:HEAD,SOURCE_TREE:TREE,GITHUB_RUN_ID:'123',RUNNER_OS:'Linux'}
const fs=INDICES.map(i=>spec(i,['/fixture/Alpha','/fixture/Bravo','/fixture/Hidden']))
const rows=fs.map(f=>({i:f.i,project:f.project,id:f.id,bytes:f.data.length,hash:sha(f.data),pathHash:sha(f.name),mtime:f.mtime}))
const digest=sha(JSON.stringify(rows)),h='d'.repeat(64)
function chunk(type,data){const b=Buffer.alloc(12+data.length);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,b.length-4)),b.length-4);return b}
function sample(){
 const head=Buffer.alloc(13);head.writeUInt32BE(1000);head.writeUInt32BE(600,4);head[8]=8;head[9]=2
 const b=Buffer.alloc(600*3001);for(let i=0;i<600;i++)for(let j=1;j<3001;j++)b[i*3001+j]=(i+j)%256
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),chunk('IDAT',deflateSync(b)),chunk('IEND',Buffer.alloc(0))])
}
const image=sample(),meta=png(image)
const acts=[
 ['click','trigger'],['key','scope','End'],['input','date'],['input','query'],['key','query','Enter'],['click','more'],
 ['key','query','ArrowDown'],['key','results','ArrowDown'],['key','results','ArrowUp'],['key','results','Enter'],['click','back'],
 ['key','results','ArrowDown'],['key','results','Enter'],['key','back','Enter'],['click','more'],['key','query','ArrowDown'],['key','results','Enter'],
 ['key','readerClose','Escape'],['click','trigger'],['key','query','Escape'],['key','trigger','CtrlShiftP'],['input','nav'],['key','nav','Enter'],['key','query','Escape']]
function ledger(){
 const events=[],ranges=[]
 for(let i=0;i<acts.length;i++){
   const [kind,target,key]=acts[i],from=events.length
   events.push({kind,target,key:key??null,trusted:true})
   if(target==='scope'&&key==='End')events.push({kind:'input',target:'scope',key:null,trusted:true},{kind:'change',target:'scope',key:null,trusted:true})
   ranges.push({label:ACTIONS[i],from,to:events.length})
 }
 return {trusted:true,bounded:true,events,ranges,clicks:events.filter(x=>x.kind==='click').length,keys:events.filter(x=>x.kind==='key').length,
  inputs:events.filter(x=>x.kind==='input'||x.kind==='change').length,tabs:0}
}
function receipt(){
 return {schema:1,scope:'native-project-message-search',status:'passed',failure:null,detail:null,stage:'complete',phase:'complete',
  source:HEAD,tree:TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,engine:'WebKitGTK',engineVersion:'2.52.6',productBinary:h,beforeActorsAbsent:true,
  fixture:{rows,seed:digest,final:digest,canaries:h,canariesFinal:h},profile:{seed:h,baseline:h,final:h,knownFolders:true,ordinaryPathsAbsent:true,missingRuntime:true},
  actions:ACTIONS,batches:RETAINED_BATCHES,reads:HIT_ORDER.map(i=>({i,pathHash:rows[i].pathHash,scopeProject:i%2,readOnly:true,query:'checksum',marker:'checksum result '+i,noTerminal:true})),
  backs:[{i:20,snapshot:true,focus:true,oneModal:true},{i:11,snapshot:true,focus:true,oneModal:true}],closeFocus:true,fresh:true,quick:true,ledger:ledger(),
  images:IMAGES.map(name=>({name,...meta})),cleanup:{actors:4,engines:2,observedAbsent:true,runtimeScopeAbsent:true,binaryUnchanged:true,sourceUnchanged:true,rootRemoved:true,runtimeRemoved:true,ordinaryPathsAbsent:true}}
}
function partial(){
 const r=receipt()
 return {...r,status:'failed',failure:'driver-request',detail:{transport:'http',operation:'element-click',status:400,category:'element-not-interactable'},
  stage:'reader11',phase:'input',actions:r.actions.slice(0,12),batches:r.batches.slice(0,2),reads:r.reads.slice(0,1),backs:r.backs.slice(0,1),
  closeFocus:false,fresh:false,quick:false,ledger:null,images:r.images.slice(0,3),cleanup:null,fixture:{...r.fixture,final:null,canariesFinal:null},profile:{...r.profile,final:null}}
}
const raw=r=>({bytes:Buffer.from(JSON.stringify(r))})
const get=p=>JSON.parse(p.files.get('result.json').toString('utf8'))
test('full publication only after actual outcomes and exact complete receipt',async()=>{
 const r=receipt();assert(verifyPassed(r,e));const src=raw(r)
 const checkedDigest=sha(src.bytes)
 const p=await makePublication(e,src,async()=>({bytes:image}),'success','success',checkedDigest)
 assert.equal(p.passed,true);assert.equal(p.files.size,8);assert.deepEqual(p.files.get('result.json'),src.bytes)
 assert.equal(p.publication.resultSha256,sha(src.bytes));assert.equal(p.publication.checkedReceiptSha256,checkedDigest);assert.equal(p.publication.receiptBinding,'matched')
 for(const pair of [['failure','success'],['success','failure']]){
   const q=await makePublication(e,src,async()=>({bytes:image}),...pair,checkedDigest)
   assert.equal(q.passed,false);assert.equal(get(q).status,'failed');assert.equal(get(q).nativeReported,'passed');assert.equal(get(q).failure,'evidence-unverified')
 }
})
test('different valid-shaped PASS cannot replace the exact checked receipt',async()=>{
 const original=raw(receipt()),checked=sha(original.bytes),replacement=receipt()
 replacement.productBinary='e'.repeat(64)
 assert(verifyPassed(replacement,e),'pure shape deliberately still valid')
 const replacementBytes=raw(replacement)
 assert.notEqual(sha(replacementBytes.bytes),checked)
 const p=await makePublication(e,replacementBytes,async()=>({bytes:image}),'success','success',checked)
 assert.equal(p.passed,false);assert.equal(get(p).status,'failed');assert.equal(get(p).nativeReported,'passed');assert.equal(get(p).failure,'evidence-unverified')
 assert.equal(p.publication.receiptBinding,'mismatch');assert.equal(p.publication.checkedReceiptSha256,checked);assert.equal(p.publication.rawReceiptSha256,sha(replacementBytes.bytes))
 assert.notDeepEqual(p.files.get('result.json'),replacementBytes.bytes)
})
test('missing, malformed or wrong validator digest cannot admit PASS',async()=>{
 const src=raw(receipt())
 for(const [digest,reason] of [[undefined,'missing'],['','missing'],[null,'missing'],['a'.repeat(63),'invalid'],['A'.repeat(64),'invalid'],['PRIVATE-SYNTHETIC-SENTINEL','invalid'],['f'.repeat(64),'mismatch']]){
   const p=await makePublication(e,src,async()=>({bytes:image}),'success','success',digest)
   assert.equal(p.passed,false);assert.equal(get(p).status,'failed');assert.equal(get(p).failure,'evidence-unverified')
   assert.equal(p.publication.receiptBinding,reason);assert.equal(p.publication.checkedReceiptSha256,reason==='mismatch'?digest:null)
   assert(!p.files.get('publication.json').includes(Buffer.from('PRIVATE-SYNTHETIC-SENTINEL')))
 }
})
test('failed receipt preserves closed primary and only safe completed actual PNG',async()=>{
 const r=partial(),secret='PRIVATE-SYNTHETIC-SENTINEL';r.rawErrorText=secret;r.detail.message=secret
 const p=await makePublication(e,raw(r),async name=>name==='batch40.png'?{bytes:image}:name==='reader20.png'?{bytes:Buffer.alloc(8)}:{error:'unsafe'},'failure','failure')
 const result=get(p)
 assert.equal(p.passed,false);assert.deepEqual([...p.files.keys()].sort(),['batch40.png','publication.json','result.json'])
 assert.equal(result.failure,'driver-request');assert.equal(result.stage,'reader11');assert.equal(result.phase,'input');assert.equal(result.detail.category,'element-not-interactable')
 assert(!p.files.get('result.json').includes(Buffer.from(secret)));assert(!p.files.get('publication.json').includes(Buffer.from(secret)))
 assert.deepEqual(result.images,[{name:'batch40.png',...meta}])
 assert.equal(p.publication.omitted.find(x=>x.name==='reader20.png').reason,'invalid');assert.equal(p.publication.omitted.find(x=>x.name==='back20.png').reason,'unsafe')
})
test('unbound or noncanonical JSON cannot retain opaque output or any PNG',async()=>{
 for(const r of [{error:'unsafe'},{error:'oversized'},{bytes:Buffer.from('{"schema":1,"schema":1}')},raw({...partial(),source:'e'.repeat(40)})]){
   let reads=0;const p=await makePublication(e,r,async()=>{reads++;return {bytes:image}},'failure','failure')
   assert.equal(reads,0);assert.equal(p.files.size,2);assert.equal(get(p).failure,'evidence-unavailable');assert.equal(get(p).nativeReported,'unavailable')
 }
})
test('metadata, uncompleted stages and aliases are refused before publication',async()=>{
 const tagged=Buffer.concat([image.subarray(0,image.length-12),chunk('tEXt',Buffer.from('Comment\0DO-NOT-PUBLISH')),image.subarray(image.length-12)])
 const r=partial();r.images=[...r.images,{name:'reader11.png',...meta}]
 let calls=[];const p=await makePublication(e,raw(r),async name=>{calls.push(name);return name==='batch40.png'?{bytes:tagged}:name==='reader20.png'?{error:'oversized'}:{bytes:image}},'failure','failure')
 assert.deepEqual(calls,['batch40.png','reader20.png','back20.png'])
 assert(!p.files.has('batch40.png'));assert(!p.files.has('reader20.png'));assert(p.files.has('back20.png'));assert(!p.files.has('reader11.png'))
 assert.equal(p.publication.omitted.find(x=>x.name==='reader11.png').reason,'stage-unverified')
 assert(!p.files.get('result.json').includes(Buffer.from('DO-NOT-PUBLISH')))
 const alias=partial();alias.images[1]={...alias.images[1],name:'../other.png'}
 calls=[];const q=await makePublication(e,raw(alias),async name=>{calls.push(name);return {bytes:image}},'failure','failure')
 assert.deepEqual(calls,[]);assert.equal(q.files.size,2)
})
