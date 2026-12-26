import assert from 'node:assert/strict'
import {readFile,readdir,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
const H='1979fd43466d26c3e73b8ceeac366a00e6ee67ea', T='db85c544e2e453fe9c264560526cd3709a77a874';
const env=process.env, win=env.RUNNER_OS==='Windows';
assert.ok(env.RUNNER_OS==='Windows'||env.RUNNER_OS==='Linux');
const expectedStages=['fresh-first-sibling','ordinary-pin','ordinary-unpin','reverse-order','cold-A','same-stamp-stale-unpin','same-stamp-refresh','new-header-visible','cold-C','restored-A','cold-unpinned','native-owned-title-event','legacy-mask-B','cold-legacy-mask-B','complete'];
const dir=join(env.RUNNER_TEMP,'native-evidence');
const required=['title-pin-pinned.png','title-pin-replacement.png','title-pin.json'].sort();
assert.deepEqual((await readdir(dir)).sort(),required);
const r=JSON.parse(await readFile(join(dir,'title-pin.json'),'utf8'));
assert.equal(r.status,'passed');assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,env.GITHUB_SHA);assert.equal(r.run,env.GITHUB_RUN_ID);assert.equal(r.attempt,'1');assert.equal(r.os,env.RUNNER_OS);assert.equal(r.engine,win?'WebView2':'WebKitGTK');assert.match(r.version,/^\d+(?:\.\d+){1,3}(?:[-+~.][a-zA-Z0-9.+~-]+)?$/);
assert.equal(r.configuredRootAlias,!win);
assert.deepEqual(r.stages,expectedStages);
assert.match(r.settingsBaseline,/^[a-f0-9]{64}$/);
assert.deepEqual(r.settingsDeltas,['ordinary-pin','ordinary-unpin','reverse-order','restored-A','legacy-mask-B'].map(stage=>({stage,before:r.settingsBaseline,after:r.settingsBaseline})));
assert.ok(['current-C','refused-with-scan-warning'].includes(r.sameStampProjection));
assert.equal(r.pids.length,6);assert.equal(new Set(r.pids).size,6);
assert.ok(r.pids.every(x=>Number.isSafeInteger(x)&&x>0));
assert.deepEqual(r.resume.map(v=>v.file),['title-a.jsonl','title-a.jsonl','title-a.jsonl','title-a.jsonl','title-a.jsonl','title-b.jsonl','title-b.jsonl']);
assert.equal(new Set(r.resume.map(v=>v.name)).size,7);
assert.ok(r.resume.every(v=>/^ready-terminal-\d+-\d+$/.test(v.name)&&r.pids.includes(Number(v.name.split('-')[2]))));
assert.deepEqual(r.pids.map(pid=>r.resume.filter(v=>v.name.startsWith('ready-terminal-'+pid+'-')).length),[1,1,1,1,2,1]);
assert.ok(!r.failure&&!r.cleanup&&!r.failureCode&&!r.ledgerUnavailable&&!r.metadataUnavailable);
const metadataKinds=['version','config','config-path','config-text','model-refresh','models','usage','update','agents-unpack'];
const startupKinds=['version','config','config-path','config-text','model-refresh','usage','agents-unpack'];
assert.ok(r.metadataCounts?.version>0&&Object.entries(r.metadataCounts).every(([k,n])=>metadataKinds.includes(k)&&Number.isSafeInteger(n)&&n>0));
assert.ok(startupKinds.every(k=>(r.metadataCounts[k]??0)>=r.pids.length));
assert.deepEqual(r.startupConfig.map(c=>c.pid),r.pids);
for(const c of r.startupConfig){assert.deepEqual(Object.keys(c.counts).sort(),[...startupKinds].sort());assert.ok(Object.values(c.counts).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100))}
for(const k of startupKinds)assert.ok(r.startupConfig.reduce((n,c)=>n+c.counts[k],0)<=r.metadataCounts[k]);
assert.deepEqual(r.finalLedger,{expectedReady:7,observedReady:7,missingReady:0,extraReady:0,expectedDone:7,observedDone:7,missingDone:0,extraDone:0,deniedTotal:0,denialReasons:{},denialOverflow:0});
const sha=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex')};
assert.equal(r.exe,await sha(join('product','src-tauri','target','debug',win?'omp-desktop.exe':'omp-desktop')));
assert.equal(r.receiver,await sha(join(env.RUNNER_TEMP,win?'receiver.exe':'receiver')));
for(const n of required.filter(n=>n.endsWith('.png'))){const file=join(dir,n);const st=await stat(file);assert.ok(st.size>1024&&st.size<8*1024*1024);const b=await readFile(file);assert.equal(b.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.ok(b.readUInt32BE(16)>=800&&b.readUInt32BE(16)<=2200&&b.readUInt32BE(20)>=500&&b.readUInt32BE(20)<=1600)}
console.log('Verified exact product + witness, owned engine, native receipts and scenario stages for '+env.RUNNER_OS);
