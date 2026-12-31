// Real local filesystem controls; no product, GUI or network. A fresh private
// temporary directory is the only destination. Hosted preflight executes this.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,link,symlink,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readEvidence} from '../evidence.mjs'
test('same-handle bounded regular single-link evidence rejects unsafe aliases',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'omp-evidence-control-'))
 try{
  const path=join(dir,'plain'),linked=join(dir,'hardlink'),symbol=join(dir,'symlink'),big=join(dir,'oversized')
  await writeFile(path,'test',{flag:'wx',mode:0o600})
  assert.deepEqual(readEvidence(path,4),Buffer.from('test'))
  assert.equal(readEvidence(path,3),null)
  await link(path,linked)
  assert.throws(()=>readEvidence(path,4));assert.throws(()=>readEvidence(linked,4))
  if(process.platform!=='win32'){await symlink(path,symbol);assert.throws(()=>readEvidence(symbol,4))}
  await writeFile(big,Buffer.alloc(32),{flag:'wx',mode:0o600});assert.equal(readEvidence(big,16),null)
  assert.throws(()=>readEvidence(dir,16))
 }finally{await rm(dir,{recursive:true})}
})
