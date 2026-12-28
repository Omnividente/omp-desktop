import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import test from "node:test"
import { createProductionEvidenceTransport } from "./production-evidence-transport.mjs"

const project = "Omnividente/omp-desktop"
const api = `https://api.github.com/repos/${project}/actions`
const role = "production-normal-nsis-clean-startup"
const name = `production-receipt-51-2-${role}`
const list = `${api}/runs/51/artifacts?per_page=2&name=${name}`
const individual = `${api}/artifacts/701`
const archivePath = `${individual}/zip`
const runPath = `/repos/${project}/actions/runs/51/attempts/2/jobs?per_page=2&page=1`
const stepPath = `/repos/${project}/actions/jobs/101/steps/11/logs`
const token = "FAKE_CREDENTIAL_FOR_TEST_ONLY"
const storage = "approved-storage.example"
const storageHost = (id) => `productionresultssa${id}.blob.core.windows.net`
const fixtureDeliveryHosts = {
  step: [7, 13, 18].map(storageHost),
  archive: [7, 9, 13, 14, 16, 18].map(storageHost),
  manifest: ["release-assets.githubusercontent.com"],
}
const signed = `https://${storage}/signed/file?temporary=FAKE_LOCATION_PROOF`
const expires = "2026-12-20T00:00:00Z"
const eligible = { repositoryId: 11, harnessSha: "a".repeat(40) }
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const jsonReceipt = '{"schemaVersion":1,"role":"synthetic"}'
const entry = "promotion-receipt.json"

function zip(entries, compression = "ZIP_DEFLATED") {
  const script = [
    "import io, json, stat, sys, zipfile",
    "config = json.load(sys.stdin)",
    "stream = io.BytesIO()",
    "with zipfile.ZipFile(stream, 'w') as archive:",
    "    for spec in config['entries']:",
    "        member = zipfile.ZipInfo(spec['name'])",
    "        member.compress_type = getattr(zipfile, config['compression'])",
    "        member.external_attr = spec.get('mode', stat.S_IFREG | 0o644) << 16",
    "        archive.writestr(member, spec['text'])",
    "sys.stdout.buffer.write(stream.getvalue())",
  ].join("\n")
  const result = spawnSync("python3", ["-I", "-B", "-c", script], {
    input: JSON.stringify({ entries, compression }),
  })
  assert.equal(result.status, 0)
  return result.stdout
}

const normalZip = zip([{ name: entry, text: jsonReceipt }])

function fixture({ bytes = normalZip, ...options } = {}) {
  const pin = { artifactId: 701, runId: 51, runAttempt: 2, role, name, sha256: sha256(bytes) }
  const metadata = {
    id: pin.artifactId,
    name,
    digest: `sha256:${pin.sha256}`,
    size_in_bytes: bytes.length,
    expired: false,
    expires_at: expires,
    archive_download_url: "https://ignored.example/this-is-not-a-trusted-route",
    workflow_run: {
      id: pin.runId,
      repository_id: eligible.repositoryId,
      head_repository_id: eligible.repositoryId,
      head_sha: eligible.harnessSha,
    },
  }
  const listing = { total_count: 1, artifacts: [structuredClone(metadata)] }
  const routes = new Map([
    [list, () => Response.json(listing)],
    [individual, () => Response.json(metadata)],
    [archivePath, () => new Response(null, { status: 302, headers: { location: signed } })],
    [signed, () => new Response(bytes, { headers: { "content-length": String(bytes.length) } })],
  ])
  const calls = []
  const transport = createProductionEvidenceTransport({
    token,
    redirectHosts: [storage],
    now: () => Date.parse(expires) - 1000,
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts })
      return routes.get(url)?.() ?? new Response(null, { status: 404 })
    },
    ...options,
  })
  return { pin, metadata, listing, routes, calls, transport }
}

const load = (f) => f.transport.readProductionReceiptArtifact(f.pin, eligible)

test("checks one successful marker-pinned artifact by exact run and ID before reading one JSON entry", async () => {
  const f = fixture()
  assert.deepEqual(await load(f), JSON.parse(jsonReceipt))
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    [list, individual, archivePath, signed],
  )
  for (const { opts } of f.calls.slice(0, 3)) {
    assert.equal(opts.headers.authorization, `Bearer ${token}`)
    assert.equal(opts.headers["x-github-api-version"], "2026-03-10")
    assert.equal(opts.method, "GET")
    assert.equal(opts.redirect, "manual")
  }
  assert.deepEqual(f.calls[3].opts.headers, { "accept-encoding": "identity" })
  assert.equal(f.calls[3].opts.method, "GET")
  assert.equal(f.calls[3].opts.redirect, "manual")
})

test("reads exact collector run and step routes; signed storage sees no token", async () => {
  const f = fixture()
  const run = `https://api.github.com${runPath}`
  const step = `https://api.github.com${stepPath}`
  f.routes.set(run, () => Response.json({ total_count: 0, jobs: [] }))
  f.routes.set(step, () => new Response(null, { status: 302, headers: { location: signed } }))
  f.routes.set(signed, () => new Response("canonical step bytes"))
  assert.deepEqual(await f.transport.requestJson(runPath), { total_count: 0, jobs: [] })
  assert.equal(
    (await f.transport.readStepLog(stepPath, { maxBytes: 64 })).toString(),
    "canonical step bytes",
  )
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    [run, step, signed],
  )
  assert(!("authorization" in f.calls[2].opts.headers))
})

test("rejects foreign, generic, and unpinned routes without requesting them", async () => {
  const f = fixture()
  for (const path of [
    `https://api.github.com${runPath}`,
    runPath.replace(project, "Other/omp-desktop"),
    runPath.replace("51", "9999999999999999"),
    runPath.replace("51", "051"),
    runPath.replace("page=1", "page=9"),
    runPath + "\n",
    runPath + "&filter=latest",
    `/repos/${project}/actions/runs/51/jobs?filter=latest`,
    `/repos/${project}/releases/latest`,
  ]) {
    await assert.rejects(f.transport.requestJson(path), /Unapproved/)
  }
  await assert.rejects(
    f.transport.readStepLog(stepPath.replace("/steps/11", ""), { maxBytes: 64 }),
    /Unapproved/,
  )
  await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 65537 }), /Unapproved/)
  assert.equal(f.calls.length, 0)
})

for (const [label, location, hosts] of [
  ["missing", null, [storage]],
  ["unreviewed by default", signed, undefined],
  ["foreign", "https://unreviewed.example/signed/file", [storage]],
  ["only a suffix match", `https://alias.${storage}/signed/file`, [storage]],
  ["HTTP", signed.replace("https", "http"), [storage]],
  ["with credentials", signed.replace("https://", "https://user:pass@"), [storage]],
  ["with a noncanonical port", signed.replace(storage, storage + ":443"), [storage]],
  ["relative", "/signed/file", [storage]],
]) {
  test(`rejects ${label} signed redirect before following it`, async () => {
    const f = fixture({ redirectHosts: hosts })
    f.routes.set(
      archivePath,
      () => new Response(null, { status: 302, headers: location ? { location } : {} }),
    )
    await assert.rejects(load(f), /redirect/)
    assert.equal(f.calls.length, 3)
  })
}

for (const account of [7, 13, 18]) {
  test(`injected role policy account ${account} serves logs and receipts but not release manifests`, async () => {
    const f = fixture({ redirectHosts: [], redirectHostsByKind: fixtureDeliveryHosts })
    const location = signed.replace(storage, `productionresultssa${account}.blob.core.windows.net`)
    const redirect = () => new Response(null, { status: 302, headers: { location } })
    f.routes.set(`https://api.github.com${stepPath}`, redirect)
    f.routes.set(location, () => new Response("log bytes"))
    assert.equal(
      (await f.transport.readStepLog(stepPath, { maxBytes: 64 })).toString(),
      "log bytes",
    )
    f.routes.set(archivePath, redirect)
    f.routes.set(location, () => new Response(normalZip))
    assert.deepEqual(await load(f), JSON.parse(jsonReceipt))

    f.routes.set(`https://api.github.com/repos/${project}/releases/assets/85`, redirect)
    await assert.rejects(
      f.transport.readPublishedManifestAsset({
        assetId: 85,
        maxBytes: 64,
        digest: `sha256:${sha256("manifest")}`,
      }),
      /manifest redirect host or URL is not approved/,
    )
    const downloads = f.calls.filter(({ url }) => url === location)
    assert.equal(downloads.length, 2)
    for (const { opts } of downloads)
      assert.deepEqual(opts.headers, { "accept-encoding": "identity" })
  })
}

test("explicit test policy keeps artifact-only accounts 9, 14 and 16 outside the step role", async () => {
  for (const account of [9, 14, 16]) {
    const f = fixture({ redirectHosts: [], redirectHostsByKind: fixtureDeliveryHosts })
    const location = signed.replace(storage, `productionresultssa${account}.blob.core.windows.net`)
    const redirect = () => new Response(null, { status: 302, headers: { location } })
    f.routes.set(`https://api.github.com${stepPath}`, redirect)
    await assert.rejects(
      f.transport.readStepLog(stepPath, { maxBytes: 64 }),
      /step redirect host or URL is not approved/,
    )
    assert.equal(f.calls.length, 1)

    f.routes.set(archivePath, redirect)
    f.routes.set(location, () => new Response(normalZip))
    assert.deepEqual(await load(f), JSON.parse(jsonReceipt))
    const downloads = f.calls.filter(({ url }) => url === location)
    assert.equal(downloads.length, 1)
    assert.deepEqual(downloads[0].opts.headers, { "accept-encoding": "identity" })
  }
})

test("step account 13 still rejects foreign and malformed signed locations", async () => {
  const host = "productionresultssa13.blob.core.windows.net"
  const location = `https://${host}/synthetic-container/opaque-step-log?temporary=FAKE_LOCATION_PROOF`
  for (const [url, error] of [
    [location.replace(host, "productionresultssa99.blob.core.windows.net"), /step redirect/],
    [location.replace(host, `alias.${host}`), /step redirect/],
    [location.replace(host, `${host}.example`), /step redirect/],
    [location.replace("https:", "http:"), /Invalid GitHub download redirect/],
    [location.replace(host, `${host}:443`), /Invalid GitHub download redirect/],
    [location.replace(host, `user:pass@${host}`), /Invalid GitHub download redirect/],
    [location + "#fragment", /Invalid GitHub download redirect/],
    ["/synthetic-container/opaque-step-log", /Invalid GitHub download redirect/],
  ]) {
    const f = fixture({ redirectHosts: [], redirectHostsByKind: fixtureDeliveryHosts })
    f.routes.set(
      `https://api.github.com${stepPath}`,
      () => new Response(null, { status: 302, headers: { location: url } }),
    )
    await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), error)
    assert.equal(f.calls.length, 1)
  }
})

test("step account 13 cannot forward credentials or cause a second redirect", async () => {
  const f = fixture({ redirectHosts: [], redirectHostsByKind: fixtureDeliveryHosts })
  const step = `https://api.github.com${stepPath}`
  const location =
    "https://productionresultssa13.blob.core.windows.net/synthetic-container/opaque-step-log?temporary=FAKE_LOCATION_PROOF"
  f.routes.set(step, () => new Response(null, { status: 302, headers: { location } }))
  f.routes.set(location, () => new Response(null, { status: 302, headers: { location: step } }))
  await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /status/)
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    [step, location],
  )
  assert.equal(f.calls[0].opts.headers.authorization, `Bearer ${token}`)
  assert.deepEqual(f.calls[1].opts.headers, { "accept-encoding": "identity" })
  for (const { opts } of f.calls) assert.equal(opts.redirect, "manual")
})

test("accepts a single authorized 303 for a step log or an artifact", async () => {
  const seeOther = () => new Response(null, { status: 303, headers: { location: signed } })
  const step = fixture()
  step.routes.set(`https://api.github.com${stepPath}`, seeOther)
  step.routes.set(signed, () => new Response("canonical step bytes"))
  assert.equal(
    (await step.transport.readStepLog(stepPath, { maxBytes: 64 })).toString(),
    "canonical step bytes",
  )
  assert.equal(step.calls.length, 2)
  assert(!("authorization" in step.calls[1].opts.headers))
  const artifact = fixture()
  artifact.routes.set(archivePath, seeOther)
  assert.deepEqual(await load(artifact), JSON.parse(jsonReceipt))
  assert.equal(artifact.calls.length, 4)
  assert(!("authorization" in artifact.calls[3].opts.headers))
})

test("rejects other redirect statuses before following Location", async () => {
  for (const status of [301, 307, 308]) {
    const f = fixture()
    f.routes.set(archivePath, () => new Response(null, { status, headers: { location: signed } }))
    await assert.rejects(load(f), /signed download redirect/)
    assert.equal(f.calls.length, 3)
  }
})

test("pins primitive upload values before yielding to the transport", async () => {
  const f = fixture()
  f.routes.set(list, () => {
    f.pin.artifactId = 702
    f.pin.runId = 52
    f.pin.sha256 = "f".repeat(64)
    return Response.json(f.listing)
  })
  assert.deepEqual(await load(f), JSON.parse(jsonReceipt))
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    [list, individual, archivePath, signed],
  )
})

test("refuses a second redirect and never follows a redirect for JSON metadata", async () => {
  const f = fixture()
  const again = () => new Response(null, { status: 303, headers: { location: signed } })
  f.routes.set(signed, again)
  await assert.rejects(load(f), /status/)
  assert.equal(f.calls.length, 4)
  f.routes.set(list, again)
  await assert.rejects(load(f), /status/)
  assert.equal(f.calls.length, 5)
})

test("redacts token and signed Location from a thrown fetch failure", async () => {
  let calls = 0
  const created = createProductionEvidenceTransport({
    token,
    redirectHosts: [storage],
    fetchImpl() {
      if (++calls === 1) return new Response(null, { status: 302, headers: { location: signed } })
      throw new Error(`untrusted adapter diagnostic ${token} at ${signed}`)
    },
  })
  await assert.rejects(
    created.readStepLog(stepPath, { maxBytes: 64 }),
    (error) => error.message === "GitHub evidence request failed" && error.cause === undefined,
  )
  assert.equal(calls, 2)
})

test("bounds a stalled request; a late response cannot cause another request", async () => {
  let calls = 0
  let signal
  let complete
  const created = createProductionEvidenceTransport({
    token,
    redirectHosts: [storage],
    timeoutMs: 10,
    fetchImpl(_, options) {
      calls++
      signal = options.signal
      return new Promise((resolve) => {
        complete = resolve
      })
    },
  })
  await assert.rejects(created.readStepLog(stepPath, { maxBytes: 64 }), /timed out/)
  assert(signal.aborted)
  complete(new Response(null, { status: 302, headers: { location: signed } }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
})

test("times out and cancels a stalled bounded response body", async () => {
  let signal
  let cancellations = 0
  const created = createProductionEvidenceTransport({
    token,
    timeoutMs: 10,
    fetchImpl(_, options) {
      signal = options.signal
      return new Response(
        new ReadableStream(
          {
            pull: () => new Promise(() => {}),
            cancel: () => {
              cancellations++
            },
          },
          { highWaterMark: 0 },
        ),
      )
    },
  })
  await assert.rejects(created.requestJson(runPath), /timed out/)
  assert(signal.aborted)
  assert.equal(cancellations, 1)
})

for (const kind of ["API metadata", "signed download"]) {
  test(`does not read a late ${kind} response after timeout`, async () => {
    let calls = 0
    let reads = 0
    let cancellations = 0
    let complete
    const late = new Response(
      new ReadableStream(
        {
          pull() {
            reads++
          },
          cancel() {
            cancellations++
          },
        },
        { highWaterMark: 0 },
      ),
    )
    const created = createProductionEvidenceTransport({
      token,
      timeoutMs: 10,
      redirectHosts: [storage],
      fetchImpl() {
        calls++
        if (kind === "signed download" && calls === 1) {
          return new Response(null, { status: 303, headers: { location: signed } })
        }
        return new Promise((resolve) => {
          complete = resolve
        })
      },
    })
    await assert.rejects(
      kind === "API metadata"
        ? created.requestJson(runPath)
        : created.readStepLog(stepPath, { maxBytes: 64 }),
      /timed out/,
    )
    complete(late)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(reads, 0)
    assert.equal(cancellations, 1)
  })
}

test("sanitizes a malformed metadata error without returning or quoting the body", async () => {
  const f = fixture()
  f.routes.set(list, () => new Response(token))
  await assert.rejects(
    load(f),
    (error) =>
      error.message === "Invalid GitHub evidence metadata response" && error.cause === undefined,
  )
  assert.equal(f.calls.length, 1)
})

test("bounds body streams even when no Content-Length is present", async () => {
  const f = fixture()
  f.routes.set(
    `https://api.github.com${stepPath}`,
    () => new Response(null, { status: 302, headers: { location: signed } }),
  )
  const replies = [
    new Response("data", { headers: { "content-length": "500" } }),
    new Response(new Uint8Array(65)),
    new Response("data", { headers: { "content-length": "6" } }),
    new Response("data", { headers: { "content-encoding": "gzip" } }),
  ]
  for (const reply of replies) {
    f.routes.set(signed, () => reply)
    await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /body|size/)
  }
})

for (const [label, change] of [
  ["missing artifact", (f) => (f.listing.artifacts = [])],
  ["duplicate name", (f) => (f.listing.total_count = 2)],
  ["wrong artifact ID", (f) => f.metadata.id++],
  ["wrong artifact name", (f) => (f.metadata.name += "-other")],
  ["wrong artifact digest", (f) => (f.metadata.digest = `sha256:${"f".repeat(64)}`)],
  ["absent artifact digest", (f) => delete f.metadata.digest],
  ["wrong run", (f) => f.metadata.workflow_run.id++],
  ["foreign repository", (f) => f.metadata.workflow_run.repository_id++],
  ["foreign head repository", (f) => f.metadata.workflow_run.head_repository_id++],
  ["wrong harness SHA", (f) => (f.metadata.workflow_run.head_sha = "b".repeat(40))],
  ["expired", (f) => (f.metadata.expired = true)],
  ["past expires_at", (f) => (f.metadata.expires_at = "2026-12-19T00:00:00Z")],
  ["oversized archive", (f) => (f.metadata.size_in_bytes = 256 * 1024 + 1)],
  ["metadata sizes disagree", (f) => f.metadata.size_in_bytes++],
]) {
  test(`rejects ${label} before the signed download`, async () => {
    const f = fixture()
    change(f)
    await assert.rejects(load(f), /artifact/i)
    assert(!f.calls.some(({ url }) => url === archivePath || url === signed))
  })
}

test("rejects a changed archive of the same size before ZIP parsing", async () => {
  const f = fixture()
  f.routes.set(signed, () => new Response(Buffer.alloc(normalZip.length)))
  await assert.rejects(load(f), /digest/)
})

test("rejects expiry during the archive request", async () => {
  let clockReads = 0
  const f = fixture({ now: () => Date.parse(expires) + (++clockReads === 3 ? 0 : -1000) })
  await assert.rejects(load(f), /expired/)
  assert.equal(f.calls.length, 4)
})

for (const [label, entries] of [
  ["missing expected file", [{ name: "unrelated.json", text: jsonReceipt }]],
  [
    "extra ordinary entry",
    [
      { name: entry, text: jsonReceipt },
      { name: "other.json", text: "{}" },
    ],
  ],
  ["not a regular entry", [{ name: entry, text: jsonReceipt, mode: 0o120777 }]],
  [
    "receipt exceeds uncompressed limit",
    [{ name: entry, text: JSON.stringify({ data: "x".repeat(128 * 1024) }) }],
  ],
  ["repeated JSON key", [{ name: entry, text: '{"key":1,"key":2}' }]],
  ["invalid JSON shape", [{ name: entry, text: "[1,2]" }]],
  ["invalid JSON syntax", [{ name: entry, text: "not JSON" }]],
  ["nonfinite numbers", [{ name: entry, text: '{"value":1e999}' }]],
  ["unsafe integers", [{ name: entry, text: '{"value":9007199254740993}' }]],
]) {
  test(`rejects authenticated archive with ${label}`, async () => {
    const f = fixture({ bytes: zip(entries) })
    await assert.rejects(load(f), /archive/)
  })
}

test("rejects authentic bytes that are not a ZIP at all", async () => {
  const f = fixture({ bytes: Buffer.from("Not an archive") })
  await assert.rejects(load(f), /archive/)
})

const officialMeta = "https://api.github.com/meta"
const officialHost = (account) => `productionresultssa${account}.blob.core.windows.net`
const officialMetaBody = (actions, full = actions) => ({
  domains: { actions, actions_inbound: { full_domains: full } },
})
const stepURL = `https://api.github.com${stepPath}`
function officialFixture(host, options = {}) {
  const f = fixture({ redirectHosts: [], officialActionsMetadata: true, ...options })
  const location = `https://${host}/synthetic-container/opaque-proof?temporary=FAKE_LOCATION_PROOF`
  f.routes.set(officialMeta, () => Response.json(officialMetaBody([host])))
  f.routes.set(stepURL, () => new Response(null, { status: 302, headers: { location } }))
  f.routes.set(archivePath, () => new Response(null, { status: 303, headers: { location } }))
  f.routes.set(location, () => new Response("log bytes"))
  return { ...f, location }
}

test("official delivery snapshot admits exact new STEP/ARCHIVE hosts and never refreshes within a transport", async () => {
  for (const account of [33, 49, 100, 199]) {
    const host = officialHost(account)
    const f = officialFixture(host)
    assert.equal((await f.transport.readStepLog(stepPath, { maxBytes: 64 })).toString(), "log bytes")
    f.routes.set(officialMeta, () => Response.json(officialMetaBody([officialHost(13)])))
    f.routes.set(f.location, () => new Response(normalZip))
    assert.deepEqual(await load(f), JSON.parse(jsonReceipt))
    assert.equal(f.calls.filter(({ url }) => url === officialMeta).length, 1)
    const meta = f.calls.find(({ url }) => url === officialMeta).opts
    assert.equal(meta.redirect, "manual")
    assert.equal(meta.credentials, "omit")
    assert.equal(meta.cache, "no-store")
    assert.equal(meta.headers["x-github-api-version"], "2026-03-10")
    assert(!Object.keys(meta.headers).some((k) => /authorization|cookie/i.test(k)))
    for (const call of f.calls.filter(({ url }) => url === f.location)) {
      assert.deepEqual(call.opts.headers, { "accept-encoding": "identity" })
      assert.equal(call.opts.redirect, "manual")
    }
  }
})

test("official snapshot is lazy, does not expose /meta as a public request route, and keeps manifest host separate", async () => {
  const f = officialFixture(officialHost(100))
  const manifestPath = `https://api.github.com/repos/${project}/releases/assets/85`
  const manifest = "manifest"
  const pin = { assetId: 85, maxBytes: manifest.length, digest: `sha256:${sha256(manifest)}` }
  const manifestLocation = "https://release-assets.githubusercontent.com/published?temporary=synthetic"
  f.routes.set(`https://api.github.com${runPath}`, () => Response.json({}))
  f.routes.set(manifestPath, () => new Response(null, { status: 302, headers: { location: manifestLocation } }))
  f.routes.set(manifestLocation, () => new Response(manifest))
  await assert.rejects(f.transport.requestJson("/meta"), /Unapproved/)
  await assert.rejects(f.transport.readStepLog(stepPath + "?wrong=1", { maxBytes: 64 }), /Unapproved/)
  await f.transport.requestJson(runPath)
  assert.equal((await f.transport.readPublishedManifestAsset(pin)).toString(), manifest)
  assert(!f.calls.some(({ url }) => url === officialMeta))
  f.metadata.id++
  await assert.rejects(load(f), /metadata/)
  assert(!f.calls.some(({ url }) => url === officialMeta))
  f.routes.set(manifestPath, () => new Response(null, { status: 302, headers: { location: f.location } }))
  await assert.rejects(f.transport.readPublishedManifestAsset(pin), /manifest redirect/)
  assert(!f.calls.some(({ url }) => url === officialMeta || url === f.location))
  f.routes.set(stepURL, () => new Response(null, { status: 302, headers: { location: manifestLocation } }))
  await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /step redirect/)
  assert.equal(f.calls.filter(({ url }) => url === manifestLocation).length, 1)
})

test("official policy admits only the exact intersection, never a resulting host pattern or unrelated domain", async () => {
  const good = officialHost(100)
  for (const host of [
    officialHost(13), officialHost(99), officialHost(999), "productionresultssa0100.blob.core.windows.net",
    `alias.${good}`, `${good}.example`, "release-assets.githubusercontent.com",
  ]) {
    const f = officialFixture(host)
    // The host may be in one list or another service, but both must list the
    // canonical exact storage name. Even colluding lookalikes in both lists
    // are not names from the supported storage family.
    const canonical = host === officialHost(13) || host === officialHost(99) || host === officialHost(999)
    f.routes.set(officialMeta, () => Response.json({
      domains: {
        ...officialMetaBody([good, host, "*.blob.core.windows.net"], canonical ? [good] : [good, host]).domains,
        artifact_attestations: [host],
      },
    }))
    await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /step redirect/)
    assert(!f.calls.some(({ url }) => url === f.location))
  }
  const f = officialFixture(officialHost(101))
  f.routes.set(officialMeta, () => Response.json(officialMetaBody([good], [good, officialHost(101)])))
  await assert.rejects(load(f), /archive redirect/)
  assert(!f.calls.some(({ url }) => url === f.location))
})

for (const [label, makeResponse] of [
  ["missing schema", () => Response.json({ domains: { actions: [officialHost(100)] } })],
  ["malformed array", () => Response.json(officialMetaBody([officialHost(100), 101]))],
  ["malformed name", () => Response.json(officialMetaBody([officialHost(100), "bad..com"]))],
  ["wildcard exact list", () => Response.json(officialMetaBody([officialHost(100)], [officialHost(100), "*.blob.core.windows.net"]))],
  ["empty intersection", () => Response.json(officialMetaBody([officialHost(100)], [officialHost(101)]))],
  ["duplicate decoded authority key", () => new Response('{"domains":{},"d\\u006fmains":' + JSON.stringify(officialMetaBody([officialHost(100)]).domains) + '}')],
  ["malformed JSON", () => new Response("{")],
  ["invalid UTF-8", () => new Response(Uint8Array.of(255))],
  ["redirect", () => new Response(null, { status: 302, headers: { location: "https://api.github.com/another" } })],
  ["server error", () => new Response(null, { status: 503 })],
  ["oversized header", () => new Response("short", { headers: { "content-length": String(1024 * 1024 + 1) } })],
  ["oversized stream", () => new Response(new Uint8Array(1024 * 1024 + 1))],
  ["compressed response", () => new Response("x", { headers: { "content-encoding": "gzip" } })],
  ["network failure", () => { throw new Error(token + signed) }],
]) {
  test(`official metadata ${label} fails closed with no static fallback or retry`, async () => {
    const f = officialFixture(officialHost(13))
    f.routes.set(officialMeta, makeResponse)
    for (let i = 0; i < 2; i++) {
      await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), (e) => {
        assert(!e.message.includes(token) && !e.message.includes(signed))
        return /GitHub (Actions delivery metadata|evidence|response)/.test(e.message)
      })
    }
    assert.deepEqual(f.calls.map(({ url }) => url), [officialMeta])
  })
}

test("official mode cannot be supplemented with injected hosts", () => {
  for (const options of [{ redirectHosts: [storage] }, { redirectHostsByKind: fixtureDeliveryHosts }]) {
    assert.throws(() => officialFixture(officialHost(100), options), /configuration/)
  }
})

test("official approved storage still rejects unsafe URLs and second redirects", async () => {
  const good = officialHost(100)
  const f = officialFixture(good)
  for (const location of [
    f.location.replace("https:", "http:"),
    f.location.replace(good, good + ":443"),
    f.location.replace(good, "user:pass@" + good),
    f.location.replace(good, "127.0.0.1"),
    f.location + "#fragment",
  ]) {
    f.routes.set(stepURL, () => new Response(null, { status: 302, headers: { location } }))
    await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /redirect/)
  }
  assert(!f.calls.some(({ url }) => url === f.location))
  f.routes.set(stepURL, () => new Response(null, { status: 302, headers: { location: f.location } }))
  f.routes.set(f.location, () => new Response(null, { status: 302, headers: { location: stepURL } }))
  await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /status/)
  assert.equal(f.calls.filter(({ url }) => url === officialMeta).length, 1)
  assert.deepEqual(f.calls.at(-1).opts.headers, { "accept-encoding": "identity" })
  assert.equal(f.calls.at(-1).opts.credentials, "omit")
  assert.equal(f.calls.at(-1).opts.redirect, "manual")
})

test("concurrent first step reads share one pending snapshot with the later archive read", async () => {
  const f = officialFixture(officialHost(100))
  let release
  f.routes.set(officialMeta, () => new Promise((resolve) => { release = resolve }))
  const first = f.transport.readStepLog(stepPath, { maxBytes: 64 })
  const second = f.transport.readStepLog(stepPath, { maxBytes: 64 })
  assert.deepEqual(f.calls.map(({ url }) => url), [officialMeta])
  release(Response.json(officialMetaBody([officialHost(100)])))
  const values = await Promise.all([first, second])
  assert.deepEqual(values.map((value) => value.toString()), ["log bytes", "log bytes"])
  f.routes.set(f.location, () => new Response(normalZip))
  assert.deepEqual(await load(f), JSON.parse(jsonReceipt))
  assert.equal(f.calls.filter(({ url }) => url === officialMeta).length, 1)
})

test("official snapshot timeout rejects all later reads without reading a late response or retrying", async () => {
  const f = officialFixture(officialHost(13), { timeoutMs: 10 })
  let release
  f.routes.set(officialMeta, () => new Promise((resolve) => { release = resolve }))
  await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /timed out/)
  assert(f.calls[0].opts.signal.aborted)
  let reads = 0, cancels = 0
  release(new Response(new ReadableStream({
    pull() { reads++ },
    cancel() { cancels++ },
  }, { highWaterMark: 0 })))
  await new Promise((resolve) => setImmediate(resolve))
  await assert.rejects(f.transport.readStepLog(stepPath, { maxBytes: 64 }), /timed out/)
  assert.equal(reads, 0)
  assert.equal(cancels, 1)
  assert.deepEqual(f.calls.map(({ url }) => url), [officialMeta])
})
