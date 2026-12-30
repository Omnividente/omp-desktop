import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
// Exercise the exact observer function, not an independently reimplemented decoder.
const raw=readFileSync(new URL('./observer.ts',import.meta.url),'utf8')
const a=raw.indexOf(' function inputKind(data){'),b=raw.indexOf('\n function userProof(entries){')
assert(a>=0&&b>a)
const kind=runInNewContext('('+raw.slice(a,b).trim()+')')
test('only stock unmodified Down/Enter key presses count, releases do not',()=>{
 for(const data of ['\x1b[B','\x1bOB','\x1b[1;1B','\x1b[1;1:1B','\x1b[57420u','\x1b[57420;1u','\x1b[57420;1:1u'])assert.equal(kind(data),'down')
 for(const data of ['\r','\n','\r\n','\x1b[13u','\x1b[13;1u','\x1b[13;1:1u'])assert.equal(kind(data),'enter')
 for(const data of ['\x1b[57420;1:3u','\x1b[13;1:3u','\x1b[1;1:3B'])assert.equal(kind(data),'release')
 for(const data of ['\x1b[I','\x1b[O'])assert.equal(kind(data),'focus')
})
test('modified/repeated/composite/unknown input cannot be credited as the answer',()=>{
 for(const data of ['\x1b[A','\x1b[1;2B','\x1b[57420;2u','\x1b[57420;1:2u','\x1b[13;1:2u','\x1b[13;5u','\r\x1b[B','\x1b[200~Green\x1b[201~','Green','\0',''])assert.equal(kind(data),'other')
})

// The runner's actual predicate (same prior admitted session, never display labels).
const runner=readFileSync(new URL('./run.mjs',import.meta.url),'utf8')
const sameLine=runner.split('\n').filter(l=>l.startsWith('const same='))
assert.equal(sameLine.length,1)
const same=runInNewContext('('+sameLine[0].slice('const same='.length)+')')
test('actual runner same binding: exact original PID, session id and path',()=>{
 const a={pid:11,id:'fixture-id',path:'/owned/a.jsonl'}
 assert(same(a,{...a}));for(const delta of [{pid:12},{id:'other'},{path:'/owned/b.jsonl'}])assert.equal(same(a,{...a,...delta}),false)
 assert(runner.includes('r=>same(r,old)&&r.editor===text'))
})
