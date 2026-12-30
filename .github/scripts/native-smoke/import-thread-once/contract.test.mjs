import assert from 'node:assert/strict'
import { test } from 'node:test'
import { H,T,branch,stages,admitted,fnv,stem,importedRows,safeReceipt,validSuccess,notice } from './contract.mjs'
const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY:'Omnividente/omp-desktop',
  GITHUB_EVENT_NAME:'push',GITHUB_REF:branch,GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),
  GITHUB_RUN_ID:'123',GITHUB_JOB:'witness',RUNNER_ARCH:'X64',RUNNER_OS:'Linux'}
const expected={id:stem('s'),cwd:'/workspace',timestamp:'2026-12-30T00:00:00Z',sourceId:'s',source:'/source.jsonl',
  message:{type:'message',id:'a6530001'},fingerprint:fnv(Buffer.from('source'))}
const rows=[{type:'title'}, {type:'session',version:3,id:expected.id,cwd:expected.cwd,timestamp:expected.timestamp,
  importSource:{type:'omp',id:'s',path:expected.source,fingerprint:expected.fingerprint,copyWriteNonce:'b'.repeat(32)}},
  expected.message, {type:'custom',customType:'omp-desktop-import',data:{sourceId:'s',sourcePath:expected.source,sourceFingerprint:expected.fingerprint}}]
const body=r=>Buffer.from(r.map(x=>JSON.stringify(x)).join('\n')+'\n')
const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64),e='e'.repeat(64)
const result={schema:1,product:H,tree:T,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,attempt:'1',job:'witness',platform:'Linux',
  engine:'WebKitGTK',version:'2.52.6-0ubuntu0.24.04.1',binary:a,status:'passed',failure:null,stages,
  pickers:2,stops:2,noPty:true,cleaned:true,cleanupFailure:false,digests:{source:a,sourceAfter:a,
  sourceAttachment:b,sourceAttachmentAfter:b,anchor:a,anchorAfter:a,newJournal:a,newAttachment:b,
  bound:c,boundAttachment:e,boundAfterUpdate:c,boundAttachmentAfterUpdate:e,
  boundAfterCopy:c,boundAttachmentAfterCopy:e,copyJournal:b,copyAttachment:b}}
test('exact source hash and journal allow only independent import',()=>{
  assert.equal(fnv(Buffer.from('hello')),'a430d84680aabd0b')
  assert.deepEqual(importedRows(body(rows),expected),rows)
  for(const mutate of [r=>r[1].threadId='source',r=>r[1].threadId=null,r=>r[1].id='other',
    r=>r[1].cwd='/other',r=>r[1].importSource.fingerprint='0'.repeat(16),r=>r[2].id='other',
    r=>r[3].data.sourcePath='/other',r=>r.push({type:'session'})]){
    const copy=structuredClone(rows);mutate(copy);assert.throws(()=>importedRows(body(copy),expected))
  }
  assert.throws(()=>importedRows(body(rows).subarray(0,-1),expected))
})
test('receipt exact stages and hashes only, failures never pass',()=>{
  assert.ok(admitted(env));assert.ok(safeReceipt(result,env));assert.ok(validSuccess(result,env))
  for(const mutate of [r=>r.run='124',r=>r.tree='b'.repeat(40),r=>r.pickers=1,r=>r.stops=1,
    r=>r.noPty=false,r=>r.cleaned=false,r=>r.cleanupFailure=true,r=>r.stages=r.stages.slice(0,-1),
    r=>r.digests.boundAfterUpdate=a,r=>r.digests.boundAttachmentAfterCopy=b,
    r=>r.digests.sourceAfter=c,r=>r.digests.copyAttachment=c,r=>r.raw='private',r=>r.failure='unexpected raw'])
    {const copy=structuredClone(result);mutate(copy);assert.ok(!validSuccess(copy,env))}
  for(const key of ['GITHUB_RUN_ATTEMPT','GITHUB_EVENT_NAME','GITHUB_REF','RUNNER_ENVIRONMENT'])
    assert.ok(!admitted({...env,[key]:'bad'}))
  assert.equal(notice(0,1,0),'Imported: 0 · Updated: 0 · Copies created: 1 · Skipped: 0 · Failed: 0')
})
