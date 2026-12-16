// Refuse any app delta; the proof lives only in the checkout, never the build tree.
import {execFileSync} from "node:child_process"
import {readFileSync,readdirSync,lstatSync,realpathSync} from "node:fs"
import {createHash} from "node:crypto"
import {isAbsolute,join,relative} from "node:path"
import {strict as assert} from "node:assert"
assert.equal(typeof import.meta.main,"boolean","Node 22.22.2 expected")

export const base="75a734a2b41b06fa4285b868795459386a96d1cc"
export const before="779a53c06006fb495f90ba00b34be0b9bb828a27"
export const head="a3eb4655dca24b98e55cfa81eee55bbfa3d3342e"
export const tree="82e24d826b8fd9aa2be9299ca059720f9d6f93dd"
export const previous="36adc5ea81fb5599a6d3881af70ac9dd5cd8233d"
export const previousTree="072ad1831e179dcc85251214cff9408cfa662244"
export const earlierProof="c82ba9cd3d5b628cd328ec9cfd072bd42aa9a0a0"
export const earlierTree="fa735c69505147aa7c011bdc794269935da5e784"
export const changes=["M\t.github/dist538/gate.mjs","M\t.github/dist538/host.mjs",
  "M\t.github/dist538/smoke.mjs","A\t.github/dist538/windows-env.ps1","M\t.github/workflows/native-dist-538.yml"]
export const dist={
 "index.html":"bbd021b4f2088ad5c7327495881ba12ee5796e6080c3476ce94aa472e26f4d5e",
 "assets/index-CRU9Em-2.js":"00df676b236b2db7e4deda3c941c4e2c90181971f4f7bac036ac1540d2e30739",
 "assets/index-DCNFgWMB.css":"ddafae70892227785521ea78562d490854f8ee8cd0a179742d00dbaefd411532",
 "assets/react-0e0hxsjG.js":"93f64fdcb658fd596d5cb50ac699e0f9f01de7b18bdfa5d9ad5631666d32dfcc",
 "assets/rolldown-runtime-Dl_DZoUm.js":"7a1c0346b11423c38dcbc809c9d58e8fe4ec9729b5485a68ba43b83bcbff0a89",
 "assets/xterm-BrP-ENHg.css":"0e5386f16cb4be78a2fe911e014a810da76ea2db47d8c8b2a966516b2fd5270b",
 "assets/xterm-Fum3ZgC0.js":"d8f8037129e3ffb74a9d096ea527ea2617652373f425412abe7f287d382dae95",
}
export const files=["gate.mjs","host.mjs","receiver.cs","receiver.py","smoke.mjs","windows-env.ps1"].map(x=>".github/dist538/"+x)
files.push(".github/workflows/native-dist-538.yml")
const git=(...args)=>execFileSync("git",args,{encoding:"utf8"}).trimEnd()
export const digest=p=>createHash("sha256").update(readFileSync(p)).digest("hex")
export function admit(e,repo){
  assert.equal(e.GITHUB_REPOSITORY,"Omnividente/omp-desktop")
  assert.equal(e.GITHUB_ACTIONS,"true")
  assert.equal(e.RUNNER_ENVIRONMENT,"github-hosted")
  assert.equal(e.GITHUB_REF,"refs/heads/dot/proof-dist-538")
  assert.equal(e.GITHUB_EVENT_NAME,"push")
  assert.equal(e.RUNNER_OS,"Windows")
  assert.equal(e.GITHUB_SHA,repo("rev-parse","HEAD"))
  assert.equal(repo("show","-s","--format=%P","HEAD"),previous)
  assert.equal(repo("rev-parse",previous+"^{tree}"),previousTree)
  assert.equal(repo("show","-s","--format=%P",previous),earlierProof)
  assert.equal(repo("rev-parse",earlierProof+"^{tree}"),earlierTree)
  assert.equal(repo("show","-s","--format=%P",earlierProof),head)
  assert.deepEqual(repo("diff","--name-status","--no-renames",previous,"HEAD").split(/\r?\n/),
    changes)
  assert.deepEqual(repo("diff","--name-only",head,"HEAD").split(/\r?\n/),files)
}
export function checkSource(app,repo=git){
  assert.equal(repo("show","-s","--format=%P",head),base)
  assert.equal(repo("rev-parse",base+"^{tree}"),before)
  assert.equal(repo("rev-parse",head+"^{tree}"),tree)
  assert.deepEqual(repo("diff","--name-only",base,head).split(/\r?\n/),["package-lock.json","package.json"])
  const source=repo("ls-tree","-r","-z",head).split("\0").filter(Boolean)
  assert.equal(source.length,574)
  for(const entry of source){
    const [,id,name]=/^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(entry)??[]
    assert.ok(id&&name,"non-regular source")
    const p=join(app,name)
    assert.ok(lstatSync(p).isFile(),"source type mismatch")
    const b=readFileSync(p)
    assert.equal(createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex"),id,name)
  }
}
export function checkDist(app){
  const dir=join(app,"dist")
  assert.ok(lstatSync(dir).isDirectory()&&lstatSync(join(dir,"assets")).isDirectory())
  assert.deepEqual(readdirSync(dir).sort(),["assets","index.html"])
  assert.deepEqual(readdirSync(join(dir,"assets")).sort(),Object.keys(dist).slice(1).map(s=>s.slice(7)).sort())
  for(const [name,sha] of Object.entries(dist)){
    const p=join(dir,name)
    assert.ok(lstatSync(p).isFile())
    assert.equal(digest(p),sha,name)
  }
}
export function stage(){
  admit(process.env,git)
  const temp=realpathSync(process.env.RUNNER_TEMP)
  const dir=realpathSync(process.env.OMP538_STAGE)
  const rel=relative(temp,dir)
  assert.ok(!isAbsolute(rel)&&/^omp538\.[A-Za-z0-9]{6,12}$/.test(rel))
  return join(dir,"app")
}
if(import.meta.main){
  const app=stage()
  checkSource(app)
  if(process.argv[2]==="dist")checkDist(app)
  else assert.equal(process.argv[2],"source")
  console.log("ADMITTED_538",head,tree,process.argv[2])
}
