export const expected=[["start",1,1],["ready",1,1],["draft",1,1],["command",1,1],["suspended",1,2],["start",2,3],["ready",2,3],["draft",2,3],["command",2,3],["suspended",2,4],["start",3,5],["ready",3,5],["stopping",3,5],["closed",3,6]]
export const negative=["core-import","wrong-context","owner-or-version","core-phase","core-owner","core-identity","stale-current","fresh-current","bind-error","fence-lost","binding-lost","poll-error","unexpected-input","unexpected-work","shutdown-state","close-state","shutdown-error"]
export function validateRows(rows,owner,complete=false){
  if(rows.length>expected.length||complete&&rows.length!==expected.length)throw Error("record-length")
  for(const [i,r] of rows.entries()){
    if(!r||Object.keys(r).sort().join()!=="epoch,n,pid,type"||!Number.isSafeInteger(r.pid)||r.pid<1||r.pid>0xffffffff)throw Error("record-shape")
    if(r.pid!==rows[0].pid||owner!=null&&r.pid!==owner)throw Error("record-owner")
    if(negative.includes(r.type))throw Error(r.type)
    if(expected[i].some((v,j)=>v!==[r.type,r.n,r.epoch][j]))throw Error("record-order")
  }
}
