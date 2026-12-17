import {build} from "vite";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";

const [side,out,tree]=process.argv.slice(2);
const digest=x=>createHash("sha256").update(x).digest("hex");
const expected={
  base:{tree:"779a53c06006fb495f90ba00b34be0b9bb828a27",css:"ddafae70892227785521ea78562d490854f8ee8cd0a179742d00dbaefd411532",html:"dd2b70ee4e57027378df9533955c707ce7db6a17db58ccb13fd38f3cf2f5c6d2"},
  candidate:{tree:"23e5b5ef75dae8c691393f4e16c9f7d61a61c8e6",css:"e242289bb4b7efd5076e5abbb5bfab6c6eec7ff88f430c36e9e4c3aa4fd36b0a",html:"3ea335f977099b8a7d0a151f04d9df6783f692f1937904c50610b5992dd62a66"},
};
if(!Object.hasOwn(expected,side)||!out||tree!==expected[side].tree)throw Error("unexpected proof side/tree");
const assets=path.resolve("dist/assets");
const names=fs.readdirSync(assets).filter(n=>/^index-.*\.css$/.test(n));
if(names.length!==1)throw Error("expected precisely one production stylesheet");
const css=fs.readFileSync(path.join(assets,names[0]),"utf8");
const cssSha256=digest(css);
if(cssSha256!==expected[side].css)throw Error("production stylesheet SHA mismatch: "+cssSha256);
const buildout=await build({configFile:false,publicDir:false,logLevel:"error",
  define:{"process.env.NODE_ENV":JSON.stringify("production")},
  build:{write:false,target:"es2022",minify:true,lib:{entry:path.resolve(".tmp/sidebar-fixture/entry.jsx"),
    formats:["iife"],name:"SidebarSmoke"}}
});
const chunks=(Array.isArray(buildout)?buildout.flatMap(x=>x.output):buildout.output).filter(x=>x.type==="chunk");
if(chunks.length!==1)throw Error("expected precisely one local fixture script");
const js=chunks[0].code.replace(/<\/script/gi,"<\\/script");
const html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:"><title>SessionList CSS smoke '+side+'</title><style>'+css+'</style><div id="root"></div><script>'+js+'</script>';
const htmlSha256=digest(html);
if(htmlSha256!==expected[side].html)throw Error("synthetic fixture differs from independent build: "+htmlSha256);
fs.writeFileSync(path.join(out,side+".html"),html,{flag:"wx"});
const evidence={side,tree,cssFile:names[0],cssSha256,fixtureScriptSha256:digest(js),htmlSha256};
fs.writeFileSync(path.join(out,side+".manifest.json"),JSON.stringify(evidence)+"\n",{flag:"wx"});
console.log(JSON.stringify(evidence));
