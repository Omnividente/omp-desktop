// Desktop-owned synthetic MCP capability probe core. No provider, network or live config.
// The production probe imports stock runtime exports in stock-extension.mjs.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

export const SCHEMA = 2;
export const FILES = ["agent/mcp.json", "agent/.mcp.json", "project/.omp/mcp.json", "project/.omp/.mcp.json", "project/mcp.json", "project/.mcp.json"];
const IDS = ["u0", "u1", "p0", "p1", "p2", "p3"];
const PREFIX = "omp-desktop-cap-probe";
const ORDER = [2, 3, 0, 1, 4, 5]; // Stock builtin provider is higher priority than standalone fallback.
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const origin = process.env.OMP_DESKTOP_CONTRACT_ORIGIN ?? "https://probe.invalid/";
assert.ok(origin === "https://probe.invalid/" || /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/$/.test(origin));
const demo = (key, enabled = true) => ({ type: "http", url: origin + key, enabled });
const fixtureName = (s) => PREFIX + "-" + s;
const nonceName = (s) => /^[a-f0-9]{32}$/.test(s);
const ownPath = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

export function fixtureDocuments() {
  const docs = FILES.map((_, i) => ({
    witness: { source: i, preserve: true },
    mcpServers: {
      [fixtureName("order")]: demo("order-" + i),
      [fixtureName("only-" + i)]: demo("only-" + i),
      [fixtureName("fallthrough")]: demo("fallthrough-" + i),
    },
  }));
  // The disabled winning project entry must not expose the active user alias.
  docs[2].mcpServers[fixtureName("shadow-disabled")] = demo("shadow-disabled-project", false);
  docs[0].mcpServers[fixtureName("shadow-disabled")] = demo("shadow-disabled-user");
  docs[2].mcpServers[fixtureName("forced")] = demo("forced-project", false);
  docs[2].mcpServers[fixtureName("denied")] = demo("denied-project", true);
  docs[0].enabledServers = [fixtureName("forced"), fixtureName("denied")];
  docs[0].disabledServers = [fixtureName("denied")];
  // Every pair witnesses native/hidden/standalone precedence, not just
  // the first winner of a name copied to all six paths.
  for (let i = 0; i < FILES.length; i++) {
    for (let j = i + 1; j < FILES.length; j++) {
      const suffix = "pair-" + i + "-" + j;
      docs[i].mcpServers[fixtureName(suffix)] = demo(suffix + "-" + i);
      docs[j].mcpServers[fixtureName(suffix)] = demo(suffix + "-" + j);
    }
  }
  return docs;
}

// Pure fixture contract: only our controlled names enter the receipt.
export function checkDiscovery(result, includeProject, files) {
  assert.ok(result && typeof result.configs === "object" && typeof result.sources === "object");
  const configs = result.configs;
  const url = (suffix) => configs[fixtureName(suffix)]?.url;
  const got = {};
  const expect = (suffix, expectedUrl, index) => {
    const k = fixtureName(suffix);
    if (expectedUrl === null) {
      assert.equal(Object.prototype.hasOwnProperty.call(configs, k), false, "unexpected effective fixture " + suffix);
      return;
    }
    assert.equal(url(suffix), origin + expectedUrl, "fixture precedence " + suffix);
    const source = result.sources[k];
    assert.ok(source && typeof source === "object", "missing source metadata");
    if (files) {
      assert.equal(source.level, index < 2 ? "user" : "project");
      assert.equal(path.resolve(source.path), path.resolve(files[index]), "fixture source");
    }
    got[suffix] = expectedUrl;
  };
  expect("order", includeProject ? "order-2" : "order-0", includeProject ? 2 : 0);
  expect("fallthrough", includeProject ? "fallthrough-2" : "fallthrough-0", includeProject ? 2 : 0);
  expect("shadow-disabled", includeProject ? null : "shadow-disabled-user", 0);
  expect("forced", includeProject ? "forced-project" : null, 2);
  expect("denied", null);
  for (let i = 0; i < FILES.length; i++) {
    expect("only-" + i, includeProject || i < 2 ? "only-" + i : null, i);
    for (let j = i + 1; j < FILES.length; j++) {
      const suffix = "pair-" + i + "-" + j;
      const winner = ORDER.find((x) => (x === i || x === j) && (includeProject || x < 2));
      expect(suffix, winner === undefined ? null : suffix + "-" + winner, winner);
    }
  }
  const keys=Object.keys(got).map(fixtureName).sort();
  assert.deepEqual(Object.keys(configs).sort(),keys,"unexpected effective source");
  assert.deepEqual(Object.keys(result.sources).sort(),keys,"unexpected source metadata");
  return got;
}

export class ProbeSession {
  static async create({ root, nonce, stock, platform = process.platform }) {
    assert.ok(nonceName(nonce) && path.isAbsolute(root));
    const canonical = await fs.realpath(root);
    assert.equal(root, canonical, "fixture root must be canonical");
    assert.equal(await fs.readFile(path.join(root, "marker"), "utf8"), nonce);
    const files = FILES.map((f) => path.join(root, ...f.split("/")));
    for (const f of files) {
      assert.ok(ownPath(root, f));
      assert.ok((await fs.lstat(f)).isFile());
      assert.equal(await fs.realpath(f), f, "fixture alias not allowed at rest");
    }
    const agent = path.join(root, "agent");
    const project = path.join(root, "project");
    // Stock path exports must agree before discovery/writer is invoked.
    assert.equal(path.resolve(stock.getAgentDir()), agent);
    assert.equal(stock.getMCPConfigPath("user", project), files[0]);
    assert.equal(stock.getMCPConfigPath("project", project), files[2]);
    for (const f of ["tryAcquireFileLock", "isFileLockHeld", "addMCPServer", "updateMCPServer", "removeMCPServer", "setServerDisabled", "loadAllMCPConfigs"]) assert.equal(typeof stock[f], "function");
    return new ProbeSession({ root, nonce, stock, files, project, platform });
  }
  constructor({ root, nonce, stock, files, project, platform }) {
    Object.assign(this, { root, nonce, stock, files, project, platform });
    this.held = new Map(); this.writer = undefined; this.seq = 0;
  }
  key(index, flavor = "direct") {
    assert.ok(Number.isInteger(index) && index >= 0 && index < this.files.length);
    const file = this.files[index];
    if (this.platform !== "win32") { assert.equal(flavor, "direct"); return file; }
    assert.ok(flavor === "ordinary" || flavor === "verbatim");
    const ordinary = file.startsWith("\\\\?\\") ? file.slice(4) : file;
    assert.match(ordinary, /^[A-Za-z]:\\/);
    return flavor === "ordinary" ? ordinary : path.win32.toNamespacedPath(ordinary);
  }
  async hashes() { return Promise.all(this.files.map(async (f) => sha(await fs.readFile(f)))); }
  async dispatch(message) {
    assert.equal(message.schema, SCHEMA);
    assert.equal(message.nonce, this.nonce);
    assert.equal(message.seq, ++this.seq, "replayed / out-of-order probe command");
    const reply = (data) => ({ schema: SCHEMA, nonce: this.nonce, seq: message.seq, op: message.op, ...data });
    switch (message.op) {
      case "hello":
        return reply({ pid: process.pid, executable: process.execPath, nativeBuildLabel: this.stock.nativeBuildLabel?.() ?? null, bundlePath: this.stock.bundlePath ?? null, nativePackagePath: this.stock.nativePackagePath ?? null, nativeLeafPath: this.stock.nativeLeafPath ?? null, platform: this.platform, files: FILES });
      case "fingerprint":
        return reply({ hashes: await this.hashes() });
      case "hold": {
        const f = this.key(message.index, message.flavor);
        assert.equal(this.held.has(f), false);
        const handle = this.stock.tryAcquireFileLock(f);
        assert.ok(handle && typeof handle.release === "function", "stock expected free");
        this.held.set(f, handle);
        assert.equal(this.stock.isFileLockHeld(f), true);
        return reply({ held: true });
      }
      case "release": {
        const f = this.key(message.index, message.flavor);
        const handle = this.held.get(f); assert.ok(handle);
        handle.release(); this.held.delete(f);
        assert.equal(this.stock.isFileLockHeld(f), false);
        return reply({ released: true });
      }
      case "probe": {
        const f = this.key(message.index, message.flavor);
        const held = this.stock.isFileLockHeld(f);
        const handle = this.stock.tryAcquireFileLock(f);
        const acquired = handle !== null;
        if (handle) handle.release();
        assert.equal(acquired, !held, "inconsistent stock lease observation");
        return reply({ held, acquired });
      }
      case "discovery": {
        assert.equal(typeof message.includeProject, "boolean");
        const result = await this.stock.loadAllMCPConfigs(this.project, { filterExa: false, filterBrowser: false, enableProjectConfig: message.includeProject });
        return reply({ effective: checkDiscovery(result, message.includeProject, this.files) });
      }
      case "writer-start": {
        assert.ok(!this.writer || this.writer.state !== "pending");
        const f = this.key(message.index, message.flavor);
        const name = fixtureName("writer");
        const command = message.writer;
        assert.ok(["add", "update", "remove", "disable"].includes(command));
        const op = command === "add" ? () => this.stock.addMCPServer(f, name, demo("writer-add"))
          : command === "update" ? () => this.stock.updateMCPServer(f, name, demo("writer-update"))
          : command === "remove" ? () => this.stock.removeMCPServer(f, name)
          : () => this.stock.setServerDisabled(f, name, true);
        this.writer = { state: "pending", command, index: message.index };
        Promise.resolve().then(op).then(() => { this.writer.state = "ok"; }, (error) => {
          // A true native busy response (not unrelated startup/parse/write
          // failure) must bind the exact contested normalized lock path.
          const prefix = "Failed to acquire lock for " + f + " after ";
          const message = error instanceof Error ? error.message : "";
          this.writer.state = message.startsWith(prefix) && /^[1-9]\d* attempts$/.test(message.slice(prefix.length)) ? "busy" : "failed";
        });
        return reply({ started: true });
      }
      case "writer-poll":
        assert.ok(this.writer);
        return reply({ writerState: this.writer.state, writer: this.writer.command, index: this.writer.index, hashes: await this.hashes() });
      case "finish":
        assert.equal(this.held.size, 0);
        assert.ok(!this.writer || this.writer.state !== "pending");
        return reply({ finished: true });
      default:
        throw new Error("unsupported probe command");
    }
  }
  close() {
    for (const handle of this.held.values()) handle.release();
    this.held.clear();
  }
}

export { fixtureName, demo };
