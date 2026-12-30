#!/usr/bin/env node
// Only the new PID/proc/net namespace. No product, provider or installed OMP.
import assert from "node:assert/strict";
import {constants} from "node:fs";
import {copyFile, chmod, realpath, readlink, readFile, lstat, unlink, stat, readdir} from "node:fs/promises";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {createServer, createConnection} from "node:net";
import {setTimeout as delay} from "node:timers/promises";
import {assertLoopbackNamespace, exactLinuxAbsent, linuxOriginalGone} from "./linux-isolation.mjs";
const stages = ["identity","net-before","absence-before-1","net-before-2","absence-before-2","loopback-tcp",
  "canary-start","live-rejected","deleted-live-rejected","canary-natural-exit",
  "net-after","absence-after","canary-empty","complete"];
const reasons = new Set(["EACCES","EPERM","ENOENT","ESRCH","ETIMEDOUT","EEXIST","EINVAL","ENOSPC",
  "ENOSYS","EOPNOTSUPP","EROFS","EBUSY","ECONNREFUSED","EADDRINUSE","ENETUNREACH",
  "linux-processes-remain","linux-owned-process-remains","linux-namespace","linux-privileges",
  "linux-loopback","linux-route","linux-proc-stat","linux-cleanup-scope","linux-owned-lineage",
  "linux-proc-cap","assertion","other"]);
let at = "identity", completed = [], canary, cli, child, exited, failure = null, ns, canaryEmpty=false;
const phase = (name) => {assert(stages.includes(name)); at=name};
const done = () => completed.push(at);
function reason(e) {
  if (reasons.has(e?.message)) return e.message;
  if (reasons.has(e?.code)) return e.code;
  return e?.name === "AssertionError" ? "assertion" : "other";
}
const check = x => assert(x);
function procStart(s,pid) {
  const pos=s.lastIndexOf(") ");
  check(pos > 0 && s.startsWith(String(pid)+" ("));
  const value=s.slice(pos+2).trim().split(/\s+/)[19];
  check(/^[1-9]\d*$/.test(value));
  return value;
}
async function absentFile(file) {
  try { await lstat(file); assert.fail() }
  catch(e) { if(e.code !== "ENOENT") throw e }
}
async function expectLiveRejection(paths) {
  try {await exactLinuxAbsent(paths,ns)} catch(e) {if(e?.message==="linux-processes-remain")return;throw e}
  assert.fail("live canary was not rejected");
}
async function tcp() {
  const server=createServer(s=>s.end("probe"));
  let socket;
  try {
    await new Promise((ok,fail)=>{
      server.once("error",fail);server.listen({host:"127.0.0.1",port:0,exclusive:true},ok);
    });
    const data=await new Promise((ok,fail)=>{
      let text="";
      socket=createConnection({host:"127.0.0.1",port:server.address().port});
      socket.setTimeout(1500,()=>socket.destroy(Object.assign(Error(),{code:"ETIMEDOUT"})));
      socket.on("data",b=>{text+=b.toString();if(text.length>16)socket.destroy(Error())});
      socket.once("error",fail);socket.once("end",()=>ok(text));
    });
    assert.equal(data,"probe");
  } finally {
    socket?.destroy();await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()));
  }
}
try {
  const [runnerRoot,outerNet,outerPid,token]=process.argv.slice(2);
  check(process.argv.length===6&&process.getuid()>0&&process.getgid()>0);
  check(/^\d+:\d+:\d+:\d+$/.test(token));
  check(/^pid:\[\d+\]$/.test(outerPid));
  const selfPidNs=await readlink("/proc/self/ns/pid");
  check(/^pid:\[\d+\]$/.test(selfPidNs)&&selfPidNs!==outerPid);
  check(await readlink("/proc/self")===String(process.pid));
  const status=await readFile("/proc/self/status","utf8");
  for(const field of ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])check(new RegExp("^"+field+":\\s+0+$","m").test(status));
  check(/^NoNewPrivs:\s+1$/m.test(status)&&/^Groups:\s*$/m.test(status));
  check(await realpath(runnerRoot)===runnerRoot);
  const rr=await lstat(runnerRoot,{bigint:true});
  check(rr.isDirectory()&&!rr.isSymbolicLink()&&rr.uid===BigInt(process.getuid())&&(rr.mode&0o077n)===0n);
  canary=join(runnerRoot,"canary");
  const ft=await lstat(canary,{bigint:true});
  check(ft.isDirectory()&&!ft.isSymbolicLink()&&ft.uid===rr.uid&&ft.gid===rr.gid&&(ft.mode&0o077n)===0n&&await realpath(canary)===canary);
  check([rr.dev,rr.ino,ft.dev,ft.ino].map(String).join(":")===token);
  assert.deepEqual(await readdir(runnerRoot),["canary"]);assert.deepEqual(await readdir(canary),[]);
  cli=join(canary,"omp");
  const exe=join(canary,"omp-desktop"),paths=[exe,cli];
  await absentFile(exe);await absentFile(cli);done();
  phase("net-before");ns=await assertLoopbackNamespace(outerNet);done();
  phase("absence-before-1");check(await exactLinuxAbsent(paths,ns));done();
  phase("net-before-2");check(await assertLoopbackNamespace(outerNet)===ns);done();
  phase("absence-before-2");check(await exactLinuxAbsent(paths,ns));done();
  phase("loopback-tcp");await tcp();done();
  phase("canary-start");await copyFile("/usr/bin/sleep",cli,constants.COPYFILE_EXCL);await chmod(cli,0o700);
  child=spawn(cli,["6"],{env:{PATH:"/usr/bin:/bin"},stdio:"ignore"});
  // Store exactly the original child status, registered before any polling.
  exited=new Promise(resolve=>{
    child.once("error",e=>resolve({error:e}));
    child.once("close",(code,signal)=>resolve({code,signal}));
  });
  const pid=child.pid;check(Number.isSafeInteger(pid)&&pid>1);
  const base="/proc/"+pid;
  let owned=null;
  for(let i=0;i<20;i++){
    try {
      if(await readlink(base+"/exe")===cli){
        const start=procStart(await readFile(base+"/stat","utf8"),pid);
        check((await stat(base)).uid===process.getuid()&&await readlink(base+"/ns/net")===ns);
        check(start===procStart(await readFile(base+"/stat","utf8"),pid));
        owned={pid,start};break;
      }
    } catch(e) {if(e?.code!=="ENOENT"&&e?.code!=="ESRCH")throw e}
    await delay(50);
  }
  check(owned!==null);done();
  phase("live-rejected");await expectLiveRejection(paths);done();
  phase("deleted-live-rejected");await unlink(cli);
  check(await readlink(base+"/exe")===cli+" (deleted)");
  await expectLiveRejection(paths);done();
  phase("canary-natural-exit");
  const exit=await exited;check(!exit.error&&exit.code===0&&exit.signal===null);
  check(await linuxOriginalGone(owned));done();
  phase("net-after");check(await assertLoopbackNamespace(outerNet)===ns);done();
  phase("absence-after");check(await exactLinuxAbsent(paths,ns,[owned]));done();
  phase("canary-empty");await absentFile(cli);await absentFile(exe);
  assert.deepEqual(await readdir(canary),[]);canaryEmpty=true;done();
  phase("complete");done();
} catch(e) {
  failure={stage:at,reason:reason(e)};
  // Never kill or search host processes. The outer supervisor owns bounded
  // teardown. Let the only intentionally spawned sleep exit naturally.
  if(exited)await exited;
  // The runner user removes only the pre-pinned canary subtree AFTER the
  // outer supervisor positively verifies namespace/cgroup teardown.
}
const passed = failure===null&&canaryEmpty&&completed.join("|")===stages.join("|");
console.log(JSON.stringify({status:passed?"passed":"failed",completed,failure,canaryEmpty}));
if(!passed)process.exitCode=1;
