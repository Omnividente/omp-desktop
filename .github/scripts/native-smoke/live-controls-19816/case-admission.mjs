// Independent native cases may continue after a failed GUI assertion only if
// the previous isolated case conclusively closed and removed its own rules.
export const source="781682f1a7638d3fefbd47f6ba9877fec3962d06",tree="dde4ea5ffc8add97f1aa1123423ac00c58882c2b"
export const branch="refs/heads/dot/proof-live-controls-19816-r4-once"
export const coreSha="03bf6cf30638525e944dd9e2357371b7ad3cec830ef5ee6206bcb93ef52dd210",registrationSha="c2dbbb74f610021a2142ca60fe725dce999daf55508a45706484f87115cfd4d0"
export const caseOrder=Object.freeze(["narrow16","explicit16","reload15","legacyExit"])
const stock=Object.freeze({narrow16:["19.8.16","b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",501815505],explicit16:["19.8.16","b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",501815505],reload15:["19.8.15","4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723",499746911],legacyExit:["19.8.14","39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872",495641735]})
const hex=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s)
export function verdict(name,child,r,identity,desktop){
 const stop=reason=>({safe:false,passed:false,reason})
 if(!Object.hasOwn(stock,name)||child.error||child.signal!==null||!Number.isInteger(child.status)||child.status<0||child.status>255)return stop("process-unverified")
 if(!r||r.case!==name||r.source!==source||r.tree!==tree||r.witness!==identity.witness||r.run!==identity.run||r.attempt!=="1"||r.os!=="Windows"||r.coreSha!==coreSha||r.registrationSha!==registrationSha||!hex(r.desktop)||desktop&&r.desktop!==desktop)return stop("receipt-identity")
 const [version,sha,release]=stock[name]
 if(r.runtimeVersion!==version||r.runtimeSha!==sha||r.releaseId!==release)return stop("runtime-identity")
 if((child.status===0&&r.status!=="passed")||(child.status!==0&&r.status!=="failed"))return stop("receipt-status")
 const c=r.cleanup,e=r.egress,f=r.finalIsolation,k=r.windowsKnownFolders
 if(c?.status!=="complete"||c.hostStopped!==true||c.daemonClean!==true||c.remaining!==0||c.failureStage!==null||
    e?.effectivePolicy!==true||e.reverified!==true||e.initialProcessesAbsent!==true||e.finalProcessesAbsent!==true||e.cleaned!==true||e.cleanupStatus!=="removed"||e.cleanupAttempted!==true||e.externalProbe!==false||e.cleanupFailed===true||
    f?.ordinaryProtectedPathsAbsent!==true||f.providerClosed!==true||k?.accepted!==true||k.ordinaryProtectedPathsAbsent!==true)return stop("containment-unverified")
 return {safe:true,passed:r.status==="passed",reason:r.status==="passed"?"case-passed":"case-failed-contained"}
}

export async function collectCases(execute,identity,onOutcome=()=>{}){
 let desktop,allPassed=true,completed=0
 const outcomes=[]
 for(const name of caseOrder){
  let r,v
  try{const receipt=await execute(name);r=receipt.r;v=verdict(name,receipt.child,r,identity,desktop)}
  catch{v={safe:false,passed:false,reason:"case-execution-unverified"}}
  outcomes.push({name,...v});onOutcome(name,v)
  if(!v.safe){allPassed=false;break}
  desktop??=r.desktop;completed++
  if(!v.passed)allPassed=false
 }
 return {outcomes,completed,passed:allPassed&&completed===caseOrder.length}
}
