// Generate a private, byte-pinned date-only staged witness from exact prior #656 W.
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {lstat,mkdir,readFile,readdir,realpath,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
const H='447b5b2005c5dcfe9e28ed4c18eb48d8d24c21c6',T='0e6f240595c5d73b24c101bd99c46a1a451c68c6',B='def0fd4b348190a921c8dea6d5432d6285808a81'
const W='83148a7774c32e6b07948873b9f2d62e20135117',BR='refs/heads/dot/proof-project-message-search-date-once'
const prefix='.github/scripts/native-smoke/',carrier=prefix+'project-search-date-once/'
const workflow='.github/workflows/native-project-message-search-date-once.yml'
const old=[
 {
  "path": ".github/scripts/native-smoke/project-search/README.md",
  "sha256": "fbdc41c30bb0ecdfa1aa6de5ac1dbf1da07ecb1b495c31f6dbb4ef055eab19f2",
  "blob": "0952205bf2e0672fed65f48893ff6531c00c1722"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/actors.mjs",
  "sha256": "29895e5d96aee8b320513a0fa7231521df15ae178b91277c63240f67851fe692",
  "blob": "a7a7e7d48bcac64e231eb06c615a5967ef5b1551"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/contract.mjs",
  "sha256": "de5528ef79618fcfd42ec4f0feaba9b0d37bca18fa642c5719e030e621392cd3",
  "blob": "7a269184161d14e9cbbaa710343202a42827c89d"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/contract.test.mjs",
  "sha256": "17c19f955f071a341d8914eec19acccfad9d06de7aef4e44cdb6df290895a432",
  "blob": "b6539ee8b922182246ebb93c6c7c32ba2c326ea8"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/evidence.test.mjs",
  "sha256": "ff26e9e3d32db1722ebb19ae7a4cd59d3ba8a17830c1f845537c7536d32cf997",
  "blob": "74635025cc3e8376da2dd264bdaeab8d03692bd9"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/host.mjs",
  "sha256": "12cd3a59989d0f2d76594d8818a16a78894a7fb5bd25b77edbf9acfa5a6838c6",
  "blob": "2e06999f3c1a4d4405ad098642bd5834b2745671"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/profile.mjs",
  "sha256": "1e6f38af2c81db2cb66281e49fd80d55c518f51a4dd54738a2fe625480a6d22a",
  "blob": "67a251d6ee7a62aac2aebbf165cdb48fe3560252"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/publication.mjs",
  "sha256": "325b9e86eb2fe5beb346140689ffd8fde25c78e6d5d8cada7c559318cfc03341",
  "blob": "b3da0667a1f41fb3c9e1ceefb34be13e55e3b409"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/publication.test.mjs",
  "sha256": "f7cbcf3dd9396adbb34821df9c4f89b599cc0ebcf3f1b68024ec04f2d0301451",
  "blob": "7b99427ea76b84b418a16b9925bb8d2da92d2e66"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/publish.mjs",
  "sha256": "11ba581ccb086ae2336c1910aa3b4919727321f69275951a697668dd060bbc66",
  "blob": "29325d1b7cbc03e98e3715cb3156bc812ecb77a0"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/run.mjs",
  "sha256": "78520a9810273400671630c0b35d752e8a438d0e963b1d2badce3e7704e83a48",
  "blob": "970f7610b1723ffc8eed6111d0337b46e9ddd25c"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/validate.mjs",
  "sha256": "f2310308853c363cb97b34be7eb4f2275fe9cfd4a17320312e3039c59edf0655",
  "blob": "f98bc5422d3e21e3377f6ed8b24b4f269e33c15c"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/windows-actors.mjs",
  "sha256": "fefaa8421d83c3c3f306c95dba7c2ebca18521825a1284ff339eada9fc4649e4",
  "blob": "40e4f23874a7e379fb6a2a4fd2d9868e0c1aa3de"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/windows-runtime.ps1",
  "sha256": "9b9fd16819b39703a35f27ec3176eadabbb15d32f8e5523f3d5d1ce7da37ab59",
  "blob": "541cbdbb558fcc9a0ab01f3e8c74c4bb566b265d"
 },
 {
  "path": ".github/scripts/native-smoke/project-search/workset-known-folder-probe.cs",
  "sha256": "a93d726f8e69109ae651c09d7b98bac00b38a94f13437add42672d10362a9d20",
  "blob": "958ac2243e5c9cc62590258b3322ef312c891528"
 },
 {
  "path": ".github/workflows/native-project-message-search-once.yml",
  "sha256": "b7727b09ad179ba3a44dd38f3e60f44e4bfdcba6373fdce91b21bd5a61b0acba",
  "blob": "2264c2f2c3273210abd065af834e16a29c534aec"
 },
 {
  "path": ".github/scripts/native-smoke/host.mjs",
  "sha256": "4cf3856cec6eafe9463a793e544adbe19e171b2e956df147a4d0b7e790bfbccc",
  "blob": "43106e0d8b30a848e9605b8bb092f2587e04a5fc"
 },
 {
  "path": ".github/scripts/native-smoke/transport-diagnostics.mjs",
  "sha256": "7066abee2126aa57f90d89704f88adf034f3edeaacd0978bfb7677037230450f",
  "blob": "f8a7231476de2bf6af0337abae2f8c55815a4c10"
 },
 {
  "path": ".github/scripts/native-smoke/evidence.mjs",
  "sha256": "f559367c5a80d40487d68a15803cc70e1aa6ac97184b848533cfba98327beacb",
  "blob": "34b5bbd6616affff72a11aec9487a8d080e8303a"
 }
]
const patches={
 "contract.mjs": [
  [
   "export const BR='refs/heads/dot/proof-project-message-search-native-once'",
   "export const BR='refs/heads/dot/proof-project-message-search-date-once'\nexport const CARRIER_BASE='83148a7774c32e6b07948873b9f2d62e20135117'"
  ],
  [
   "return e.GITHUB_ACTIONS==='true'",
   "return !windows&&e.GITHUB_ACTIONS==='true'"
  ],
  [
   "hex40(e.GITHUB_SHA)&&e.GITHUB_SHA!==e.SOURCE_SHA&&digits(e.GITHUB_RUN_ID)",
   "hex40(e.GITHUB_SHA)&&e.GITHUB_SHA!==e.SOURCE_SHA&&e.GITHUB_SHA!==CARRIER_BASE&&digits(e.GITHUB_RUN_ID)"
  ],
  [
   "event.before===e.SOURCE_SHA&&event.after",
   "event.before===CARRIER_BASE&&event.after"
  ]
 ],
 "contract.test.mjs": [
  [
   "HEAD,TREE,BASE,BR,INDICES",
   "HEAD,TREE,BASE,BR,CARRIER_BASE,INDICES"
  ],
  [
   "ref:BR,before:e.SOURCE_SHA,after:e.GITHUB_SHA",
   "ref:BR,before:CARRIER_BASE,after:e.GITHUB_SHA"
  ],
  [
   "await assert.rejects(t.create('/desktop'),/driver-route/)",
   "await assert.rejects(t.create('/desktop'),/driver-route/)\n  await assert.rejects(t.post('/element/id/value',{text:'2026-03-08'},'element-value'),/driver-route/)"
  ]
 ],
 "host.mjs": [
  [
   "import {cdpError} from '../transport-diagnostics.mjs'",
   "import {cdpError} from '../transport-diagnostics.mjs'\nimport {physicalDate,version as dateVersion} from './date-route.mjs'"
  ],
  [
   "return {pid:app.pid,engine:'WebKitGTK',version:command('dpkg-query',['-W','-f=$'+'{Version}','libwebkit2gtk-4.1-0']),evaluate,guard,",
   "const engineVersion=command('dpkg-query',['-W','-f=$'+'{Version}','libwebkit2gtk-4.1-0'])\n requireThat(engineVersion===dateVersion,'native-engine')\n const dateRoute=physicalDate({guard,evaluate,x,until,engineVersion})\n return {pid:app.pid,engine:'WebKitGTK',version:engineVersion,evaluate,guard,"
  ],
  [
   "   async date(){await guard();const p=await element('document.activeElement');await guard();await post(p+'/value',{text:'2026-03-08'},'element-value');await guard()},",
   "   async date(){await dateRoute.enter()},\n   async dateBlur(){await dateRoute.blur()},"
  ],
  [
   "       /^\\/element\\/[a-zA-Z0-9._:-]+\\/click$/.test(path)&&operation==='element-click'||\n       /^\\/element\\/[a-zA-Z0-9._:-]+\\/value$/.test(path)&&operation==='element-value'),'driver-route')",
   "       /^\\/element\\/[a-zA-Z0-9._:-]+\\/click$/.test(path)&&operation==='element-click'),'driver-route')"
  ]
 ],
 "run.mjs": [
  [
   "await mark('query');await tabTo(selectors.query);await action('query-input'",
   "await mark('query');await tabTo(selectors.query);await host.dateBlur();await action('query-input'"
  ]
 ],
 "publish.mjs": [
  [
   "import {makePublication} from './publication.mjs'",
   "import {makePublication} from './publication.mjs'\nimport {readDateProof} from './date-route.mjs'"
  ],
  [
   "name==='result.json'||name==='publication.json'||IMAGES.includes(name)",
   "name==='result.json'||name==='publication.json'||name==='date-proof.json'||IMAGES.includes(name)"
  ],
  [
   "const prepared=await makePublication(e,rawRead,name=>read(raw,rawStamp,name,8*1024*1024),exercise,e.VALIDATION_OUTCOME,e.CHECKED_RECEIPT_SHA256)",
   "const date=e.DATE_OUTCOME==='success'&&/^[a-f0-9]{64}$/.test(e.CHECKED_DATE_SHA256??'')&&/^[a-f0-9]{64}$/.test(e.CHECKED_DATE_RESULT_SHA256??'')?await readDateProof(e,rawRead.bytes,e.CHECKED_DATE_SHA256,e.CHECKED_DATE_RESULT_SHA256):null\n const prepared=await makePublication(e,rawRead,name=>read(raw,rawStamp,name,8*1024*1024),exercise,date?e.VALIDATION_OUTCOME:'failure',e.CHECKED_RECEIPT_SHA256)\n if(date)prepared.files.set('date-proof.json',date.bytes)\n const boundPublication=Buffer.from(JSON.stringify({...prepared.publication,dateProofSha256:date?.digest??null,dateResultSha256:date?.rawDigest??null}))\n need(boundPublication.length<=4096,'publication-size');prepared.files.set('publication.json',boundPublication)"
  ],
  [
   "name==='publication.json'?4096:8*1024*1024",
   "name==='publication.json'?4096:name==='date-proof.json'?16384:8*1024*1024"
  ]
 ]
}
const post={
 "contract.mjs": "456de2205876bc3afdefccea6edec865b35e34466ededb4c72701e8dfceb0b88",
 "contract.test.mjs": "2cd0b1adacff739b5ae17a0db82b063c115264a7bc54e2c7e6b8551f7bb80e47",
 "host.mjs": "56818cd49532b7316f8d4b70e70d5fb46db91bf37a460a90d03fd78f7752855d",
 "run.mjs": "cc769b8be8ef0f67afb1742558b4cae6de252443efe4753c7cbc0ff9cbd02ff7",
 "publish.mjs": "bf11943061c2131dc6491ccede8a6d04b5c692088e5c6f6917f0c414ce3432b2"
}
const additions={
 "date-route.mjs": "19ed9f8b28f2c40bcda09762c0ffd1f4ddb78a433ed174028a3812edcd142537",
 "date-route.test.mjs": "9fcfed444b667f7c69ac5a91415b4d9698975c314fda7f3cc98433bb6e32d981"
}
const newPaths=[carrier+'prepare.mjs',...Object.keys(additions).map(n=>carrier+n),workflow].sort()
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',timeout:12000,maxBuffer:16384,stdio:['ignore','pipe','ignore']}).trim()
const need=(v)=>{if(!v)throw Error('carrier-admission')},eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),sha=b=>createHash('sha256').update(b).digest('hex')
const e=process.env
async function regular(p,max=131072){
 const st=await lstat(p)
 need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>0&&st.size<=max&&await realpath(p)===p)
 const bytes=await readFile(p);need(bytes.length===st.size);return bytes
}
async function privateDir(p){
 const st=await lstat(p);need(st.isDirectory()&&!st.isSymbolicLink()&&st.uid===process.getuid()&&(st.mode&0o777)===0o700&&await realpath(p)===p)
}
try{
 need(process.platform==='linux'&&process.arch==='x64'&&process.getuid()>0&&process.version==='v22.22.2'&&
  e.GITHUB_ACTIONS==='true'&&e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_ARCH==='X64'&&e.RUNNER_OS==='Linux'&&e.MATRIX_OS==='ubuntu-24.04'&&
  e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_REF===BR&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_JOB==='verify'&&
  e.SOURCE_SHA===H&&e.SOURCE_TREE===T&&e.SOURCE_BASE===B&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&e.GITHUB_SHA!==W&&e.GITHUB_SHA!==H)
 const event=JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8'))
 need(event?.repository?.full_name===e.GITHUB_REPOSITORY&&event.ref===BR&&event.before===W&&event.after===e.GITHUB_SHA&&event.created===false&&event.deleted===false&&event.forced===false)
 const repo=await realpath(process.cwd())
 need(git('rev-parse','--show-toplevel')===repo&&git('rev-parse','HEAD')===e.GITHUB_SHA&&git('show','-s','--format=%P','HEAD')===W&&
  git('show','-s','--format=%P',W)===H&&git('show','-s','--format=%P',H)===B&&git('rev-parse',H+'^{tree}')===T&&
  eq(git('diff','--no-renames','--name-status',W,'HEAD').split('\n').sort(),newPaths.map(p=>'A\t'+p).sort()))
 const expected=new Map()
 for(const f of old){
  const bytes=await regular(join(repo,f.path))
  need(git('rev-parse',W+':'+f.path)===f.blob&&sha(bytes)===f.sha256)
  if(!f.path.startsWith(prefix))continue
  const rel=f.path.slice(prefix.length),name=rel.startsWith('project-search/')?rel.slice('project-search/'.length):null
  let staged=bytes
  if(name&&Object.hasOwn(patches,name)){
   let s=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
   for(const [a,b] of patches[name]){need(s.split(a).length===2);s=s.replace(a,()=>b)}
   staged=Buffer.from(s);need(sha(staged)===post[name])
  }
  expected.set(rel,staged)
 }
 for(const [name,hash] of Object.entries(additions)){
  const bytes=await regular(join(repo,carrier,name));need(sha(bytes)===hash)
  expected.set('project-search/'+name,bytes)
 }
 const temp=await realpath(e.RUNNER_TEMP),stage=join(temp,'project-search-date-carrier'),dst=join(stage,'native-smoke'),project=join(dst,'project-search')
 need(e.RUNNER_TEMP===temp&&dirname(stage)===temp&&expected.size===20)
 if(process.argv[2]==='--stage'){
  for(const p of [stage,dst,project]){await mkdir(p,{mode:0o700});await privateDir(p)}
  for(const [name,bytes] of expected)await writeFile(join(dst,name),bytes,{flag:'wx',mode:0o600})
 }else need(process.argv[2]==='--verify')
 for(const p of [stage,dst,project])await privateDir(p)
 need(eq((await readdir(stage)).sort(),['native-smoke'])&&eq((await readdir(dst)).sort(),['evidence.mjs','host.mjs','project-search','transport-diagnostics.mjs'])&&
  eq((await readdir(project)).sort(),[...expected.keys()].filter(k=>k.startsWith('project-search/')).map(k=>k.slice('project-search/'.length)).sort()))
 for(const [name,bytes] of expected)need((await regular(join(dst,name))).equals(bytes))
 console.log('Exact prior witness and date-only staged carrier admitted.')
}catch{console.log('Exact date carrier admission failed.');process.exitCode=1}
