import test from 'node:test'
import assert from 'node:assert/strict'
import {HEAD,TREE,ACTIONS,EVENTS,geometry,restored,positions,canonicalReceipt,verifyPassed} from './rail-contract.mjs'
const a={title:220,top:5664,offset:19,rowTop:-19,client:459,height:18246,padTop:2,padBottom:4,rendered:16,viewW:1384,viewH:811}
const b={...a,top:5721,height:18303}
const c={...b,title:7,top:17844,offset:1,rowTop:-1}
const p={midBefore:a,midAfter:b,bottomBefore:c,bottomAfter:{...c}}
const hash='f'.repeat(64),other='e'.repeat(64),e={GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Windows'}
function receipt(){return {schema:1,scope:'native-archive-reading-position',status:'passed',stage:'complete',failure:null,detail:null,source:HEAD,tree:TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS,engine:'WebView2',engineVersion:'131.0.2903.86',productBinary:hash,
 fixture:{count:320,finalCount:321,seed:hash,originalsFinal:hash,inserted:hash,final:other,canary:hash,canaryFinal:hash},
 profile:{baseline:hash,final:hash,private:true,missingRuntime:true,beforeActorsAbsent:true},positions:structuredClone(p),motion:{pageTopBefore:0,pageScrolls:12,endTopBefore:5700,endScrolls:15},actions:[...ACTIONS],events:[...EVENTS],hidden:[320,320,321,321],
 cleanup:{actors:7,engines:6,observedAbsent:true,runtimeScopeAbsent:true,binaryUnchanged:true,sourceUnchanged:true,rootRemoved:true,runtimeRemoved:true,ordinaryPathsAbsent:true},
 images:['bottom-before.png','bottom-after.png'].map(name=>({name,bytes:1024,sha256:hash,width:1384,height:811}))}}
test('native geometry controls including padded bottom and inserted newer row',()=>{
 assert.equal(geometry(a,320),true);assert.equal(geometry(c,321),true);assert.equal(restored(a,b,57),true);assert.equal(positions(p),true)
 assert.equal(positions({...p,midAfter:{...b,top:a.top,title:a.title+1}}),false)
 assert.equal(positions({...p,midAfter:{...b,top:b.top+19,offset:38,rowTop:-38}}),false)
 assert.equal(positions({...p,bottomAfter:{...c,top:c.top-6,title:8,offset:52,rowTop:-52}}),false)
 assert.equal(positions({...p,bottomAfter:{...c,client:460}}),false)
 assert.equal(geometry({...a,padTop:0},320),false)
 assert.equal(geometry({...a,height:18240},320),false)
 assert.equal(geometry({...a,rendered:320},320),false)
})
test('receipt requires exact identity, 4 hidden observations, ordered trusted inputs, actor closure and images',()=>{
 assert.equal(verifyPassed(receipt(),e),true)
 for(const alter of [
  r=>{r.status='failed'},r=>{r.run='124'},r=>{r.hidden.pop()},r=>{r.events.pop()},r=>{r.events.push('ctrl-b')},
  r=>{r.motion.endScrolls=0},r=>{r.motion.endTopBefore=r.positions.bottomBefore.top},r=>{r.events[5]='end'},r=>{r.actions.reverse()},r=>{r.fixture.originalsFinal=other},r=>{r.profile.final=other},
  r=>{r.cleanup.observedAbsent=false},r=>{r.cleanup.engines=0},r=>{r.cleanup.engines=r.cleanup.actors},r=>{r.images.pop()},r=>{r.images[1].width--},r=>{r.extra='not allowed'}
 ]){const r=receipt();alter(r);assert.throws(()=>verifyPassed(r,e))}
})
test('exact canonical receipt rejects otherwise valid parsed duplicate keys and alternate serialization',()=>{
 const r=receipt(),good=Buffer.from(JSON.stringify(r)+'\n')
 assert.equal(canonicalReceipt(good,r),true)
 const duplicate=Buffer.from('{"stage":"unretained synthetic text",'+JSON.stringify(r).slice(1)+'\n')
 const decoded=JSON.parse(duplicate)
 assert.equal(verifyPassed(decoded,e),true) // parsed shape alone did not bind raw bytes
 assert.equal(canonicalReceipt(duplicate,decoded),false)
 assert.equal(canonicalReceipt(Buffer.from(JSON.stringify(r,null,2)+'\n'),r),false)
 assert.equal(canonicalReceipt(Buffer.from(JSON.stringify(r)),r),false)
})
