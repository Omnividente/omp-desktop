// Cheap verification before any Desktop build or native launch.
// Actual C++ executable selftest is a preceding independent step.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {relative,isAbsolute} from 'node:path';
import {admit,direct,need} from './host-admission.mjs';
try{
 const [sourceArg,gateArg]=process.argv.slice(2);
 need(!!sourceArg&&!!gateArg,'usage');
 const a=await admit(sourceArg),gate=await direct(gateArg,'file');
 const r=relative(a.temp,gate);need(r!==''&&!r.startsWith('..')&&!isAbsolute(r),'fixture-scratch-path');
 console.log(JSON.stringify({status:'passed',osBuild:a.osBuild,knownFoldersFresh:true,fixtureSha256:createHash('sha256').update(await readFile(gate)).digest('hex'),native:false,fullIsolation:false}));
}catch(e){console.log(JSON.stringify({status:'blocked',code:typeof e.message==='string'&&/^[a-z0-9-]+$/.test(e.message)?e.message:'admission-error'}));process.exitCode=1;}
