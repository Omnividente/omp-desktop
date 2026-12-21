import assert from "node:assert/strict"
import { createHash } from "node:crypto"

// Only the next candidate above this exact immutable stable release is admitted.
export const BASE_IDENTITY = Object.freeze({
  tag: "v0.11.2",
  version: "0.11.2",
  commit: "de4d9ec0d00ba65a93eea39463e467053c813ff7",
  tagObjectSha: "578b89e32cdb0ca03e900a2c8b6cfe19f35633f4",
  releaseId: 479572152,
})
export const TARGET_VERSION = "0.11.3"
export const TARGET_TAG = `v${TARGET_VERSION}`

// Parse the line-oriented os-release data, not shell code. Retain only the
// two identity fields: malformed/ambiguous values must never become evidence.
export function normalAppImageHost(release, arch) {
  const values = new Map()
  for (const line of release.split(/\r?\n/)) {
    if (/^[ \t]*(?:#.*)?$/.test(line)) continue
    const pair = /^([A-Z_][A-Z_0-9]*)=(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|((?:[^\s'"\\]|\\.)*))$/.exec(
      line,
    )
    if (!pair) {
      values.clear()
      break
    }
    const [, key, quoted, single, bare] = pair
    if (key !== "ID" && key !== "VERSION_ID") continue
    const value = quoted ?? single ?? bare
    const allowed = key === "ID" ? /^[a-z0-9._-]{1,32}$/ : /^[0-9.]{1,16}$/
    values.set(key, !values.has(key) && allowed.test(value) ? value : null)
  }
  const id = values.get("ID") ?? null
  const versionId = values.get("VERSION_ID") ?? null
  return {
    id,
    versionId,
    arch: /^[a-z0-9_]{1,16}$/.test(arch) ? arch : null,
    admitted: id === "ubuntu" && versionId === "22.04" && arch === "x64",
  }
}

// Treat a response as data until both its byte budget and pinned digest pass.
export async function readPinnedInstaller(response, { maxBytes, digest }) {
  assert(Number.isSafeInteger(maxBytes) && maxBytes > 0, "Invalid installer byte limit")
  assert(/^[a-f0-9]{64}$/.test(digest), "Invalid installer digest pin")
  const declared = response.headers.get("content-length")
  if (
    response.status !== 200 ||
    !response.body ||
    (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes))
  ) {
    await response.body?.cancel().catch(() => {})
    throw new Error("Installer response failed status or byte limit checks")
  }
  const chunks = []
  const hash = createHash("sha256")
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    assert(size <= maxBytes, "Installer response exceeded byte limit")
    hash.update(chunk)
    chunks.push(chunk)
  }
  assert.equal(hash.digest("hex"), digest, "Installer digest does not match pin")
  return Buffer.concat(chunks, size)
}

export function webviewValue(response) {
  assert(
    !response.exceptionDetails && response.result?.subtype !== "error",
    "Native WebView evaluation failed",
  )
  return response.result?.value
}

// The caller supplies a local function literal. Selector, preferences and
// fixture values travel as CDP CallArguments and never enter its source text.
export async function callWebviewFunction(send, objectId, fn, values) {
  const response = await send("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: Function.prototype.toString.call(fn),
    arguments: values.map((value) => ({ value })),
    awaitPromise: true,
    returnByValue: true,
  })
  return webviewValue(response)
}
