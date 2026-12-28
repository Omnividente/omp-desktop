import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, lstat, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedSynthetic, inventory, verifyDeletion, PROMPT } from './cargo-641-fixture.mjs'
test('owned exact twin and prompt fixture, hardlink omission input, strict existing lease deletion oracle',async()=>{
 const root=await mkdtemp(join(tmpdir(),'omp641-fixture-unit-'))
 try{
  await mkdir(join(root,'workspace'));await mkdir(join(root,'sessions'))
  const f=await seedSynthetic(root),a=JSON.parse((await readFile(f.a,'utf8')).split('\n')[0]),b=JSON.parse((await readFile(f.b,'utf8')).split('\n')[0]);assert.equal(a.title,b.title);assert.notEqual(a.id,b.id);assert.equal(await readFile(join(f.workspace,'.omp','prompts','check','Привет.md'),'utf8'),PROMPT);const linked=await lstat(join(f.workspace,'.omp','prompts','check','ignore.md'),{bigint:true}),outside=await lstat(f.outside,{bigint:true});assert.equal(linked.ino,outside.ino);assert.equal(linked.nlink,2n)
  await writeFile(join(f.sessions,'copy-a.jsonl.omp-desktop.lock'),'');const before=await inventory(f.sessions)
  assert.equal(before.length,7);assert.equal((await inventory(f.sessions,new Set(['copy-a.jsonl.omp-desktop.lock']))).length,6)
  // Model only the expected post-delete inventory; do not delete via helper.
  const after=before.filter(x=>!['copy-a','copy-a.jsonl','copy-a/synthetic-preservation.marker'].includes(x.relative)).map(x=>x.relative==='copy-a.jsonl.omp-desktop.lock'?{...x,mtimeNs:String(BigInt(x.mtimeNs)+1n)}:x)
  assert.equal(verifyDeletion(before,after).ok,true)
  for(const rows of [after.map(x=>x.relative==='copy-b.jsonl'?{...x,sha:'wrong'}:x),after.map(x=>x.relative==='copy-a.jsonl.omp-desktop.lock'?{...x,inode:'other'}:x),after.concat([{relative:'unexpected'}]),before,after.filter(x=>x.relative!=='copy-b.jsonl')])assert.equal(verifyDeletion(before,rows).ok,false)
 }finally{await rm(root,{recursive:true,force:true})}
})
