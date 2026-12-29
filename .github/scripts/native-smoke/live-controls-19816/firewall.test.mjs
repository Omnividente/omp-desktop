// Pure orchestration tests only: no PowerShell, Win32, firewall changes or stock launch.
import test from "node:test"
import assert from "node:assert/strict"
import {finishOwnedCleanup,finishEgress} from "./firewall.mjs"

const stopped=async()=>{},drained=async r=>{r.remaining=0},fail=async()=>{throw Error("synthetic")}
const retained={cleanupStatus:"retained-owned-cleanup-incomplete",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}
test("failed host stop, missing host, missing daemon proof and failed drain retain every block",async()=>{
  for(const [host,daemon,stage] of [[fail,drained,"host"],[null,drained,"host-unverified"],[stopped,null,"daemon-unverified"],[stopped,fail,"daemon"],[stopped,async r=>{r.remaining=1},"daemon-unverified"]]){
    let attempted=0
    const receipt=await finishOwnedCleanup(host,daemon)
    assert.equal(receipt.status,"incomplete");assert.equal(receipt.failureStage,stage)
    assert.deepEqual(finishEgress({cleanup(){attempted++}},receipt),retained)
    assert.equal(attempted,0,"no rule removal or process-probe shortcut")
  }
})
test("host and daemon completion must both be explicit and remaining must be zero",()=>{
  for(const receipt of [null,{}, {status:"incomplete",hostStopped:true,daemonClean:true,remaining:0},{status:"complete",hostStopped:false,daemonClean:true,remaining:0},{status:"complete",hostStopped:true,daemonClean:false,remaining:0},{status:"complete",hostStopped:true,daemonClean:true,remaining:1},{status:"complete",hostStopped:true,daemonClean:true,remaining:0},{status:"complete",hostStopped:true,daemonClean:true,remaining:0,failureStage:"host"}]){
    let attempted=0;assert.deepEqual(finishEgress({cleanup(){attempted++}},receipt),retained);assert.equal(attempted,0)
  }
})
test("verified whole owned cleanup may remove blocks only through exact-absence cleanup",async()=>{
  const receipt=await finishOwnedCleanup(stopped,drained)
  assert.deepEqual(receipt,{remaining:0,status:"complete",hostStopped:true,daemonClean:true,failureStage:null})
  let attempted=0
  assert.deepEqual(finishEgress({cleanup(){attempted++}},receipt),{cleanupStatus:"removed",cleanupAttempted:true,cleaned:true,finalProcessesAbsent:true})
  assert.equal(attempted,1)
  assert.deepEqual(finishEgress({cleanup(){attempted++;throw Error("exact process absence uncertain")}},receipt),{cleanupStatus:"removal-unverified",cleanupAttempted:true,cleaned:false,finalProcessesAbsent:false,cleanupFailed:true})
  assert.equal(attempted,2)
})
