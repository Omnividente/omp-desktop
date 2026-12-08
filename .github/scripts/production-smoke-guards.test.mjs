import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { Session } from "node:inspector/promises"
import test from "node:test"
import {
  BASE_IDENTITY,
  callWebviewFunction,
  readPinnedInstaller,
  TARGET_TAG,
  TARGET_VERSION,
} from "./production-smoke-guards.mjs"
import { compareStableVersions } from "./run-updater-e2e.mjs"

test("pins the stable, diagnostic and candidate versions for the same release cycle", async () => {
  assert.equal(BASE_IDENTITY.tag, `v${BASE_IDENTITY.version}`)
  assert.notEqual(BASE_IDENTITY.tag, TARGET_TAG)
  assert.equal(TARGET_TAG, `v${TARGET_VERSION}`)
  assert(compareStableVersions(TARGET_VERSION, BASE_IDENTITY.version) > 0)
  assert.match(BASE_IDENTITY.commit, /^[a-f0-9]{40}$/)
  assert.match(BASE_IDENTITY.tagObjectSha, /^[a-f0-9]{40}$/)
  assert(Number.isSafeInteger(BASE_IDENTITY.releaseId) && BASE_IDENTITY.releaseId > 0)
  const source = await readFile(new URL("../../src-tauri/src/updater_e2e.rs", import.meta.url), "utf8")
  const probe = source.match(/^const PRODUCTION_PROBE_VERSION: &str = "([^"]+)";$/m)
  assert.equal(probe?.[1], BASE_IDENTITY.version, "Rust diagnostic floor differs from stable")
})

test("locks compatible Rust and JavaScript Tauri packages before packaging", async () => {
  const [npmLock, cargoLock] = await Promise.all([
    readFile(new URL("../../package-lock.json", import.meta.url), "utf8"),
    readFile(new URL("../../src-tauri/Cargo.lock", import.meta.url), "utf8"),
  ])
  const cargoVersions = new Map(
    Array.from(
      cargoLock.matchAll(
        /^\[\[package\]\]\r?\nname = "(tauri(?:-plugin-[a-z-]+)?)"\r?\nversion = "([^"]+)"$/gm,
      ),
      ([, name, version]) => [name, version],
    ),
  )
  const { packages } = JSON.parse(npmLock)
  const apiVersion = packages["node_modules/@tauri-apps/api"].version
  const minor = (version) => version.match(/^\d+\.\d+/)?.[0]
  assert.equal(minor(apiVersion), minor(cargoVersions.get("tauri")), "Tauri API minor versions differ")
  for (const name of Object.keys(packages[""].dependencies)) {
    if (!name.startsWith("@tauri-apps/plugin-")) continue
    const rustName = name.replace("@tauri-apps/", "tauri-")
    assert.equal(packages[`node_modules/${name}`].version, cargoVersions.get(rustName), name)
  }
})

const fixture = Buffer.from("Text fixture – проверка\n", "utf8")
const digestOf = (value) => createHash("sha256").update(value).digest("hex")
const pin = { maxBytes: fixture.length, digest: digestOf(fixture) }

function chunks(...values) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const value of values) controller.enqueue(value)
        controller.close()
      },
    }),
  )
}

test("accepts only the expected complete bytes, with or without a length header", async () => {
  const declared = { headers: { "content-length": String(fixture.length) } }
  assert.deepEqual(await readPinnedInstaller(new Response(fixture, declared), pin), fixture)
  assert.deepEqual(
    await readPinnedInstaller(chunks(fixture.subarray(0, 8), fixture.subarray(8)), pin),
    fixture,
  )
})

test("rejects declared oversize and stops reading an over-budget response stream", async () => {
  await assert.rejects(
    readPinnedInstaller(new Response(fixture, { headers: { "content-length": "4096" } }), pin),
    /byte limit/,
  )
  let cancelled = false
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(fixture)
      controller.enqueue(Buffer.from(" "))
    },
    cancel() {
      cancelled = true
    },
  })
  await assert.rejects(readPinnedInstaller(new Response(stream), pin), /byte limit/)
  assert.equal(cancelled, true)
})

test("rejects mismatching content and non-success status before use", async () => {
  await assert.rejects(
    readPinnedInstaller(new Response(Buffer.from("Different text")), pin),
    /digest does not match/,
  )
  await assert.rejects(readPinnedInstaller(new Response(null, { status: 404 }), pin), /status/)
})

async function withIsolatedInspector(run) {
  // In-process V8 session only: no debug server or connection to a user browser.
  const session = new Session()
  session.connect()
  try {
    const send = session.post.bind(session)
    const response = await send("Runtime.evaluate", { expression: "globalThis" })
    return await run(send, response.result.objectId)
  } finally {
    session.disconnect()
  }
}

test("round-trips Unicode, quotes and structured arguments through the runtime protocol", async () => {
  const values = ['Проект "Север"', ["Line 1\nLine 2", "日本語"], { dark: true }]
  const result = await withIsolatedInspector((send, objectId) =>
    callWebviewFunction(send, objectId, (title, lines, settings) => ({ title, lines, settings }), values),
  )
  assert.deepEqual(result, { title: values[0], lines: values[1], settings: values[2] })
})

test("rejects an evaluation exception instead of treating it as an observation", async () => {
  await assert.rejects(
    withIsolatedInspector((send, objectId) =>
      callWebviewFunction(send, objectId, () => { throw new Error("fixture unavailable") }, []),
    ),
    /Native WebView evaluation failed/,
  )
})
