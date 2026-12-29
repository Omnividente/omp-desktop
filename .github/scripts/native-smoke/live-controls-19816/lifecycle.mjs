// Exact stock audited shutdown event shapes. No unknown runtime or missing
// .15/.16 reason relaxation; marker and registration guard normal completion.
function shutdownReceipt(version,event,{n,registrations,stopping,reloadRequested}){
 if(!["19.8.14","19.8.15","19.8.16"].includes(version)||event?.type!=="session_shutdown")throw Error("shutdown-contract")
 const legacy=version==="19.8.14",present=Object.hasOwn(event,"reason")
 if(!legacy&&present&&event.reason==="reload"&&n<registrations&&stopping===false&&reloadRequested===true)return {type:"reload-suspend",reason:"reload",reasonPresent:true}
 if(stopping===true&&n===registrations&&(legacy?!present&&event.reason===undefined:present&&event.reason==="shutdown"))return {type:"shutdown-complete",reason:legacy?null:"shutdown",reasonPresent:!legacy}
 throw Error("shutdown-contract")
}

export {shutdownReceipt}
const types=new Set(["start","state","reload-command","reload-suspend","human-input","stop-requested","shutdown-complete","error"])
const errors=new Set(["startup","observer-read","unexpected-input","unexpected-work","shutdown"])
export function inspectObserverRows(rows,registrations){
 if(!Array.isArray(rows)||rows.length>180||!rows.every((r,i)=>r&&r.seq===i+1&&Number.isSafeInteger(r.pid)&&r.pid>0&&Number.isSafeInteger(r.n)&&r.n>=(r.type==="error"?0:1)&&r.n<=registrations&&types.has(r.type)))throw Error("observer-sequence")
 const failed=rows.filter(r=>r.type==="error")
 if(!failed.length)return {failure:null}
 if(failed.length!==1||!errors.has(failed[0].code))throw Error("observer-error-shape")
 const r=failed[0]
 return {failure:{seq:r.seq,pid:r.pid,registration:r.n,code:r.code}}
}
