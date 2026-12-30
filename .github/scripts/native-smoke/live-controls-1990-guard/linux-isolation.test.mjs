import test from "node:test"
import assert from "node:assert/strict"
import {validateNamespace,exactLinuxAbsent,linuxOriginalGone} from "./linux-isolation.mjs"
const good=()=>({outer:"net:[12]",current:"net:[13]",uid:1001,status:"CapEff:\t0000000000000000\nNoNewPrivs:\t1\n",links:[{ifname:"lo",flags:["LOOPBACK","UP"]}],inet:[{dst:"127.0.0.0/8",dev:"lo"}],inet6:[{dst:"::1",dev:"lo"}]})
test("exact new namespace, dropped privileges, loopback-only admits",()=>assert.equal(validateNamespace(good()),"net:[13]"))
test("reject same namespace, root/capability, non-loopback and default routes",()=>{
 for(const delta of [{current:"net:[12]"},{uid:0},{status:"CapEff:\t0000000000000001\nNoNewPrivs:\t1"},{status:"CapEff:\t0\nNoNewPrivs:\t0"},{links:[...good().links,{ifname:"eth0",flags:["UP"]}]},{inet:[{dst:"default",dev:"eth0",gateway:"10.0.0.1"}]},{inet6:[{dst:"default",dev:"lo"}]}])assert.throws(()=>validateNamespace({...good(),...delta}))
})

const uid=1001,ns="net:[13]",exe="/owned/omp-desktop",cli="/owned/omp",paths=[exe,cli]
const eno=()=>Object.assign(Error("gone"),{code:"ENOENT"}), denied=()=>Object.assign(Error("denied"),{code:"EACCES"})
const row=(pid,state="S",start="100")=>`${pid} (owned test) ${[state,"1",...Array(17).fill("0"),start].join(" ")}`
function fixture(rows){
 const entry=p=>rows[p.split("/")[2]]
 return {readdir:async()=>Object.keys(rows),stat:async p=>{const x=entry(p);if(!x||x.gone)throw eno();return {uid:x.uid??uid}},
  readlink:async p=>{const x=entry(p);if(!x||x.gone)throw eno();if(p.endsWith("/ns/net")){if(x.nsMissing)throw eno();return x.ns??ns}if(x.denied)throw denied();if(x.missing)throw eno();return x.exe??"/usr/bin/node"},
  readFile:async p=>{const x=entry(p);if(!x||x.gone||x.statGone)throw eno();return row(Number(p.split("/")[2]),x.state??"S",x.start??"100")}}
}
test("same-namespace deleted/missing-live/permission denied executables do not prove absence",async()=>{
 for(const a of [{exe},{exe:cli+" (deleted)"},{exe:exe+" (deleted)"},{missing:true},{nsMissing:true},{denied:true}])await assert.rejects(exactLinuxAbsent(paths,ns,[],fixture({10:a}),uid))
})
test("gone or exited unknown rows can be excluded only with bounded stat proof; other namespace and uid excluded",async()=>{
 for(const a of [{gone:true},{missing:true,statGone:true},...['Z','X','x'].map(state=>({missing:true,state}))])assert.equal(await exactLinuxAbsent(paths,ns,[],fixture({10:a}),uid),true)
 assert.equal(await exactLinuxAbsent(paths,ns,[],fixture({10:{uid:2,exe},11:{ns:'net:[99]',exe},12:{exe:'/usr/bin/node'}}),uid),true)
})
test("original actor/desktop PID-start remains authoritative, even if namespace or executable changed",async()=>{
 const owned=[{pid:10,start:"100"},{pid:11,start:"101"}];
 const live=fixture({10:{start:"100",ns:'net:[99]'},11:{start:"101",missing:true,state:'Z'}})
 assert.equal(await linuxOriginalGone(owned[0],live),false);assert.equal(await linuxOriginalGone(owned[1],live),false)
 await assert.rejects(exactLinuxAbsent(paths,ns,owned,live,uid),/linux-owned-process-remains/)
 const clean=fixture({10:{start:"102",ns:'net:[99]'},11:{gone:true}})
 assert.equal(await linuxOriginalGone(owned[0],clean),true);assert.equal(await linuxOriginalGone(owned[1],clean),true)
 assert.equal(await exactLinuxAbsent(paths,ns,owned,clean,uid),true)
})
