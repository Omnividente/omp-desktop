import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Session } from "node:inspector/promises"
import test from "node:test"
import {
  BASE_IDENTITY,
  callWebviewFunction,
  normalAppImageHost,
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

test("admits only unambiguous Jammy x64 facts, without interpreting shell text", () => {
  const expected = { id: "ubuntu", versionId: "22.04", arch: "x64", admitted: true }
  for (const quote of ["", "'", '"']) {
    const source = `# ID=not-used\r\nID=${quote}ubuntu${quote}\r\nVERSION_ID=${quote}22.04${quote}\r\nID_LIKE=debian`
    assert.deepEqual(normalAppImageHost(source, "x64"), expected)
  }
  const jammy = 'ID=ubuntu\nVERSION_ID="22.04"'
  for (const source of [
    "",
    "ID=ubuntu",
    "ID_LIKE=ubuntu\nVERSION_ID=22.04",
    "ID=debian\nVERSION_ID=22.04",
    "ID=ubuntu\nVERSION_ID=24.04",
    jammy + "\nID=ubuntu",
    'VERSION_ID="22.04"\n' + jammy,
    jammy + "\nID =debian",
    'NAME="incomplete\n' + jammy,
    'ID="ubuntu\nVERSION_ID=22.04',
    "ID=$(echo ubuntu)\nVERSION_ID=22.04",
    "ID=ubuntu\nVERSION_ID=22.04-extra",
  ]) {
    assert.equal(normalAppImageHost(source, "x64").admitted, false)
  }
  assert.equal(normalAppImageHost(jammy, "arm64").admitted, false)
  const unsafe = normalAppImageHost(`ID=ubuntu\nVERSION_ID="${"private".repeat(100)}"`, "bad/arch")
  assert.deepEqual(unsafe, { id: "ubuntu", versionId: null, arch: null, admitted: false })
})

// Use the shipped CLI entry, the actual OS file and no assets/token. Receipt lookup
// is the stopping point for admitted hosts; nothing is available to install or run.
test("normal AppImage checks the actual host before setup; updater still reaches receipt", async (t) => {
  if (!["linux", "win32"].includes(process.platform)) return t.skip("No production scenario here")
  const temp = await realpath(await mkdtemp(join(tmpdir(), "omp-appimage-host-")))
  t.after(() => rm(temp, { recursive: true, force: true }))
  for (const mode of process.platform === "win32" ? ["updater"] : ["normal", "updater"]) {
    const evidence = join(temp, mode)
    const work = join(temp, mode + "-scenario")
    await mkdir(evidence)
    const script = fileURLToPath(new URL("./run-production-native-smoke.mjs", import.meta.url))
    const run = spawnSync(process.execPath, [script], {
      env: {
        ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
        GITHUB_ACTIONS: "true",
        RUNNER_ENVIRONMENT: "github-hosted",
        RUNNER_TEMP: temp,
        GITHUB_SHA: "a".repeat(40),
        PRODUCTION_HARNESS_SHA: "a".repeat(40),
        PRODUCTION_NATIVE_MODE: mode,
        PRODUCTION_SMOKE_WORK_DIR: work,
        PRODUCTION_EVIDENCE_DIR: evidence,
      },
      timeout: 10000,
    })
    assert.ifError(run.error)
    assert.equal(run.status, 1)
    const proof = JSON.parse(
      await readFile(join(evidence, "production-native-result.json"), "utf8"),
    )
    let stage = "receipt"
    if (mode === "normal") {
      const release = await readFile("/etc/os-release", "utf8").catch(() => "")
      const host = normalAppImageHost(release, process.arch)
      assert.deepEqual(proof.linuxHost, host)
      if (!host.admitted) {
        stage = "normal-appimage-host"
        await assert.rejects(readdir(work), { code: "ENOENT" })
      }
    } else assert.equal(Object.hasOwn(proof, "linuxHost"), false)
    assert.equal(proof.status, "FAIL")
    assert.equal(proof.failure.stage, stage)
    assert.deepEqual(proof.launches, [])
    assert.deepEqual(proof.installers, [])
  }
})
