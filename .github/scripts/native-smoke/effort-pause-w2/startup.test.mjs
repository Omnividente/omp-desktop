import test from "node:test"
import assert from "node:assert/strict"
import { summarizeRecord, summarizeStartup, startupAdmitted, startupPassed } from "./startup.mjs"
const phaseData=[{phase:'import',version:true,sameAgent:true,sameGateClass:true,sameGate:true,gateInstance:true,pauseBoolean:true},
  {phase:'context',main:true,tui:true,cwd:true,home:true,id:true,file:true},
  {phase:'owner',registrySession:true,notDisposed:true,manager:true,ownerClass:true}]
const rows=pid=>phaseData.map((x,i)=>({pid,seq:i+1,...x}))
const good=(root,owner,depth)=>{
  const {report}=summarizeStartup(rows(owner),root)
  const rec=summarizeRecord({seq:1,pid:owner},0,root,owner)
  return [report,{status:'owned',depth},rec]
}
test('direct owner passes only with actual positive exact ownership',()=>{
 const args=good(101,101,1);assert.ok(startupAdmitted(...args))
 assert.ok(!startupAdmitted(args[0],{status:'query-failed',depth:1},args[2]))
})
test('distinct PID passes only with live same-executable ancestry',()=>{
 const args=good(101,102,2);assert.ok(startupAdmitted(...args))
 for(const ownership of [{status:'owned',depth:1},{status:'runtime-executable',depth:2},{status:'root-parent',depth:2},{status:'owned',depth:13}])assert.ok(!startupAdmitted(args[0],ownership,args[2]))
})
test('real module singleton mismatch and wrong session manager never pass',()=>{
 for(const [i,key] of [[0,'sameGate'],[0,'sameAgent'],[0,'gateInstance'],[0,'pauseBoolean'],[1,'home'],[1,'file'],[2,'manager'],[2,'ownerClass']]){
  const v=rows(101);v[i][key]=false;const {report}=summarizeStartup(v,101)
  assert.ok(!startupPassed(report));assert.ok(!startupAdmitted(report,...good(101,101,1).slice(1)))
 }
})
test('sequence, PID, and observer enum are independent bounded fields',()=>{
 assert.deepEqual(summarizeRecord({seq:2,pid:501,error:'effort'},0,101,101),{seqExpected:1,seqEqual:false,pidValid:true,pidEqual:false,ownerEqual:false,observerError:'effort',reason:'observer-sequence'})
 for(const [row,why] of [[{seq:1,pid:501},'observer-owner-mismatch'],[{seq:1,pid:0},'observer-pid-invalid'],[{seq:1,pid:101,error:'model-identity'},'observer-error']])assert.equal(summarizeRecord(row,0,101,101).reason,why)
 assert.equal(summarizeRecord({seq:1,pid:101,error:'synthetic-secret-path'},0,101,101).observerError,'unknown-observer-error')
})
test('false/malformed startup cannot disclose raw values or acquire permission',()=>{
 assert.throws(()=>summarizeStartup([{...rows(101)[0],private:'test-only-not-allowed'}],101),/startup-record/)
 assert.throws(()=>summarizeStartup([rows(101)[0],rows(102)[1]],101),/startup-record/)
 assert.throws(()=>summarizeStartup([{...rows(101)[0],seq:2}],101),/startup-record/)
 assert.ok(!startupPassed({phases:[{phase:'import'},{phase:'context'},{phase:'owner'}]}))
})
