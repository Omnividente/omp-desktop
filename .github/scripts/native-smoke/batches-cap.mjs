// Run only in the detached disposable product worktree after npm build, before cargo build.
import { readFile,readdir,writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { strict as a } from 'node:assert'
const folder='src-tauri/capabilities/',p=folder+'default.json'
a.equal(execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(),'e92d22bc5d3534bdbfa8805e12e454a61cf2747d')
a.equal(execFileSync('git',['diff','--name-only'],{encoding:'utf8'}),'')
a.deepEqual(await readdir(folder),['default.json'])
const bytes=await readFile(p);a.equal(createHash('sha256').update(bytes).digest('hex'),'103d91e107f6e3cc78b90371e53f24743f33499a72d18f5f36f876454c60dc0d')
const x=JSON.parse(bytes);a.equal(x.permissions.filter(v=>v.startsWith('opener:')).join(),'opener:default')
x.permissions=x.permissions.filter(v=>!v.startsWith('opener:'));await writeFile(p,JSON.stringify(x,null,2)+'\n')
a.deepEqual(JSON.parse(await readFile(p)),x)
