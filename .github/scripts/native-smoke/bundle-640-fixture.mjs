import assert from "node:assert/strict"
import {createHash} from "node:crypto"
export const TITLE="Native bundle smoke history",ID="019b2467-5e00-7000-8000-000000000640",CREATED="2026-12-01T08:30:00Z"
export const NOTE="Verify bundle Привет 世界"
export const STORAGE_KEY="omp-desktop:session-next-steps-v1"
export const HEADING="Native bundle acceptance"
export const CODE='  const label = "Привет, 世界";  \n\n\tconsole.log(label);\n  // café → λ\n'
export const HTML='<img src="https://example.invalid/evil" onerror="window.ompMarkedHostileProbe=1">'
export const SOURCE="## "+HEADING+"\n\n**Compiled reader**\n\n"+String.fromCharCode(96).repeat(3)+"text\n"+CODE+String.fromCharCode(96).repeat(3)+"\n\nBalanced https://example.invalid/path(a(b)c).\n\n"+HTML+'\n\n![caption](https://example.invalid/image) [unsafe](javascript:alert(1)) [data](data:text/html;base64,QQ==)\n'
export const LINKS=[["https://example.invalid/path(a(b)c)","https://example.invalid/path(a(b)c)",false],["caption","https://example.invalid/image",true]]
export const sha=b=>createHash("sha256").update(b).digest("hex")
export const expectedJournal=cwd=>[
 {type:"session",version:3,id:ID,timestamp:CREATED,cwd,title:TITLE,titleSource:"user"},
 {type:"message",id:"a6400001",parentId:null,timestamp:CREATED,message:{role:"user",content:[{type:"text",text:SOURCE}],timestamp:Date.parse(CREATED)}}
].map(x=>JSON.stringify(x)).join("\n")+"\n"
export function expectedIdentity(path,cwd,win){
 const normalized=cwd.replaceAll("\\","/").replace(/\/$/,"")
 return {filePath:path,id:ID,cwd,createdAt:CREATED,projectKey:win?normalized.toLowerCase():normalized}
}
export const expectedRecord=(path,cwd,win)=>JSON.stringify({version:1,generation:1,notes:[{identity:expectedIdentity(path,cwd,win),text:NOTE}]})
export function clipboardReceipt(raw,win){
 const expected=raw===CODE?"LF":win&&raw===CODE.replaceAll("\n","\r\n")?"CRLF":null
 assert.ok(expected,"exact clipboard body")
 return {format:expected,digest:sha(CODE),actualDigest:sha(raw),bytes:Buffer.byteLength(CODE),actualBytes:Buffer.byteLength(raw)}
}
const assetPattern=/^\/assets\/([A-Za-z0-9._-]{1,120}\.(?:js|css))$/
export function validateAssets(entries){
 assert.ok(Array.isArray(entries)&&entries.length>=4&&entries.length<=20,"bounded bundle entry count")
 for(const e of entries){
  assert.deepEqual(Object.keys(e).sort(),["kind","path"]);assert.ok(["module","modulepreload","stylesheet"].includes(e.kind))
  assert.match(e.path,assetPattern);assert.ok(e.path.endsWith(e.kind==="stylesheet"?".css":".js"))
 }
 const paths=entries.map(e=>e.path);assert.equal(new Set(paths).size,paths.length)
 assert.equal(entries.filter(e=>e.kind==="module"&&/^\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(e.path)).length,1)
 assert.equal(entries.filter(e=>e.kind==="module").length,1)
 assert.equal(entries.filter(e=>e.kind==="modulepreload"&&/^\/assets\/react-[A-Za-z0-9_-]+\.js$/.test(e.path)).length,1)
 assert.equal(entries.filter(e=>e.kind==="modulepreload"&&/^\/assets\/xterm-[A-Za-z0-9_-]+\.js$/.test(e.path)).length,1)
 assert.equal(entries.filter(e=>e.kind==="stylesheet"&&/^\/assets\/index-[A-Za-z0-9_-]+\.css$/.test(e.path)).length,1)
 return [...entries].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
}
// Vite generated index, not arbitrary HTML; explicitly admit only its module
// and link output. Browser observations independently enumerate the actual DOM.
export function readIndexAssets(html){
 assert.ok(typeof html==="string"&&html.length<=65536)
 const entries=[]
 for(const m of html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g))entries.push({kind:"module",path:m[1]})
 for(const m of html.matchAll(/<link\b[^>]*\brel="(modulepreload|stylesheet)"[^>]*\bhref="([^"]+)"[^>]*>/g))entries.push({kind:m[1],path:m[2]})
 assert.equal((html.match(/<script\b/g)||[]).length,entries.filter(e=>e.kind==="module").length)
 return validateAssets(entries)
}
