import assert from "node:assert/strict"
import {test} from "node:test"
import {expectedJournal,expectedRecord,expectedIdentity,clipboardReceipt,CODE,NOTE,ID,CREATED,readIndexAssets,validateAssets} from "./bundle-640-fixture.mjs"
test("synthetic journal and canonical note identity; clipboard exact LF or Windows CRLF",()=>{
 const cwd="/owned/workspace",path="/owned/history.jsonl",j=expectedJournal(cwd),rows=j.trimEnd().split("\n").map(JSON.parse)
 assert.equal(rows.length,2);assert.equal(rows[0].cwd,cwd);assert.equal(rows[0].id,ID);assert.equal(rows[1].message.role,"user")
 assert.ok(rows[1].message.content[0].text.includes(CODE))
 assert.deepEqual(JSON.parse(expectedRecord(path,cwd,false)),{version:1,generation:1,notes:[{identity:{filePath:path,id:ID,cwd,createdAt:CREATED,projectKey:cwd},text:NOTE}]})
 assert.equal(expectedIdentity("C:\\Owned\\History.jsonl","C:\\Owned\\Workspace",true).projectKey,"c:/owned/workspace")
 assert.equal(clipboardReceipt(CODE,false).format,"LF")
 assert.equal(clipboardReceipt(CODE.replaceAll("\n","\r\n"),true).format,"CRLF")
 assert.throws(()=>clipboardReceipt(CODE.replaceAll("\n","\r\n"),false));assert.throws(()=>clipboardReceipt(CODE.trim(),true))
})
test("exact generated module/CSS paths; refuse duplicate, missing, remote and traversal assets",()=>{
 const html='<script type="module" crossorigin src="/assets/index-a.js"></script><link rel="modulepreload" crossorigin href="/assets/react-b.js"><link rel="modulepreload" crossorigin href="/assets/xterm-c.js"><link rel="stylesheet" crossorigin href="/assets/index-d.css">'
 const a=readIndexAssets(html);assert.equal(a.length,4);assert.deepEqual(validateAssets(a),a)
 for(const h of [html.replace("xterm-c","wrong"),html+html,html.replace("/assets/react-b.js","https://example.invalid/react-b.js"),html.replace("/assets/react-b.js","/assets/../react-b.js"),html+'<script src="/other.js"></script>'])assert.throws(()=>readIndexAssets(h))
})
