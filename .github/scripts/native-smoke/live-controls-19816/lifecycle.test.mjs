import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {shutdownReceipt,inspectObserverRows} from "./lifecycle.mjs"
const normal={n:1,registrations:1,stopping:true,reloadRequested:false}
test("exact stock .14 emits no reason; .15/.16 require explicit shutdown and unknown versions remain rejected",()=>{
 assert.deepEqual(shutdownReceipt("19.8.14",{type:"session_shutdown"},normal),{type:"shutdown-complete",reason:null,reasonPresent:false})
 for(const version of ["19.8.15","19.8.16"]){
  assert.deepEqual(shutdownReceipt(version,{type:"session_shutdown",reason:"shutdown"},normal),{type:"shutdown-complete",reason:"shutdown",reasonPresent:true})
  assert.throws(()=>shutdownReceipt(version,{type:"session_shutdown"},normal),/shutdown-contract/)
 }
 for(const [version,event,state] of [["19.8.14",{type:"session_shutdown",reason:"shutdown"},normal],["19.8.14",{type:"session_shutdown",reason:undefined},normal],["19.8.17",{type:"session_shutdown"},normal],["19.8.14",{type:"session_shutdown"},{...normal,stopping:false}],["19.8.14",{type:"session_shutdown"},{...normal,n:0}]])assert.throws(()=>shutdownReceipt(version,event,state),/shutdown-contract/)
})
test("reload requires audited explicit reason, genuine recorded reload and registration boundary",()=>{
 const reload={n:1,registrations:2,stopping:false,reloadRequested:true},e={type:"session_shutdown",reason:"reload"}
 for(const v of ["19.8.15","19.8.16"]){assert.deepEqual(shutdownReceipt(v,e,reload),{type:"reload-suspend",reason:"reload",reasonPresent:true});for(const state of [{...reload,stopping:true},{...reload,reloadRequested:false},{...reload,n:2}])assert.throws(()=>shutdownReceipt(v,e,state),/shutdown-contract/)}
 assert.throws(()=>shutdownReceipt("19.8.14",e,reload),/shutdown-contract/)
})
test("actual observer error is explicit bounded failed evidence, never normal lifecycle",()=>{
 const rows=[{seq:1,pid:42,n:1,type:"start"},{seq:2,pid:42,n:1,type:"error",code:"shutdown"}]
 assert.deepEqual(inspectObserverRows(rows,1),{failure:{seq:2,pid:42,registration:1,code:"shutdown"}})
 assert.deepEqual(inspectObserverRows([{seq:1,pid:42,n:0,type:"error",code:"startup"}],1),{failure:{seq:1,pid:42,registration:0,code:"startup"}})
 assert.throws(()=>inspectObserverRows([...rows,{seq:3,pid:42,n:1,type:"error",code:"shutdown"}],1),/observer-error-shape/)
 assert.throws(()=>inspectObserverRows([{...rows[0],seq:2}],1),/observer-sequence/)
 assert.throws(()=>inspectObserverRows([{...rows[1],seq:1,code:"untrusted-content"}],1),/observer-error-shape/)
 assert.deepEqual(inspectObserverRows([rows[0]],1),{failure:null})
})
test("stock observer uses exact tested shutdown receipt contract",()=>{
 assert(readFileSync(new URL("./observer.ts",import.meta.url),"utf8").includes(shutdownReceipt.toString()))
})
