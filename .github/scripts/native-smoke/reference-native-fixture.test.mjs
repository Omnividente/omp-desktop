import {test} from "node:test"
import assert from "node:assert/strict"
import {ID,TITLE,CREATED,names,ENTRY_COUNT,TARGET,entryId,entryText,pin,pinKey,projectKey,journal,verifyRead,geometryVisible,neutralShelf} from "./reference-native-fixture.mjs"
const A={name:names[0],cwd:"/owned/Alpha",filePath:"/owned/sessions/A.jsonl"},B={name:names[1],cwd:"/owned/Beta",filePath:"/owned/sessions/B.jsonl"}
test("two same session and message IDs never share exact pin identity or content",()=>{
 const a=journal(A).trimEnd().split("\n").map(JSON.parse),b=journal(B).trimEnd().split("\n").map(JSON.parse)
 assert.equal(a.length,ENTRY_COUNT+1);assert.equal(a[0].id,b[0].id);assert.equal(a[0].title,b[0].title);assert.equal(a[1].id,b[1].id);assert.notEqual(a[1].message.content[0].text,b[1].message.content[0].text);assert.notEqual(pinKey(A),pinKey(B));assert.equal(pin(B).entryId,entryId(TARGET))
 const row={cmd:"read_session_transcript",args:{path:B.filePath,expectedIdentity:{id:ID,cwd:B.cwd,createdAt:CREATED}},ok:true,finished:true,result:{session:{filePath:B.filePath,cwd:B.cwd,id:ID,createdAt:CREATED,projectKey:projectKey(B.cwd,false),title:TITLE,source:"omp",hasMessages:true},verified:true,truncated:false,malformed:0,incomplete:false,entries:Array.from({length:ENTRY_COUNT},(_,i)=>({id:entryId(i),bookmarkable:true,dialogue:entryText(B.name,i)}))}}
 assert.equal(verifyRead(row,B,true,false).entryCount,ENTRY_COUNT)
 assert.throws(()=>verifyRead(row,A,true,false));assert.throws(()=>verifyRead({...row,args:{path:B.filePath}},B,true,false));assert.throws(()=>verifyRead({...row,result:{...row.result,verified:false}},B,true,false))
})
test("neutral shelf rejects every hidden identity and actual content; geometry rejects clipping",()=>{
 const valid={count:2,expanded:true,rows:0,readButtons:0,text:"Unavailable pins: 2.",html:"<p>Unavailable pins: 2.</p>"}
 assert.ok(neutralShelf(valid,[A,B]))
 for(const t of [A.cwd,B.filePath,TITLE,ID,names[0],entryId(TARGET),entryText(B.name,TARGET).slice(0,40)])assert.throws(()=>neutralShelf({...valid,html:valid.html+t},[A,B]))
 const g={width:10,height:10,left:10,top:10,right:20,bottom:20,clipLeft:0,clipTop:0,clipRight:30,clipBottom:30}
 assert.ok(geometryVisible(g));assert.ok(!geometryVisible({...g,bottom:31.1}))
})
import {captureProfileOwners,postCloseProfileSafety} from "./reference-native-fixture.mjs"
test("Windows profile identity fails closed if a positive owner PID loses readable creation, path or profile evidence",()=>{
 const root="100",owned={pid:7,start:"101",pathClass:"copied",profileClass:"owned"},owners=captureProfileOwners([owned],root)
 assert.deepEqual(owners,[{pid:7,start:"101"}])
 assert.deepEqual(postCloseProfileSafety(owners,[owned],root),{safe:false,owners:1,exactGone:0,reused:0,active:1})
 for(const x of [{...owned,start:null,pathClass:"unknown",profileClass:"unknown"},{...owned,pathClass:"unknown"},{...owned,profileClass:"unknown"},{...owned,pathClass:"other"}])assert.throws(()=>postCloseProfileSafety(owners,[x],root),/^Error: profile-owned-identity-unresolved$/)
 assert.throws(()=>captureProfileOwners([{...owned,start:null}],root),/^Error: profile-owner-identity-unresolved$/)
 assert.deepEqual(postCloseProfileSafety(owners,[],root),{safe:true,owners:1,exactGone:1,reused:0,active:0})
})
test("Windows profile identity treats PID reuse/new unresolved candidates separately and admits proven older/unrelated rows",()=>{
 const root="100",owners=[{pid:7,start:"101"}],fresh={pid:8,start:"102",pathClass:"unknown",profileClass:"unknown"}
 for(const row of [fresh,{...fresh,start:null},{...fresh,pathClass:"copied",profileClass:"not-mentioned"},{...fresh,pathClass:"potential"},{...fresh,pathClass:"other",profileClass:"owned"},{...fresh,pid:7,start:"103"}])assert.throws(()=>postCloseProfileSafety(owners,[row],root),/^Error: profile-candidate-unresolved$/)
 const older={...fresh,start:"99"},unrelated={pid:9,start:"103",pathClass:"other",profileClass:"unknown"},reuse={...unrelated,pid:7,start:"105"}
 assert.deepEqual(postCloseProfileSafety(owners,[older,unrelated,reuse],root),{safe:true,owners:1,exactGone:1,reused:1,active:0})
 const newOwner={...fresh,pathClass:"copied",profileClass:"owned"}
 assert.deepEqual(postCloseProfileSafety(owners,[newOwner],root),{safe:false,owners:1,exactGone:1,reused:0,active:1})
 assert.deepEqual(postCloseProfileSafety(owners,[{...newOwner,pid:7,start:"103"}],root),{safe:false,owners:1,exactGone:1,reused:1,active:1})
})
