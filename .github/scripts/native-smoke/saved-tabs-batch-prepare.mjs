import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const H = "ff5a67d6020ded25e6c49de127ac503c659fd9e2"
const B = "9849bafb150ffb2714e02f878145dad0300d69b3"
const T = "004c8a34a7f35d1ef035364d55397c47d751b101"
const product = join(process.cwd(), "product")
const fixture = fileURLToPath(new URL("./saved-tabs-batch-fixture.tsx", import.meta.url))
const git = (...args) => execFileSync("git", ["-C", product, ...args], { encoding: "utf8" }).trimEnd()
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const read = (path) => readFileSync(join(product, path))
const put = (path, data) => writeFileSync(join(product, path), data)
const replace = (text, before, after) => {
  assert.equal(text.split(before).length, 2, "one exact overlay site")
  return text.replace(before, after)
}
const originals = {
  "src/main.tsx": "acda4ee7ec4be3c83b89b5829b1931ffed4ebf254ae3f3b38a6f90557b8fbe15",
  "src/api.ts": "d9f7214a6256c49abf77d4a267b71c055f8d70c77d23054c8a3e39c39050d9cc",
  "src-tauri/src/main.rs": "d17155567a72350cb8c6c6ea76d95b4fa78429fecdc4f6b58103982c387169fa",
  "src-tauri/tauri.conf.json": "cffdc2d31bc7d1add556dae89adbba8f5b288cd5d0fd58e550e10560849c541d",
  "src-tauri/capabilities/default.json": "103d91e107f6e3cc78b90371e53f24743f33499a72d18f5f36f876454c60dc0d",
}
const unchanged = {
  "src/SavedWorkTabsPanel.tsx": "aba2a9f1817d18cd3290df97686de147f93171892cbefbc44a124ee5f21b8b22",
  "src/SavedWorkTabsChooser.tsx": "b1dd25b47573b6787718a9b4fc8792e8932b75663610905c96fa7cf1cf9b7aa8",
  "src/closedSavedTab.ts": "e88a5a613f34a331aa7f0c26c57917b0a9a2863dbb65f92bcfaa135060e4ad60",
  "vite.config.ts": "e709c8a5a7b77bb2a252e405ad8f13007ad1611a69e2ca4a50d78493862e4389",
  ".github/scripts/native-smoke/host.mjs": "683dbe031298ffe35d25463f718ad44c2afcea042b2efdff3f46961543a4b11f",
}
const oldHash = "a70bc51f110fcdfb52bdab38863cf01ecd5c9491b39480e265ce195a83081c39"
const overlayPaths = [...Object.keys(originals), "src/proofOldSavedTab.ts", "proof-vite.config.ts"]
const out = "saved-tabs-proof-overlay.json"
const generatedHost = "saved-tabs-proof-host.generated.mjs"

assert.equal(git("rev-parse", "HEAD"), H)
assert.equal(git("rev-parse", "HEAD^{tree}"), T)
assert.equal(git("show", "-s", "--format=%P", "HEAD"), B)
for (const [file, hash] of Object.entries(unchanged)) assert.equal(sha(read(file)), hash, file)
function verify() {
  const receipt = JSON.parse(readFileSync(out, "utf8"))
  assert.equal(receipt.source, H)
  assert.equal(receipt.tree, T)
  assert.equal(receipt.base, B)
  assert.deepEqual(Object.keys(receipt.overlay).sort(), overlayPaths.slice().sort())
  for (const [file, hash] of Object.entries(receipt.overlay)) assert.equal(sha(read(file)), hash, file)
  assert.equal(sha(readFileSync(generatedHost)), receipt.generatedHost)
  assert.equal(sha(read("src/proofOldSavedTab.ts")), oldHash)
  assert.deepEqual(git("diff", "--name-only", "HEAD").split("\n").sort(), Object.keys(originals).sort())
  assert.equal(git("ls-files", "--others", "--exclude-standard"), "proof-vite.config.ts\nsrc/proofOldSavedTab.ts")
}
if (process.argv[2] === "--verify") verify()
else {
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "")
  for (const [file, hash] of Object.entries(originals)) assert.equal(sha(read(file)), hash, file)
  const old = execFileSync("git", ["-C", product, "show", B + ":src/closedSavedTab.ts"])
  assert.equal(sha(old), oldHash)
  put("src/proofOldSavedTab.ts", old)
  put("src/main.tsx", readFileSync(fixture))
  // Product xterm plugins require terminal imports, deliberately absent here.
  put("proof-vite.config.ts", 'import { defineConfig } from "vite"\nimport react from "@vitejs/plugin-react"\nexport default defineConfig({ plugins: [react()] })\n')
  // Deliberately deny the capture call and count any attempted call in the fixture.
  put("src/api.ts", replace(read("src/api.ts").toString("utf8"),
    '  return invoke("capture_saved_work_tab_stamps", { requests })',
    '  window.dispatchEvent(new CustomEvent("saved-tabs-proof-capture", { detail: requests.length }))\n  return Promise.reject(new Error("proof denies capture"))'))
  // Minimal native WebView shell: no OMP, plugins, provider calls, command or application profile.
  put("src-tauri/src/main.rs", 'fn main() { tauri::Builder::default().run(tauri::generate_context!()).expect("proof shell"); }\n')
  const config = JSON.parse(read("src-tauri/tauri.conf.json"))
  config.identifier = "com.ompdesk.savedtabsproof"
  config.plugins = {}
  put("src-tauri/tauri.conf.json", JSON.stringify(config, null, 2) + "\n")
  const acl = JSON.parse(read("src-tauri/capabilities/default.json"))
  acl.permissions = ["core:default"]
  put("src-tauri/capabilities/default.json", JSON.stringify(acl, null, 2) + "\n")

  // Extend only the exact existing native transport's key mapping. Do not change
  // its loopback ownership, WebView identification, capture or cleanup checks.
  let host = read(".github/scripts/native-smoke/host.mjs").toString("utf8")
  host = replace(host, "const key = chord === 'Control+Shift+F6' ? 'F6' : chord",
    "const key = chord === 'Control+Shift+F6' ? 'F6' : chord === 'Space' ? ' ' : chord")
  host = replace(host, "{ Enter: 13, Escape: 27, F6: 117 }[key]",
    "{ Enter: 13, Escape: 27, F6: 117, ' ': 32, Tab: 9, End: 35, Home: 36 }[key]")
  host = replace(host, "type, key, code: key, windowsVirtualKeyCode: vk,",
    "type, key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: vk,")
  host = replace(host, "text: type === 'keyDown' && key === 'Enter' ? '\\r' : ''",
    "text: type === 'keyDown' ? (key === 'Enter' ? '\\r' : key === ' ' ? ' ' : '') : ''")
  host = replace(host, "{ Enter: 'Return', Escape: 'Escape', 'Control+Shift+F6': 'ctrl+shift+F6' }[key]",
    "{ Enter: 'Return', Escape: 'Escape', 'Control+Shift+F6': 'ctrl+shift+F6', Space: 'space', Tab: 'Tab', End: 'End', Home: 'Home' }[key]")
  writeFileSync(generatedHost, host, { flag: "wx" })
  const receipt = {
    source: H, tree: T, base: B,
    proofOnly: true,
    overlay: Object.fromEntries(overlayPaths.map((file) => [file, sha(read(file))])),
    unchanged, generatedHost: sha(host),
  }
  writeFileSync(out, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" })
  verify()
}
console.log("Exact product components and declared proof overlay verified")
