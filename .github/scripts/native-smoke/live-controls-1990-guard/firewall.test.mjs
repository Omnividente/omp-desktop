// Pure exact-ref/cleanup checks; never call restrict(), PowerShell or a firewall command.
import test from "node:test"
import assert from "node:assert/strict"
import {hosted,finishOwnedCleanup,finishEgress} from "./firewall.mjs"
const good={GITHUB_ACTIONS:"true",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_OS:"Windows",RUNNER_ARCH:"X64",GITHUB_REPOSITORY:"Omnividente/omp-desktop",GITHUB_REF:"refs/heads/dot/proof-live-controls-1990-guard-w4-windows-once",GITHUB_RUN_ATTEMPT:"1"}
test("new one-shot hosted Windows ref only",()=>{
 assert.equal(hosted(good,true),true)
 for(const x of [{GITHUB_REF:"refs/heads/dot/proof-live-controls-1990-guard-once"},{GITHUB_REF:"refs/heads/dot/proof-live-controls-19816-r4-once"},{GITHUB_REF:"refs/heads/main"},{RUNNER_ENVIRONMENT:"self-hosted"},{GITHUB_RUN_ATTEMPT:"2"},{RUNNER_OS:"Linux"},{GITHUB_ACTIONS:"false"},{RUNNER_ARCH:"ARM64"},{GITHUB_REPOSITORY:"foreign/repo"}])assert.equal(hosted({...good,...x},true),false)
 assert.equal(hosted(good,false),false)
})
test("cleanup remains fail-closed on missing/failed host or daemon",async()=>{
 let removals=0;const egress={cleanup(){removals++}},ok=async()=>{},daemon=async r=>{r.remaining=0},bad=async()=>{throw Error("failed")}
 for(const args of [[null,daemon],[bad,daemon],[ok,null],[ok,bad],[ok,async r=>{r.remaining=1}]]){
  const r=await finishOwnedCleanup(...args),z=finishEgress(egress,r);assert.equal(r.status,"incomplete");assert.equal(z.cleanupAttempted,false);assert.equal(z.cleaned,false)
 }
 assert.equal(removals,0);const r=await finishOwnedCleanup(ok,daemon);assert.equal(r.status,"complete");assert.equal(finishEgress(egress,r).cleaned,true);assert.equal(removals,1)
})
