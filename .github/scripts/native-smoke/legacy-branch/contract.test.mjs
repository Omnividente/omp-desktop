// Pure fixture/admission/receipt tests; never launch any GUI.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {crc32,deflateSync} from 'node:zlib'
import {H,T,BR,F,HOST,admit,fixture,verifyPassed,ordinary,saved,stages,steps,images,png} from './contract.mjs'
const binding={schema:1,source:H,tree:T,branch:BR,hostSha256:HOST,fixture:{sha256:F,bytes:1858,rows:6}}
const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_ARCH:'X64',GITHUB_REPOSITORY:'Omnividente/omp-desktop',GITHUB_REF:BR,GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_JOB:'verify',GITHUB_RUN_ID:'123456789',GITHUB_SHA:'a'.repeat(40),RUNNER_OS:'Linux',MATRIX_OS:'ubuntu-24.04'}
const event={repository:{full_name:env.GITHUB_REPOSITORY},ref:BR,before:H,after:env.GITHUB_SHA,created:false,deleted:false,forced:false}
test('exact once-only hosted admission',()=>{
 assert.equal(admit(env,event,binding,false),true)
 for(const patch of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_REF:'refs/heads/main'},{GITHUB_EVENT_NAME:'workflow_dispatch'},{RUNNER_ENVIRONMENT:'self-hosted'},{RUNNER_ARCH:'ARM64'}])
   assert.equal(admit({...env,...patch},event,binding,false),false)
 for(const patch of [{forced:true},{created:true},{deleted:true},{before:'b'.repeat(40)},{after:'c'.repeat(40)}])
   assert.equal(admit(env,{...event,...patch},binding,false),false)
})
test('actual exact product fixture cwd-only splice',async()=>{
 const source=await readFile('product/src-tauri/src/saved_branch.rs','utf8')
 for(const [cwd,win] of [['/tmp/synthetic/workspace',false],['C:\\Synthetic Case\\workspace',true]]){
   const r=fixture(source,cwd,win)
   assert.notEqual(r.hash,F)
   assert.equal(r.data.split('\n').length,7)
   assert.equal(JSON.parse(r.data.split('\n')[0]).cwd,cwd)
   assert.ok(r.data.includes('head \\ud83d…'))
 }
 assert.throws(()=>fixture(source.replace('110 tokens truncated','111 tokens truncated'),'/tmp/synthetic',false))
 assert.throws(()=>fixture(source,'relative',false))
})
const b='b'.repeat(64),s='c'.repeat(64),f='d'.repeat(64),w='e'.repeat(64)
function syntheticReceipt(){
 return {schema:1,scope:'native-synthetic-legacy-reader',source:H,tree:T,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,attempt:'1',platform:'Linux',status:'passed',failure:null,stage:'complete',engine:'WebKitGTK',engineVersion:'2.52.6',productBinary:b,hostHash:HOST,
   fixture:{source:F,seed:f,final:f,bytes:1872,workspace:w,workspaceFinal:w,filePathHash:b},
   profile:{seed:b,baseline:s,final:s,knownFolders:true,ordinaryPathsAbsent:true,missingRuntime:true},
   beforeActorsAbsent:true,clicks:steps.slice(),trustedEvents:steps.map(target=>({trusted:true,target})),stages:stages.map((stage,n)=>({stage,rows:n===1?saved:ordinary,mode:n===0?'Dialogue only':n===1?'Saved branch':'Dialogue + service',warning:1,path:true,title:true,copyEach:n===1?3:4,forbiddenAbsent:true,controls:{reread:n===1?0:1,rereadRenderedDisabled:n===1?0:1,resumeModel:0,bulk:n===1?0:1,bulkRendered:n===1?0:1},noTerminal:true,rawCompactionAbsent:true,help:n===1,settings:s,fixture:f,workspace:w})),
   images:images.map(name=>({name,bytes:4096,sha256:b,width:1400,height:850})),closed:true,
   cleanup:{actors:4,engines:2,observedAbsent:true,runtimeScopeAbsent:true,binaryUnchanged:true,sourceUnchanged:true,rootRemoved:true}}
}
test('closed validator rejects incomplete, wrong branch, unsafe or mutated receipt',()=>{
 assert.equal(verifyPassed(syntheticReceipt(),env),true)
 for(const mutate of [
  r=>r.status='failed',r=>r.stages.pop(),r=>r.stages[1].rows=ordinary,r=>r.stages[2].mode='Dialogue only',
  r=>r.stages[1].warning=0,r=>r.stages[1].copyEach=0,r=>r.stages[1].path='not boolean',r=>r.stages[1].forbiddenAbsent=false,
  r=>r.stages[0].noTerminal=false,r=>r.clicks.push('extra'),r=>r.stages[1].settings=b,r=>r.fixture.final=b,
  r=>r.stages[0].controls.reread=0,r=>r.stages[2].controls.rereadRenderedDisabled=0,r=>r.stages[1].controls.reread=1,
  r=>r.stages[0].controls.resumeModel=1,r=>r.stages[1].controls.resumeModel=1,r=>r.stages[0].controls.bulk=0,
  r=>r.stages[2].controls.bulkRendered=0,r=>r.stages[1].controls.bulk=1,r=>r.stages[1].controls.bulkRendered=1,
  r=>r.trustedEvents.pop(),r=>r.trustedEvents.push({trusted:true,target:'close'}),r=>r.trustedEvents[0].trusted=false,
  r=>r.trustedEvents[2].target='branch',r=>r.trustedEvents.reverse(),r=>delete r.trustedEvents,
  r=>r.profile.missingRuntime=false,r=>r.profile.ordinaryPathsAbsent=false,r=>r.cleanup.observedAbsent=false,r=>r.cleanup.rootRemoved=false,
  r=>r.images[1].name='other.png',r=>r.images[1].width=10,r=>delete r.cleanup
 ]){
   const r=structuredClone(syntheticReceipt());mutate(r);assert.throws(()=>verifyPassed(r,env))
 }
 assert.throws(()=>png(Buffer.from('not a PNG')))
})

// Pure structural PNG fixtures, not actual screenshots.
function chunk(type,data=Buffer.alloc(0)){
 const name=Buffer.from(type,'ascii'),b=Buffer.alloc(12+data.length)
 b.writeUInt32BE(data.length);name.copy(b,4);data.copy(b,8)
 b.writeUInt32BE(crc32(b.subarray(4,b.length-4)),b.length-4)
 return b
}
test('bounded truecolor PNG validation requires complete CRC-checked chunks and pixel stream',()=>{
 const width=1000,height=600,signature=Buffer.from('89504e470d0a1a0a','hex')
 for(const color of [2,6]){
   const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=color
   const stride=1+width*(color===2?3:4),raw=Buffer.alloc(stride*height)
   const compressed=deflateSync(raw),head=Buffer.concat([signature,chunk('IHDR',header)]),end=chunk('IEND')
   const assemble=(...chunks)=>Buffer.concat([head,...chunks]),idat=chunk('IDAT',compressed)
   const valid=assemble(idat,end)
   assert.equal(png(valid).width,width)
   assert.equal(png(valid).height,height)
   const brokenCrc=Buffer.from(idat);brokenCrc[brokenCrc.length-1]^=1
   const badEnd=Buffer.from(end);badEnd[badEnd.length-1]^=1
   const zeroFill=Buffer.concat([head,Buffer.alloc(4096)])
   const split=compressed.length>>1,first=chunk('IDAT',compressed.subarray(0,split)),second=chunk('IDAT',compressed.subarray(split))
   assert.equal(png(assemble(first,second,end)).width,width)
   for(const bad of [
     valid.subarray(0,-1),zeroFill,assemble(brokenCrc,end),assemble(idat,badEnd),
     assemble(idat),assemble(end,idat),assemble(idat,end,Buffer.from([1])),
     assemble(first,chunk('tEXt',Buffer.from('Test\0synthetic')),second,end),
     assemble(chunk('IDAT',Buffer.concat([compressed,Buffer.from([1,2])])),end),
     assemble(chunk('IDAT',deflateSync(Buffer.alloc(raw.length+1))),end),
     assemble(chunk('IDAT',deflateSync(Buffer.alloc(raw.length-1))),end)
   ]) assert.throws(()=>png(bad))
   raw[0]=5;assert.throws(()=>png(assemble(chunk('IDAT',deflateSync(raw)),end)))
 }
})
