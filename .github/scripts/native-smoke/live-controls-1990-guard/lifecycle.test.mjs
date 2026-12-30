import test from "node:test"
import assert from "node:assert/strict"
import {shutdownReceipt,inspectObserverRows} from "./lifecycle.mjs"
test("exact stock .9 reload and shutdown reason markers",()=>{
 assert.equal(shutdownReceipt("19.9.0",{type:"session_shutdown",reason:"reload"},{n:1,registrations:2,stopping:false,reloadRequested:true}).type,"reload-suspend")
 assert.equal(shutdownReceipt("19.9.0",{type:"session_shutdown",reason:"shutdown"},{n:2,registrations:2,stopping:true,reloadRequested:false}).type,"shutdown-complete")
 assert.throws(()=>shutdownReceipt("19.9.0",{type:"session_shutdown"},{n:2,registrations:2,stopping:true,reloadRequested:false}))
 assert.throws(()=>shutdownReceipt("19.9.1",{type:"session_shutdown",reason:"shutdown"},{n:2,registrations:2,stopping:true,reloadRequested:false}))
})
test("bounded observer failure surfaced",()=>assert.equal(inspectObserverRows([{seq:1,pid:3,n:1,type:"error",code:"yield-input-cap"}],2).failure.code,"yield-input-cap"))
