import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fixtureCases, seedFixtures, inventory, deletionInventory, LIMIT, LEASE_SUFFIX } from './deletion-web-fixture.mjs'

function decodeFixture(display) {
  assert.equal(display[0],'"');assert.equal(display.at(-1),'"')
  return display.slice(1,-1).replace(/\\(?:\\|"|u\{([a-f0-9]+)\})/gu,(all,h)=>h?String.fromCodePoint(parseInt(h,16)):all.slice(1))
}

for(const [platform,root,windows] of [
  ['Windows','D:\\a\\_temp\\d2-AbCdEf',true],
  ['Linux','/home/runner/work/_temp/d2-abcdef',false],
]){
  test(platform+' 1024 displayed units use bounded actual paths and reversible escapes',()=>{
    const f=fixtureCases(root,windows), [target,regular,sibling]=f.cases
    assert.equal(target.display.length,LIMIT)
    assert.equal(decodeFixture(target.display),target.file)
    assert.ok(target.file.length<240)
    assert.ok(target.file.length+LEASE_SUFFIX.length<260)
    assert.match(target.display,/\\u\{202e\}/)
    assert.match(target.display,/\\u\{200b\}/)
    if(!windows)assert.match(target.display,/\\u\{000a\}/)
    assert.equal(regular.file.length,220)
    assert.equal(regular.display,regular.file)
    assert.notEqual(sibling.file,target.file)
    assert.equal(sibling.file.replace(/\\/g,'/'),target.file.replace(/\\/g,'/').replace(/[\u200b\u202e\n]/gu,''))
    assert.deepEqual(f.cases.map(c=>c.marker), ['2 days ago','4 days ago','6 days ago'])
  })
}

test('normal names cannot turn the independent escaped oracle into a fake identity',()=>{
  assert.throws(()=>fixtureCases('/tmp/fake\u202e-root',false),/fixture-root/)
  assert.throws(()=>fixtureCases('/tmp/'+'a'.repeat(240),false),/fixture-root|fixture-budget/)
})

test('inventory strictly permits the exact removed synthetic history/artifact and empty lease, no sibling change',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'d2-fixture-test-'))
  try{
    const fixture=await seedFixtures(root,process.platform==='win32')
    const original=await inventory(fixture.sessionRoot), work=await inventory(fixture.workspace)
    assert.equal(original.filter(row=>row.kind==='file').length,6)
    const target=fixture.cases[0]
    assert.equal(deletionInventory(original,original,target).ok,false)
    // This is a local oracle canary on generated temp files, not a product test.
    await rm(target.file)
    await rm(target.artifact,{recursive:true})
    await writeFile(target.file+LEASE_SUFFIX,'',{flag:'wx'})
    const after=await inventory(fixture.sessionRoot)
    assert.deepEqual(deletionInventory(original,after,target),{targetGone:true,artifactsGone:true,oneCleanLease:true,exactSurvivors:true,ok:true})
    assert.deepEqual(await inventory(fixture.workspace),work)
    const altered=after.map(row=>row.relative===fixture.cases[1].relative?{...row,sha:'bad'}:row)
    assert.equal(deletionInventory(original,altered,target).ok,false)
    const unknown=[...after,{relative:'unrelated',kind:'file',bytes:'0'}]
    assert.equal(deletionInventory(original,unknown,target).ok,false)
    const dirtyLease=after.map(row=>row.relative===target.relative+LEASE_SUFFIX?{...row,bytes:'3'}:row)
    assert.equal(deletionInventory(original,dirtyLease,target).ok,false)
    assert.equal(deletionInventory(original,after.filter(row=>row.relative!==target.relative+LEASE_SUFFIX),target).ok,false)
  }finally{await rm(root,{recursive:true,force:true})}
})
