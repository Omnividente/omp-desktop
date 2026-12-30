// Exact stock 19.9.0 lifecycle observer shape only. This is not a product reload admission.
function shutdownReceipt(version,event,{n,registrations,stopping,reloadRequested}){
 if(version!=="19.9.0"||event?.type!=="session_shutdown")throw Error("shutdown-contract")
 const present=Object.hasOwn(event,"reason")
 if(present&&event.reason==="reload"&&n<registrations&&stopping===false&&reloadRequested===true)return {type:"reload-suspend",reason:"reload",reasonPresent:true}
 if(stopping===true&&n===registrations&&present&&event.reason==="shutdown")return {type:"shutdown-complete",reason:"shutdown",reasonPresent:true}
 throw Error("shutdown-contract")
}

export {shutdownReceipt}
const types=new Set(["start","state","reload-command","reload-suspend","human-input","stop-requested","shutdown-complete","error"])
const errors=new Set(["startup","observer-read","unexpected-input","unexpected-work","shutdown","yield-input-cap"])
export function inspectObserverRows(rows,registrations){
 if(!Array.isArray(rows)||rows.length>180||!rows.every((r,i)=>r&&r.seq===i+1&&Number.isSafeInteger(r.pid)&&r.pid>0&&Number.isSafeInteger(r.n)&&r.n>=(r.type==="error"?0:1)&&r.n<=registrations&&types.has(r.type)))throw Error("observer-sequence")
 const failed=rows.filter(r=>r.type==="error")
 if(!failed.length)return {failure:null}
 if(failed.length!==1||!errors.has(failed[0].code))throw Error("observer-error-shape")
 const r=failed[0]
 return {failure:{seq:r.seq,pid:r.pid,registration:r.n,code:r.code}}
}
