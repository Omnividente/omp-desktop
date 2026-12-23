import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkBuild,netPair,preAction,postAction,outcome,outerResult,HEAD,TREE,CLISHA,HOSTSHA} from './guards.mjs'
import {indexBytes} from './journal.mjs'
const H='a'.repeat(64),W='b'.repeat(40)
const actual={cli:CLISHA,host:HOSTSHA,desktop:H,node:H},job={run:'12',witness:W}
const build={...actual,version:2,sha:HEAD,tree:TREE,...job}
const rec=n=>({through:n,rowSHA256:H})
const good={status:'direct-compatibility-observed',source:HEAD,tree:TREE,cli:CLISHA,desktop:H,engine:'WebKitGTK',version:'2.52.6-1ubuntu1',fixtureProviderConnections:0,freshModel:rec(100),freshEffort:rec(200),finalEffort:rec(300)}
test('sealed build must match exact source, host, run, CLI, node and binary',()=>{
  checkBuild(build,actual,job)
  for(const key of Object.keys(actual))assert.throws(()=>checkBuild(build,{...actual,[key]:'c'.repeat(64)},job))
  for(const key of ['sha','tree','run','witness','version'])assert.throws(()=>checkBuild({...build,[key]:'bad'},actual,job))
})
test('unprivileged compares qualified outer ID to actual inner without /proc/1',()=>{
  netPair('net:[1]','net:[2]');for(const v of ['net:[2]','','x','net:[0]']) assert.throws(()=>netPair(v,'net:[2]'))
})
test('teardown and canary fail both machine result and return path',()=>{
  assert.equal(outcome(true,true,true,0),'direct-compatibility-observed')
  for(const v of [[false,true,true,0],[true,false,true,0],[true,true,false,0],[true,true,true,1]])assert.equal(outcome(...v),'blocked-or-failed')
})
test('outer rejects child nonzero, orphan, cleanup indication, missing observations, stale digest or raw junk',()=>{
  const j=x=>JSON.stringify(x)
  assert.equal(outerResult(j(good),build,0,'true').status,'direct-compatibility-observed')
  for(const [x,rc,c] of [[good,1,'true'],[good,0,'false'],[{...good,cleanup:'failed'},0,'true'],[{...good,finalEffort:rec(100)},0,'true'],[{...good,desktop:'f'.repeat(64)},0,'true'],[{},0,'true']]) assert.equal(outerResult(j(x),build,rc,c).status,'blocked-or-failed')
  assert.equal(outerResult('{}\n{}',build,0,'true').status,'blocked-or-failed')
})
const make=(...rows)=>Buffer.from(rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
const header={type:'session',version:3,id:'a',timestamp:'2026-01-01',cwd:'/owned'}
const model={type:'model_change',id:'m',model:'dot-witness/alpha',role:'temporary'}
const low={type:'thinking_level_change',id:'l',thinkingLevel:'low',configured:'low'}
const med={...low,id:'mid',thinkingLevel:'medium',configured:'medium'}
const b={terminalId:'t',journalId:'a',scope:2,generation:0},t={terminalId:'t',toolApprovalScope:2}
const baseline=make(header,model,low),grown=make(header,model,low,med)
const rm={...t,kind:'modelChange',model:model.model,modelRole:model.role,selectorThrough:make(header,model).length}
const re={...t,kind:'thinkingLevelChange',thinkingLevel:'low',configuredThinkingLevel:'low',selectorThrough:baseline.length}
const r={...re,thinkingLevel:'medium',configuredThinkingLevel:'medium',selectorThrough:grown.length}
test('only low at true pre-action floor and a distinct new medium extension is corroborated',()=>{
  assert.equal(preAction(baseline,baseline,re,rm,b),baseline.length)
  assert.equal(postAction(grown,baseline,r,b).through,grown.length)
})
test('prewritten medium + zero-growth postclick not a valid new action; intervening selectors rejected',()=>{
  assert.throws(()=>preAction(grown,baseline,re,rm,b),/no longer low/)
  assert.throws(()=>postAction(grown,grown,r,b),/no fresh/)
  const future=make(header,model,low,{...med,id:'old'},med)
  assert.throws(()=>postAction(future,baseline,{...r,selectorThrough:future.length},b),/not sole/)
  const mutation=Buffer.from(grown);mutation[10]^=1
  assert.throws(()=>postAction(mutation,baseline,r,b),/no fresh/)
})
