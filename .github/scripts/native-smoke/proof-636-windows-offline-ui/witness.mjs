// Test-only adapter; reads only the separate synthetic CLI receipt directory. No network/IPC calls here. Neither this module nor the
// fixture factory launches the app; the isolated host supplies trusted native input.
import assert from "node:assert/strict";
import {lstat,readdir,readFile} from "node:fs/promises";
import {join} from "node:path";
export const HEAD="6a8c56fc154cb1e0842f8ae4db8a7140aebaa0f7";
export const TREE="f24ae9f75b9003306cc554a1cadcfe20e3a36f3e";
export const CAP=2*1024*1024;
const mark="SYNTHETIC_636_NOT_A_CREDENTIAL";
export const id="@abc/paper";
const M="636-shadow", O="636-private", U="636-ok@lab", W="636-wrong@lab", D="636-decoy@lab";
export function cappedState(){
  const item={policy:"manual",revision:"",previous:"",latest:"",checked:0,deferred:false,registry_change:null};
  const v={entries:{"fixture:never-matches":item},history:[]};
  const n=Buffer.byteLength(JSON.stringify(v));
  item.previous="x".repeat(CAP-n);
  const bytes=Buffer.from(JSON.stringify(v));
  assert.equal(bytes.length,CAP);
  return bytes;
}
// All keys are relative to disposable logical roots (agent, agentParent, nativeHome, xdg).
// Resolved display paths for the marketplace entries MUST be native, absolute paths.
export function templates({rightPluginPath,wrongPluginPath,decoyPluginPath}) {
  const market=(s,p)=>({[s]:[{scope:"user",version:"1.0.0",enabled:true,installPath:p}]});
  const reg=plugins=>JSON.stringify({version:2,plugins});
  const skill=(s)=>"# Document\n"+s+"\n";
  const lock=JSON.stringify({version:1,skills:{[id]:{version:"1.0.0",integrity:"fixture-integrity",resolved:""}}});
  return {
    "agent/mcp.json":JSON.stringify({mcpServers:{
      [M]:{type:"http",url:"http://127.0.0.1:1/mcp"},
      [O]:{command:"npx",args:["mcp-remote","http://127.0.0.1:1/mcp","--header","Authorization: "+mark]},
    }}),
    "agent/.mcp.json":JSON.stringify({mcpServers:{[M]:{type:"http",url:"http://127.0.0.1:2/sse"}}}),
    "agent/skills.json":JSON.stringify({skills:{[id]:"1.0.0"}}),
    "agent/skills.lock.json":lock,
    "agentParent/skillshare/@abc/paper/1.0.0/.skillshare-integrity":"fixture-integrity\n",
    "agentParent/skillshare/@abc/paper/1.0.0/SKILL.md":skill("SYNTHETIC_RIGHT_SKILL_636"),
    "nativeHome/.omp/skillshare/@abc/paper/1.0.0/.skillshare-integrity":"fixture-integrity\n",
    "nativeHome/.omp/skillshare/@abc/paper/1.0.0/SKILL.md":skill("SYNTHETIC_WRONG_SKILL_636"),
    "nativeHome/.omp/plugins/installed_plugins.json":reg({...market(U,rightPluginPath),...market(W,wrongPluginPath)}),
    "agentParent/plugins/installed_plugins.json":reg(market(D,decoyPluginPath)),
    "xdg/omp/plugins/installed_plugins.json":reg(market(D,decoyPluginPath)),
  };
}

const q=JSON.stringify;
const ext="#settings-panel-extensions .extensions";
const row=(name)=>ext+" article[aria-label="+q(name+", User")+"]";
const wait=async(host,expr,stage)=>{
  const until=Date.now()+15000;
  do {if(await host.evaluate(expr))return; await new Promise(r=>setTimeout(r,80));} while(Date.now()<until);
  throw new Error(stage);
};
const click=async(h,sel)=>{
  // Real click by the owned CDP/WebDriver adapter, never DOM .click() or Tauri invoke.
  await wait(h,`(()=>{const a=document.querySelectorAll(${q(sel)});return a.length===1 && !!a[0].getClientRects().length && !a[0].matches(":disabled")})()`,"missing-click-target:"+sel);
  await h.click(sel);
};
const text=async(h,sel,token,stage)=>wait(h,`document.querySelector(${q(sel)})?.innerText.includes(${q(token)})`,stage);
const openActions=async(h,r)=>{
  await click(h,r+' button[aria-expanded="false"]');
  await wait(h,`!!document.querySelector(${q(r+" .ext-detail")})`,"actions-not-open");
};
const actions=async(h,r,yes,no,exact=false)=>{
 const got=await h.evaluate(`Array.from(document.querySelectorAll(${q(r+" [data-action]")}),x=>x.dataset.action)`);
 assert.equal(got.length,new Set(got).size);
 for(const a of yes)assert(got.includes(a),"missing "+a);
 for(const a of no)assert(!got.includes(a),"offered "+a);
 if(exact)assert.deepEqual(got.slice().sort(),yes.slice().sort());
};
const noMarker=async h=>assert.equal(await h.evaluate(`document.querySelector(${q(ext)}).innerText.includes(${q(mark)})`),false,"opaque bytes disclosed");
export async function enter(h){
  await wait(h,`(location.href.startsWith("http://tauri.localhost/")||location.href.startsWith("tauri://localhost/")) && (document.title==="OMP Desktop" || document.title.endsWith(" — OMP Desktop"))`,"owned-origin");
  await click(h,".topbar-settings");
  await click(h,"#settings-tab-extensions");
  await wait(h,`document.querySelector("#settings-tab-extensions")?.getAttribute("aria-selected")==="true" && !!document.querySelector(${q(ext+" fieldset:not(:disabled)")}) && !!document.querySelector(${q(row(id))})`,"native-inventory");
}
export async function inspectInventory(h,checkpoint){
  for(const name of [M,O,U,W,id])assert.equal(await h.evaluate(`document.querySelectorAll(${q(row(name))}).length`),1,"fixture row: "+name);
  assert.equal(await h.evaluate(`document.querySelectorAll(${q(row(D))}).length`),0,"decoy root");
  await openActions(h,row(M)); await text(h,row(M),"another MCP server with the same name is shadowed","shadow-warning");
  await actions(h,row(M),["detail"],["remove"]); await click(h,row(M)+' [data-action="detail"]');
  await text(h,row(M)+" pre","127.0.0.1:1/mcp","wrong winning row");
  assert.equal(await h.evaluate(`document.querySelector(${q(row(M)+" pre")}).innerText.includes("127.0.0.1:2/sse")`),false);
  await openActions(h,row(O)); await text(h,row(O),"Connection testing is unavailable","opaque-warning");
  await actions(h,row(O),["detail"],["probe"]); await click(h,row(O)+' [data-action="detail"]');
  await text(h,row(O)+" pre","<redacted>","opaque-unmasked"); await noMarker(h);
  const projected=await h.evaluate(`(()=>{const x=JSON.parse(document.querySelector(${q(row(O)+" pre")}).innerText);return x.command==="npx" && Array.isArray(x.args) && JSON.stringify(x.args)===JSON.stringify(["mcp-remote","<redacted>","<redacted>","<redacted>"])})()`);
  assert.equal(projected,true,"wrong projection");
  if(checkpoint)await checkpoint("opaque-redacted");
  await openActions(h,row(U)); await actions(h,row(U),["detail","check","disable","remove"],["update","rollback"],true);
  assert.equal(await h.evaluate(`[...document.querySelectorAll(${q(row(U)+" button")})].some(b=>b.textContent.trim()==="Update")`),false);
  await openActions(h,row(W)); await text(h,row(W),"Action blocked. Check the source and path.","wrong-root-warning");
  await actions(h,row(W),["detail"],[],true);
  await openActions(h,row(id)); await actions(h,row(id),["detail","check"],[],true);
  await click(h,row(id)+' [data-action="detail"]'); await text(h,row(id)+" pre","SYNTHETIC_RIGHT_SKILL_636","skill-root");
  assert.equal(await h.evaluate(`document.querySelector(${q(row(id)+" pre")}).innerText.includes("SYNTHETIC_WRONG_SKILL_636")`),false);
  await noMarker(h);
}
// Must use offline, allowlisted CLI fixture for this step, never a remote/real skill registry.
export async function checkUnpersisted(h){
  const r=row(id),msg="The update check completed, but Desktop could not save its result or history.";
  if(!await h.evaluate(`!!document.querySelector(${q(r+" .ext-detail")})`))await openActions(h,r);
  await click(h,r+' [data-action="check"]');
  await text(h,r,"Available version: 1.1.0","observed-version");
  await text(h,ext+' [role="status"]',"Completed: 1/1","completed-count");
  await wait(h,`(()=>{const alerts=[...document.querySelectorAll(${q(ext+' [role="alert"]')})].map(x=>x.innerText); return alerts.filter(t=>t==="Skill, User: "+${q(msg)}).length===1 && !alerts.some(t=>t.includes("The change was applied")||t.includes("The change was not confirmed"))})()`,"truthful-check-warning");
  await noMarker(h);
}
async function namedButton(h,parent,label) {
  // Select an exact visible enabled button and generate its unique selector, then verify
  // its identity again. Never choose by a partial label or click the next best match.
  const path=await h.evaluate(`(()=>{const root=document.querySelector(${q(parent)});if(!root)return null;const xs=[...root.querySelectorAll("button")].filter(x=>x.textContent.trim()===${q(label)}&&x.getClientRects().length&&!x.matches(":disabled"));if(xs.length!==1)return null;let x=xs[0],parts=[];while(x!==root){let k=1,n=x;while((n=n.previousElementSibling))k++;parts.unshift(x.tagName.toLowerCase()+":nth-child("+k+")");x=x.parentElement;}return parts.join(" > ")})()`);
  assert.equal(typeof path,"string","unique "+label);
  const target=parent+" > "+path;
  assert.equal(await h.evaluate(`document.querySelector(${q(target)})?.textContent.trim()`),label);
  await click(h,target);
}
export async function inspectPausedSource(h){
  await namedButton(h,ext,"Install manually");
  await wait(h,`(()=>{const r=document.querySelector(${q(ext+" .ext-editor")}); const a=r?.querySelectorAll('option[value="registry"]');return a?.length===1 && a[0].disabled && a[0].innerText.includes("Temporarily unavailable") && !a[0].selected})()`,"registry-install-selectable");
  await namedButton(h,ext+" .ext-editor","Cancel");
}
export async function verifyNotPersisted(h) {
  // Run after checkUnpersisted. A new native list/history read must not claim saved data.
  await namedButton(h,ext+" .ext-nav","History");
  await text(h,ext,"No activity recorded yet.","false-saved-history");
  assert.equal(await h.evaluate(`document.querySelectorAll(${q(ext+" .ext-event")}).length`),0);
  await namedButton(h,ext+" .ext-nav","Installed");
  await namedButton(h,ext,"Refresh list");
  await wait(h,`(()=>{const a=document.querySelector(${q(row(id))});return a && !!document.querySelector(${q(ext+" fieldset:not(:disabled)")}) && !a.querySelector(".ext-available") && a.textContent.includes("1.0.0")})()`,"false-persisted-version");
}

// Narrow Windows smoke only: normal read-only UI action with deliberately
// unsupported synthetic registry setting. This is a real backend rejection
// over normal IPC; do not forge commands or click an absent mutating control.
export async function checkRefusedOffline(h){
  const r=row(id);
  if(!await h.evaluate(`!!document.querySelector(${q(r+" .ext-detail")})`))await openActions(h,r);
  await click(h,r+' [data-action="check"]');
  await text(h,ext+' [role="status"]',"Completed: 0/1","refused-count");
  await wait(h,`(()=>{const alerts=[...document.querySelectorAll(${q(ext+' [role="alert"]')})].map(x=>x.innerText); return alerts.some(t=>t.includes("@abc/paper (User): Action blocked. Check the source and path.")) && !alerts.some(t=>t.includes("The update check completed")||t.includes("The change was applied")||t.includes("The change was not confirmed"))})()`,"actual-refusal");
  assert.equal(await h.evaluate(`!!document.querySelector(${q(r+" .ext-available")})`),false,"refused-check-advertised-version");
  await noMarker(h);
}
export async function noTerminalUI(h){
  assert.equal(await h.evaluate('document.querySelectorAll(".terminal-pane.is-active,.xterm-helper-textarea,.terminal-tab").length'),0,"unexpected-terminal-ui");
}


// A writer can expose exactly one recognized temp name while in flight; it
// cannot expose a partial final name. Idle checks must observe pending==0.
// Strict final read refuses abandoned temps. Do not retry malformed finals.
export async function scanCliReceipts(dir,{allowPending=false}={}){
  const o={};let pending=0;
  for(const n of (await readdir(dir)).sort()){
    if(/^\.receipt-tmp-\d+-\d+$/.test(n)){
      assert(allowPending,"pending-cli-receipt");pending++;continue;
    }
    assert(/^receipt-\d+-\d+$/.test(n),"unexpected-cli-receipt");
    const p=join(dir,n),st=await lstat(p);
    assert(st.isFile()&&!st.isSymbolicLink()&&st.size>=2&&st.size<=40,"invalid-cli-receipt");
    const raw=await readFile(p,"utf8");
    const match=/^(version|path|plugins|config-json|config-list|models|models-refresh-controlled|usage-controlled|agents-controlled|update-check-controlled-offline|check-registry-blocked|check-registry-allowed|check-skill|deny)\n$/.exec(raw);
    assert(match&&raw===match[1]+"\n"&&Buffer.byteLength(raw)===st.size,"invalid-cli-type");
    const type=match[1];o[type]=(o[type]??0)+1;
  }
  return {counts:Object.fromEntries(Object.entries(o).sort()),pending};
}
