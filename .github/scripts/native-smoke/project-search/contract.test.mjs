// Pure negative controls, no product/GUI, process or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {deflateSync,crc32} from 'node:zlib'
import {HEAD,TREE,BASE,BR,INDICES,HIT_ORDER,RETAINED_BATCHES,IMAGES,ACTIONS,admitEnv,admitEvent,spec,png,cleanPng,sha,verifyLedger,verifyPassed} from './contract.mjs'
import {listener,linuxTransport} from './host.mjs'
const e={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_ARCH:'X64',GITHUB_REPOSITORY:'Omnividente/omp-desktop',GITHUB_REF:BR,
 GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_JOB:'verify',SOURCE_SHA:HEAD,SOURCE_TREE:TREE,SOURCE_BASE:BASE,
 GITHUB_SHA:'c'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux',MATRIX_OS:'ubuntu-24.04'}
const event={repository:{full_name:e.GITHUB_REPOSITORY},ref:BR,before:e.SOURCE_SHA,after:e.GITHUB_SHA,created:false,deleted:false,forced:false}
test('exact hosted single-push admission',()=>{
 assert(admitEnv(e,false));assert(admitEvent(e,event,false))
 for(const delta of [{SOURCE_SHA:'placeholder'},{SOURCE_TREE:'placeholder'},{SOURCE_BASE:'a'.repeat(40)},{GITHUB_RUN_ATTEMPT:'2'},{RUNNER_ENVIRONMENT:'self-hosted'},{GITHUB_REF:'refs/heads/main'}])assert(!admitEnv({...e,...delta},false))
 for(const delta of [{before:'c'.repeat(40)},{forced:true},{created:true},{deleted:true},{after:e.SOURCE_SHA}])assert(!admitEvent(e,{...event,...delta},false))
})
const fs=INDICES.map(i=>spec(i,['/fixture/Alpha','/fixture/Bravo','/fixture/Hidden']))
test('exact synthetic 47 files and visible/date batches',()=>{
 assert.equal(fs.length,47);assert.equal(new Set(fs.map(x=>x.name)).size,47)
 const parsed=fs.map(f=>f.data.toString().trimEnd().split('\n').map(JSON.parse))
 assert(parsed.every((a,j)=>a.length===2&&a[0].id===fs[j].id&&a[1].message.content[0].text===fs[j].text))
 const cutoff=new Date(2026,2,9).getTime(),eligible=fs.filter(f=>f.project!==2&&f.mtime<cutoff).sort((a,b)=>b.mtime-a.mtime)
 assert.equal(eligible.length,45)
 const actual=[0,20,40].map((offset,j)=>{const a=eligible.slice(offset,offset+20);return {attempted:offset+a.length,scanned:a.length,more:Math.min(20,eligible.length-offset-a.length),hits:a.filter(f=>f.text.startsWith('checksum')).map(f=>f.i)}})
 assert.deepEqual(actual,RETAINED_BATCHES)
 assert.equal(fs[20].title,fs[11].title);assert.notEqual(fs[20].id,fs[11].id)
})
const header='  sl  local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode\n'
const row=(addr,inode='123')=>'0: '+addr+':ABCD 00000000:0000 0A 0:0 00:0 0 1000 0 '+inode+'\n'
test('exact loopback listener or refusal',()=>{
 const port=0xabcd
 assert.equal(listener(header,header,port),null);assert.equal(listener(header+row('0100007F'),header,port),'123')
 for(const [a,b] of [[header+row('00000000'),header],[header+row('0100007F')+row('0100007F','124'),header],[header+row('0100007F'),header+row('00000000000000000000000000000000')],[header+row('0100007F','0'),header]])assert.throws(()=>listener(a,b,port),/driver-listener/)
})
test('one session; failed owner before or after an operation poisons transport',async()=>{
 const owner={pid:7,parent:6,group:7,session:7,start:'10'}
 for(const kind of ['before','after','http','success']){
  let calls=[],inode='123'
  const io={owned:async()=>true,currentInode:async()=>inode,ownsFd:async()=>true,request:async(url,method,body,op)=>{
    calls.push(op)
    if(op==='element-click'&&kind==='after')inode='124'
    if(op==='element-click'&&kind==='http')throw Error('driver-request')
    return op==='driver-status'?{value:{ready:true}}:op==='session-create'?{value:{sessionId:'abcd1234',capabilities:{browserName:'wry'}}}:{value:true}
  }}
  const t=linuxTransport(owner,'/driver',1234,io)
  assert(await t.pin());await t.status();await t.create('/desktop')
  await assert.rejects(t.create('/desktop'),/driver-route/)
  if(kind==='before')inode='124'
  if(kind==='success'){assert(await t.post('/element/id/click',{},'element-click'));await t.disconnect();assert.deepEqual(calls,['driver-status','session-create','element-click','session-delete'])}
  else {await assert.rejects(t.post('/element/id/click',{},'element-click'));await assert.rejects(t.post('/execute/sync',{},'execute-sync'));assert.equal(t.canDisconnect(),false);assert.equal(calls.filter(x=>x==='element-click').length,kind==='before'?0:1)}
 }
})
function chunk(type,data){const b=Buffer.alloc(12+data.length);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,b.length-4)),b.length-4);return b}
function testPng(){
 const h=Buffer.alloc(13);h.writeUInt32BE(1000);h.writeUInt32BE(600,4);h[8]=8;h[9]=2
 const b=Buffer.alloc(600*3001)
 for(let i=0;i<600;i++)for(let j=1;j<3001;j++)b[i*3001+j]=(i+j)%256
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',h),chunk('IDAT',deflateSync(b)),chunk('IEND',Buffer.alloc(0))])
}
test('PNG full structural closure',()=>{const b=testPng();assert.equal(png(b).width,1000);assert.throws(()=>png(b.subarray(0,b.length-12)));const bad=Buffer.from(b);bad[30]^=1;assert.throws(()=>png(bad));assert.throws(()=>png(Buffer.concat([b,Buffer.from('x')])) )})
test('metadata sentinel stripped without changing RGB sample stream',()=>{const b=testPng(),sentinel=Buffer.from('Comment\0private-synthetic-sentinel'),metadata=chunk('tEXt',sentinel),tagged=Buffer.concat([b.subarray(0,b.length-12),metadata,b.subarray(b.length-12)]);assert.throws(()=>png(tagged),/png-metadata/);assert.deepEqual(cleanPng(tagged),b);assert(!cleanPng(tagged).includes(sentinel));const bad=Buffer.from(tagged);bad[b.length-12+8]^=1;assert.throws(()=>cleanPng(bad),/png-crc/);assert.throws(()=>cleanPng(Buffer.concat([b.subarray(0,b.length-12),chunk('tRNS',Buffer.alloc(6)),b.subarray(b.length-12)])),/png-semantics/)})
const act=[
 ['click','trigger'],['key','scope','End'],['input','date'],['input','query'],['key','query','Enter'],['click','more'],
 ['key','query','ArrowDown'],['key','results','ArrowDown'],['key','results','ArrowUp'],['key','results','Enter'],['click','back'],
 ['key','results','ArrowDown'],['key','results','Enter'],['key','back','Enter'],['click','more'],['key','query','ArrowDown'],['key','results','Enter'],
 ['key','readerClose','Escape'],['click','trigger'],['key','query','Escape'],['key','trigger','CtrlShiftP'],['input','nav'],['key','nav','Enter'],['key','query','Escape']
]
function pureLedger(){
 const events=[],ranges=[]
 for(let j=0;j<act.length;j++){
  const [kind,target,key]=act[j],from=events.length
  events.push({kind,target,key:key??null,trusted:true})
  if(target==='scope'&&key==='End')events.push({kind:'input',target:'scope',key:null,trusted:true},{kind:'change',target:'scope',key:null,trusted:true})
  ranges.push({label:ACTIONS[j],from,to:events.length})
 }
 return counts({trusted:true,bounded:true,events,ranges,tabs:0})
}
function counts(l){
 l.clicks=l.events.filter(x=>x.kind==='click').length;l.keys=l.events.filter(x=>x.kind==='key').length
 l.inputs=l.events.filter(x=>x.kind==='input'||x.kind==='change').length;return l
}
function extra(l,i,event,gap=false){
 const r=l.ranges[i],offset=gap?r.from:r.to
 l.events.splice(offset,0,{...event,trusted:true})
 for(let j=i;j<l.ranges.length;j++){if(j>i||gap)l.ranges[j].from++;l.ranges[j].to++}
 return counts(l)
}
test('trusted ledger exact action windows, no fake clicks or untrusted events',()=>{
 const l=pureLedger();assert(verifyLedger(l))
 for(const edit of [x=>x.events[0].trusted=false,x=>x.events[0].target=null,x=>x.ranges[1].from=0,x=>x.ranges[2].label='other',x=>x.events[x.ranges[4].from].target='date']){const m=structuredClone(l);edit(m);assert(!verifyLedger(m))}
 const key={kind:'key',target:'trigger',key:'Enter'},hit={kind:'click',target:'results',key:null}
 assert(!verifyLedger(extra(structuredClone(l),0,key)))
 assert(verifyLedger(extra(structuredClone(l),9,hit)))
 assert(!verifyLedger(extra(extra(structuredClone(l),9,hit),9,hit)))
 assert(!verifyLedger(extra(structuredClone(l),9,{kind:'key',target:'results',key:'ArrowDown'})))
 assert(!verifyLedger(extra(structuredClone(l),3,{kind:'input',target:'date',key:null})))
 const change={kind:'change',target:'query',key:null}
 assert(verifyLedger(extra(structuredClone(l),4,change,true)))
 assert(!verifyLedger(extra(extra(structuredClone(l),4,change,true),4,change,true)))
 assert(!verifyLedger(extra(structuredClone(l),4,{kind:'change',target:'nav',key:null},true)))
})
test('closed receipt route, focus, fixture, no cleanup shortcut',()=>{
 const rows=fs.map(f=>({i:f.i,project:f.project,id:f.id,bytes:f.data.length,hash:sha(f.data),pathHash:sha(f.name),mtime:f.mtime})),digest=sha(JSON.stringify(rows)),h='d'.repeat(64),img=png(testPng())
 const r={schema:1,scope:'native-project-message-search',status:'passed',failure:null,detail:null,stage:'complete',phase:'complete',
  source:e.SOURCE_SHA,tree:e.SOURCE_TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,engine:'WebKitGTK',engineVersion:'2.52.6',productBinary:h,beforeActorsAbsent:true,
  fixture:{rows,seed:digest,final:digest,canaries:h,canariesFinal:h},profile:{seed:h,baseline:h,final:h,knownFolders:true,ordinaryPathsAbsent:true,missingRuntime:true},
  actions:ACTIONS,batches:RETAINED_BATCHES,reads:HIT_ORDER.map(i=>({i,pathHash:rows[i].pathHash,scopeProject:i%2,readOnly:true,query:'checksum',marker:'checksum result '+i,noTerminal:true})),
  backs:[{i:20,snapshot:true,focus:true,oneModal:true},{i:11,snapshot:true,focus:true,oneModal:true}],closeFocus:true,fresh:true,quick:true,ledger:pureLedger(),
  images:IMAGES.map(name=>({name,...img})),cleanup:{actors:4,engines:2,observedAbsent:true,runtimeScopeAbsent:true,binaryUnchanged:true,sourceUnchanged:true,rootRemoved:true,runtimeRemoved:true,ordinaryPathsAbsent:true}}
 assert(verifyPassed(r,e))
 for(const edit of [x=>x.backs[0].focus=false,x=>x.batches[1].attempted=20,x=>x.reads[0].pathHash=h,x=>x.fixture.final=h,x=>x.profile.final='f'.repeat(64),x=>x.closeFocus=false,x=>x.quick=false,x=>x.cleanup.rootRemoved=false,x=>x.images.pop(),x=>x.source='a'.repeat(39)]){const m=structuredClone(r);edit(m);assert.throws(()=>verifyPassed(m,e))}
})
