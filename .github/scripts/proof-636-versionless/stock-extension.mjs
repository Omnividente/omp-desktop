// Loaded only as Desktop's exact explicit trusted extension into an isolated synthetic OMP process.
// Never install into a user's extensions directory; never register a command/tool or send a prompt.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { ProbeSession, SCHEMA } from "./probe-core.mjs";

// Runtime imports come from the actual launcher via the canonical stock module loader.
// Failure to load any required capability must fail closed in the parent.
const locks = await import("@oh-my-pi/pi-utils/file-lock");
const dirs = await import("@oh-my-pi/pi-utils/dirs");
const writer = await import("@oh-my-pi/pi-coding-agent/mcp/config-writer");
const discovery = await import("@oh-my-pi/pi-coding-agent/mcp/config");
const natives = await import("@oh-my-pi/pi-natives");
const stock = {
  tryAcquireFileLock: locks.tryAcquireFileLock,
  isFileLockHeld: locks.isFileLockHeld,
  getAgentDir: dirs.getAgentDir,
  getMCPConfigPath: dirs.getMCPConfigPath,
  addMCPServer: writer.addMCPServer,
  updateMCPServer: writer.updateMCPServer,
  removeMCPServer: writer.removeMCPServer,
  setServerDisabled: writer.setServerDisabled,
  loadAllMCPConfigs: discovery.loadAllMCPConfigs,
  nativeBuildLabel: natives.__piNativesBuildVersion,
};

const E = process.env;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitForParent = async () => { await delay(5000); throw new Error("isolated contract probe stopped"); };
async function publish(dir, name, data) {
  const dest = path.join(dir, name);
  const tmp = path.join(dir, "." + name + "." + randomUUID());
  await fs.writeFile(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  // Parent reads only atomically published complete reply. No target overwrites.
  try { await fs.link(tmp, dest); } finally { await fs.unlink(tmp); }
}

// Returning would let OMP continue startup. Keep factory pending; the parent
// owns the bounded isolated child lifetime and terminates the whole probe
// process tree after receipt. The host guard blocks process.exit: do not bypass.
export default async function _desktopRuntimeContractProbe() {
  let session;
  const root = E.OMP_DESKTOP_CONTRACT_ROOT;
  const nonce = E.OMP_DESKTOP_CONTRACT_NONCE;
  if (!root || !nonce) return waitForParent();
  const ctl = path.join(root, "exchange");
  const deadline = Date.now() + 90000;
  try {
    session = await ProbeSession.create({ root, nonce, stock });
    await publish(ctl, "ready.json", { schema: SCHEMA, nonce, pid: process.pid });
    let seq = 0;
    for (;;) {
      if (Date.now() >= deadline) throw new Error("deadline");
      const next = seq + 1;
      const name = String(next).padStart(4, "0");
      let text;
      try { text = await fs.readFile(path.join(ctl, "request-" + name + ".json"), "utf8"); }
      catch (error) { if (error.code !== "ENOENT") throw error; await delay(15); continue; }
      if (Buffer.byteLength(text) > 16384) throw new Error("oversized request");
      const message = JSON.parse(text);
      if (message.seq !== next || message.nonce !== nonce) throw new Error("bad request identity");
      const result = await session.dispatch(message);
      await publish(ctl, "reply-" + name + ".json", result);
      seq = next;
      if (message.op === "finish") break;
    }
  } catch {
    // No raw exception/config paths/credentials in receipts or logs.
    try { await publish(ctl, "failed.json", { schema: SCHEMA, nonce, failure: "contract-unconfirmed" }); } catch {}
  } finally { session?.close(); }
  return waitForParent();
}
