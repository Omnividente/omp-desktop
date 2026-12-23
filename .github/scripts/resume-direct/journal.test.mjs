import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indexBytes, corroborate, assertPreserved, assertFork } from './journal.mjs'
const hdr = {type:'session',version:3,id:'a',timestamp:'2026-01-01T00:00:00Z',cwd:'/owned'}
const msg = {type:'message',id:'u',parentId:null,message:{role:'user',content:'Фикстура'}}
const model = {type:'model_change',id:'m',parentId:'u',model:'dot-witness/beta',role:'temporary'}
const effort = {type:'thinking_level_change',id:'e',parentId:'m',thinkingLevel:'high',configured:'high'}
const make = (...rows) => Buffer.from(rows.map(v => JSON.stringify(v)).join('\n')+'\n')
const old = indexBytes(make(hdr,msg))
const full = indexBytes(make(hdr,msg,model,effort))
const b = {scope:2,generation:0,journalId:'a',terminalId:'term-A',after:old.end}
const rm = {kind:'modelChange',terminalId:b.terminalId,toolApprovalScope:2,model:model.model,modelRole:model.role,selectorThrough:full.rows[2].end}
const re = {kind:'thinkingLevelChange',terminalId:b.terminalId,toolApprovalScope:2,thinkingLevel:'high',configuredThinkingLevel:'high',selectorThrough:full.end}
test('real UTF-8 byte ends, not characters: model then effort', () => {
  assert.equal(corroborate(full,rm,b).through,full.rows[2].end)
  assert.equal(corroborate(full,re,{...b,after:rm.selectorThrough}).through,full.end)
  assertPreserved(old,full)
})
test('archive/fork baseline cannot attest fresh row', () => assert.throws(() => corroborate(full,rm,{...b,after:full.end}), /unbound/))
test('wrong scope, terminal, generation or journal fail', () => {
  for (const patch of [{scope:8},{generation:1},{journalId:'b'},{terminalId:'other'}])
    assert.throws(() => corroborate(full,rm,{...b,...patch}), /unbound/)
})
test('incorrect offset and cross-type receipt fail', () => {
  assert.throws(() => corroborate(full,{...rm,selectorThrough:rm.selectorThrough-1},b), /boundary/)
  assert.throws(() => corroborate(full,{...rm,selectorThrough:full.end},b), /model-row/)
})
test('inaccurate configured level and stale role fail', () => {
  assert.throws(() => corroborate(full,{...re,configuredThinkingLevel:'low'},b), /effort-row/)
  assert.throws(() => corroborate(full,{...rm,modelRole:'default'},b), /model-row/)
})
test('fork identity, original messages including bytes; no extra inference turn', () => {
  const child = {...hdr,id:'b',parentSession:'a',forkTrigger:'fork'}
  assertFork(old,indexBytes(make(child,msg,model)))
  assert.throws(() => assertFork(old,indexBytes(make({...child,parentSession:'other'},msg))), /not-our-fork/)
  assert.throws(() => assertFork(old,indexBytes(make(child,{...msg,message:{role:'user',content:'changed'}}))), /history/)
  assert.throws(() => assertPreserved(old,indexBytes(make(hdr,msg,{...msg,id:'w'}))), /history/)
})
test('ambiguous journal or incomplete row fails closed', () => {
  assert.throws(() => indexBytes(make(hdr,msg,msg)), /duplicate/)
  assert.throws(() => indexBytes(make(hdr,msg).subarray(0,-1)), /complete/)
  assert.throws(() => indexBytes(make(hdr,hdr)), /header/)
})
