import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import test from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  collectFutureProductionEvidence,
  collectVerifiedProductionEvidence,
} from "./collect-production-evidence.mjs"
import {
  collectFuturePromotionAcceptance,
  readOriginalPublicationBinding,
} from "./future-promotion-acceptance.mjs"
import { productionApprovalComment } from "./future-publication-preflight.mjs"
import { createProductionEvidenceTransport } from "./production-evidence-transport.mjs"
import {
  productionStableApprovalComment,
  requireFutureStablePromotion,
} from "./future-stable-promotion.mjs"

const project = "Omnividente/omp-desktop"
const fixtureDeliveryHosts = {
  step: ["productionresultssa100.blob.core.windows.net"],
  archive: ["productionresultssa199.blob.core.windows.net"],
  manifest: ["release-assets.githubusercontent.com"],
}
const fixtureMeta = {
  domains: {
    actions: [...fixtureDeliveryHosts.step, ...fixtureDeliveryHosts.archive],
    actions_inbound: { full_domains: [...fixtureDeliveryHosts.step, ...fixtureDeliveryHosts.archive] },
  },
}
const api = `https://api.github.com/repos/${project}/actions`
const storage = "reviewed-synthetic-storage.example"
const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
const success = { status: "completed", conclusion: "success" }
const hex = (n, length) => n.toString(16).padStart(length, "0")

function release(n) {
  const version = `1.0.${n}`
  const names = [
    `OMP.Desktop_${version}_amd64.AppImage`,
    `OMP.Desktop_${version}_x64-setup.exe`,
    "latest.json",
    "release-assets-manifest.json",
  ]
  return {
    tag: `v${version}`,
    sourceSha: hex(n, 40),
    tagObjectSha: hex(40 + n, 40),
    releaseId: 20 + n,
    assets: names.map((name, i) => ({
      name,
      id: n * 10 + i,
      bytes: 42,
      sha256: hex(n * 10 + i, 64),
    })),
  }
}

const cases = [
  ...["clean", "upgrade"].map((scenario) => ({
    kind: "install",
    jobKey: "windows-production-install",
    role:
      scenario === "clean"
        ? "production-normal-nsis-clean-startup"
        : "production-normal-nsis-upgrade-state",
    name: `Production normal NSIS ${scenario} startup/state (Windows Server 2022)`,
    steps: [
      "Download and verify every immutable production asset",
      "Exercise real production normal NSIS startup and persistence",
      "Recheck immutable metadata and every asset before final acceptance",
    ],
    receipt: "NSIS",
  })),
  {
    kind: "install",
    jobKey: "linux-production-install",
    role: "production-normal-appimage-replacement-state",
    name: "Production normal AppImage replacement native UI and state (Ubuntu 22.04)",
    steps: [
      "Acquire all immutable production assets with unchanged cryptographic verifier",
      "Exercise candidate first launch and shipped stable AppImage replacement",
      "Recheck frozen metadata and every immutable asset after native scenario",
    ],
    receipt: "AppImage",
  },
  ...[
    ["Windows", "windows-2022", "win32"],
    ["Linux", "ubuntu-22.04", "linux"],
  ].map(([os, image, target]) => ({
    kind: "updater",
    jobKey: "production-broker",
    role: `production-trust-new-broker-${target}`,
    name: `Actual production-trust broker SDK and FIRST target native UI (${image})`,
    steps: [
      "Acquire every production asset and verify production signatures",
      `${os} exact candidate onboarding then shipped stable state and separate PROBE actual SDK relaunch`,
      "Freeze recheck every immutable release field and asset",
    ],
    receipt: "production SDK",
  })),
]

function zipReceipts(receipts) {
  const helper = [
    "import base64, io, json, stat, sys, zipfile",
    "for receipt in json.load(sys.stdin):",
    "    stream = io.BytesIO()",
    "    with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as archive:",
    "        archive.writestr('promotion-receipt.json', json.dumps(receipt))",
    "    print(base64.b64encode(stream.getvalue()).decode('ascii'))",
  ].join("\n")
  const result = spawnSync("python3", ["-I", "-B", "-c", helper], {
    input: JSON.stringify(receipts),
    encoding: "utf8",
  })
  assert.equal(result.status, 0)
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => Buffer.from(line, "base64"))
}

function fixture(mutate = () => {}, overrides = {}) {
  const expected = {
    repositoryId: 11,
    harnessSha: hex(3, 40),
    candidate: { ...release(2), buildRunId: 93, buildRunAttempt: 2 },
    baseline: release(1),
    runs: {
      install: { runId: 51, runAttempt: 2, workflowId: 71 },
      updater: { runId: 52, runAttempt: 1, workflowId: 72 },
    },
    ...overrides,
  }
  const workflowPath = (kind) => `.github/workflows/production-${kind}-smoke.yml`
  const inputReceipts = cases.map(({ kind, role, jobKey }) => {
    const { runId, runAttempt } = expected.runs[kind]
    return structuredClone({
      schemaVersion: 1,
      repository: project,
      workflowPath: workflowPath(kind),
      role,
      jobKey,
      runId,
      runAttempt,
      harnessSha: expected.harnessSha,
      baseline: expected.baseline,
      candidate: expected.candidate,
      acquisition: "PASS",
      native: "PASS",
      finalRecheck: "PASS",
    })
  })
  mutate(inputReceipts)
  const archives = zipReceipts(inputReceipts)
  const routes = new Map()
  const repository = { id: expected.repositoryId, full_name: project }
  const signed = (suffix) => `https://${storage}/${suffix}?temporary=synthetic`
  const redirect = (location) => new Response(null, { status: 303, headers: { location } })
  for (const [kind, { runId, runAttempt, workflowId }] of Object.entries(expected.runs)) {
    const prefix = `${api}/runs/${runId}`
    const attempt = `${prefix}/attempts/${runAttempt}`
    const run = {
      id: runId,
      run_attempt: runAttempt,
      workflow_id: workflowId,
      repository,
      head_repository: repository,
      head_sha: expected.harnessSha,
      head_branch: "reviewed-harness",
      path: `${workflowPath(kind)}@reviewed-harness`,
      event: "workflow_dispatch",
      ...success,
    }
    routes.set(prefix, () => Response.json(run))
    routes.set(attempt, () => Response.json(run))
    const jobs = []
    for (const [i, scenario] of cases.entries()) {
      if (scenario.kind !== kind) continue
      const jobId = 101 + i
      const artifactId = 701 + i
      const bytes = archives[i]
      const digest = createHash("sha256").update(bytes).digest("hex")
      const stepNames = [
        ...scenario.steps,
        `Create promotion receipt from successful ${scenario.receipt} evidence`,
        `Upload required ${scenario.receipt} promotion receipt`,
        "Record promotion receipt upload",
      ]
      jobs.push({
        id: jobId,
        name: scenario.name,
        run_id: runId,
        head_sha: expected.harnessSha,
        steps: stepNames.map((name, index) => ({ name, number: 1 + index, ...success })),
        ...success,
      })
      const marker = `2026-12-19T13:45:02.7281934Z OMP_PRODUCTION_RECEIPT_V1 artifact-id=${artifactId} sha256=${digest}`
      routes.set(`${api}/jobs/${jobId}/steps/6/logs`, () => redirect(signed(`step-${jobId}`)))
      routes.set(signed(`step-${jobId}`), () => new Response(marker))
      const name = `production-receipt-${runId}-${runAttempt}-${scenario.role}`
      const artifact = {
        id: artifactId,
        name,
        size_in_bytes: bytes.length,
        digest: `sha256:${digest}`,
        expired: false,
        expires_at: expires,
        workflow_run: {
          id: runId,
          repository_id: expected.repositoryId,
          head_repository_id: expected.repositoryId,
          head_sha: expected.harnessSha,
        },
      }
      routes.set(`${prefix}/artifacts?per_page=2&name=${name}`, () =>
        Response.json({ total_count: 1, artifacts: [artifact] }),
      )
      routes.set(`${api}/artifacts/${artifactId}`, () => Response.json(artifact))
      routes.set(`${api}/artifacts/${artifactId}/zip`, () =>
        redirect(signed(`artifact-${artifactId}`)),
      )
      routes.set(signed(`artifact-${artifactId}`), () => new Response(bytes))
    }
    for (let i = 0; i < jobs.length; i += 2) {
      routes.set(`${attempt}/jobs?per_page=2&page=${1 + i / 2}`, () =>
        Response.json({ total_count: jobs.length, jobs: jobs.slice(i, i + 2) }),
      )
    }
  }
  const calls = []
  const transport = createProductionEvidenceTransport({
    token: "SYNTHETIC_GITHUB_TOKEN",
    redirectHosts: [storage],
    now: () => Date.parse(expires) - 1000,
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return routes.get(url)?.() ?? new Response(null, { status: 404 })
    },
  })
  return { expected, transport, calls, routes }
}

test("collects five authenticated synthetic archives and binds numeric jobs to their receipts", async () => {
  const { expected, transport, calls } = fixture()
  const proof = await collectVerifiedProductionEvidence(expected, transport)
  assert.deepEqual(
    proof.receipts.map(({ role, jobId }) => [role, jobId]),
    cases.map(({ role }, i) => [role, 101 + i]),
  )
  assert(
    proof.receipts.every(
      (receipt) =>
        receipt.schemaVersion === 1 &&
        !Object.hasOwn(receipt, "workflowRef") &&
        !Object.hasOwn(receipt, "jobKey"),
    ),
  )
  assert.deepEqual(
    proof.artifactPins.map(({ artifactId }) => artifactId),
    [701, 702, 703, 704, 705],
  )
  assert.equal(calls.filter(({ url }) => url.endsWith("/zip")).length, 5)
  assert.equal(calls.filter(({ url }) => url.endsWith("/logs")).length, 5)
  assert.deepEqual(
    calls.slice(-2).map(({ url }) => url),
    [`${api}/runs/51`, `${api}/runs/52`],
  )
  assert(calls.every(({ options }) => options.method === "GET"))
  assert(
    calls
      .filter(({ url }) => url.startsWith(`https://${storage}/`))
      .every(({ options }) => !options.headers.authorization),
  )
})

test("rejects a rerun during the first archive download without fetching archives again", async () => {
  const { expected, transport, calls, routes } = fixture()
  const firstArchive = `https://${storage}/artifact-701?temporary=synthetic`
  const currentUpdater = `${api}/runs/52`
  const download = routes.get(firstArchive)
  const prepared = routes.get(currentUpdater)
  routes.set(firstArchive, () => {
    routes.set(currentUpdater, async () => {
      const current = await prepared().json()
      return Response.json({ ...current, run_attempt: 2, status: "queued", conclusion: null })
    })
    return download()
  })
  await assert.rejects(
    collectVerifiedProductionEvidence(expected, transport),
    /workflow repository/,
  )
  assert.equal(calls.filter(({ url }) => url.endsWith("/zip")).length, 5)
  assert.equal(calls.filter(({ url }) => url.endsWith("/logs")).length, 5)
  assert.deepEqual(
    calls.slice(-2).map(({ url }) => url),
    [`${api}/runs/51`, currentUpdater],
  )
})

for (const [label, change, error] of [
  [
    "swapped clean and upgrade roles",
    (r) => {
      ;[r[0], r[1]] = [r[1], r[0]]
    },
    /recorded job role and attempt/,
  ],
  ["stale attempt", (r) => r[1].runAttempt--, /recorded job role and attempt/],
  ["wrong run", (r) => (r[2].runId = 52), /recorded job role and attempt/],
  [
    "wrong logical jobKey",
    (r) => (r[3].jobKey = "linux-production-install"),
    /recorded job role and attempt/,
  ],
  ["receipt-authored numeric job ID", (r) => (r[4].jobId = 105), /recorded job role and attempt/],
  ["wrong candidate release", (r) => r[4].candidate.releaseId++, /exact release pins/],
  ["wrong harness SHA", (r) => (r[2].harnessSha = hex(4, 40)), /exact release pins/],
  ["missing native success", (r) => (r[4].native = "SKIP"), /exact release pins/],
]) {
  test(`rejects digest-matching receipts with ${label}`, async () => {
    const { expected, transport, calls } = fixture(change)
    await assert.rejects(collectVerifiedProductionEvidence(expected, transport), error)
    assert(calls.every(({ options }) => options.method === "GET"))
  })
}

const harnessName = "reviewed-harness"
const qualifiedRef = (kind, ref) =>
  `${project}/.github/workflows/production-${kind}-smoke.yml@${ref}`

// The independently configured expectation and synthetic runner observation are
// separate inputs. Metadata intentionally cannot distinguish branch from tag.
function futureFixture(observedRef, edit = () => {}, overrides = {}) {
  return fixture((receipts) => {
    receipts.forEach((receipt, i) => {
      receipt.schemaVersion = 2
      receipt.workflowRef = qualifiedRef(cases[i].kind, observedRef)
    })
    edit(receipts)
  }, overrides)
}

for (const namespace of ["heads", "tags"]) {
  const ref = `refs/${namespace}/${harnessName}`
  const other = `refs/${namespace === "heads" ? "tags" : "heads"}/${harnessName}`
  test(`future mode binds all five v2 receipts to authorized ${namespace}, not just head_branch`, async () => {
    const { expected, transport, calls } = futureFixture(ref)
    const result = await collectFutureProductionEvidence(
      { ...expected, harnessRef: ref },
      transport,
    )
    assert(result.receipts.every((receipt) => receipt.schemaVersion === 2))
    assert.deepEqual(
      result.receipts.map(({ workflowRef }) => workflowRef),
      cases.map(({ kind }) => qualifiedRef(kind, ref)),
    )
    assert.equal(calls.filter(({ url }) => url.endsWith("/logs")).length, 5)
    assert.equal(calls.filter(({ url }) => url.endsWith("/zip")).length, 5)
  })
  test(`future mode rejects same-SHA same-name ${namespace} receipts for the other namespace`, async () => {
    const { expected, transport } = futureFixture(ref)
    await assert.rejects(
      collectFutureProductionEvidence({ ...expected, harnessRef: other }, transport),
      /exact release pins/,
    )
  })
}

const approved = `refs/tags/${harnessName}`
for (const [label, change] of [
  ["missing workflow ref", (r) => delete r[0].workflowRef],
  [
    "another namespace for just one role",
    (r) => (r[4].workflowRef = qualifiedRef("updater", `refs/heads/${harnessName}`)),
  ],
  [
    "wrong qualified repository",
    (r) => (r[1].workflowRef = r[1].workflowRef.replace(project, "foreign/omp-desktop")),
  ],
  ["wrong workflow path", (r) => (r[4].workflowRef = qualifiedRef("install", approved))],
  ["wrong receipt repository", (r) => (r[0].repository = "foreign/omp-desktop")],
  ["wrong receipt harness SHA", (r) => (r[2].harnessSha = hex(4, 40))],
  ["unknown schema", (r) => (r[2].schemaVersion = 3)],
]) {
  test(`future mode rejects marker-bound receipt with ${label}`, async () => {
    const { expected, transport } = futureFixture(approved, change)
    await assert.rejects(
      collectFutureProductionEvidence({ ...expected, harnessRef: approved }, transport),
      /exact release pins/,
    )
  })
}

test("schema selection is explicit: v1 stays diagnostic, v2 never passes the v1 validator", async () => {
  const legacy = fixture()
  await assert.rejects(
    collectFutureProductionEvidence({ ...legacy.expected, harnessRef: approved }, legacy.transport),
    /exact release pins/,
  )
  const future = futureFixture(approved)
  await assert.rejects(
    collectVerifiedProductionEvidence(future.expected, future.transport),
    /exact release pins/,
  )
})

test("missing or noncanonical ref pin cannot select legacy mode, even before a request", async () => {
  const { expected, transport, calls } = futureFixture(approved)
  for (const harnessRef of [
    undefined,
    null,
    "",
    harnessName,
    "refs/pull/42/head",
    approved + "\n",
    approved + ".lock",
    approved + "/../other",
    "refs/heads/refs/tags/x",
  ]) {
    await assert.rejects(
      collectFutureProductionEvidence({ ...expected, harnessRef }, transport),
      /fully qualified production harness ref/,
    )
  }
  assert.equal(calls.length, 0)
})

for (const stage of ["current", "attempt", "after archives"]) {
  test(`future mode rejects an opposite qualified REST path at ${stage} even when the receipts match`, async () => {
    const { expected, transport, routes } = futureFixture(approved)
    const route = `${api}/runs/52${stage === "attempt" ? "/attempts/1" : ""}`
    const original = routes.get(route)
    let reads = 0
    routes.set(route, async () => {
      const row = await original().json()
      if (++reads >= (stage === "after archives" ? 3 : 1))
        row.path = `.github/workflows/production-updater-smoke.yml@refs/heads/${harnessName}`
      return Response.json(row)
    })
    await assert.rejects(
      collectFutureProductionEvidence({ ...expected, harnessRef: approved }, transport),
      /workflow repository/,
    )
  })
}

test("future mode checks provider head SHA, head repo ID, branch name and exact path separately", async () => {
  const { expected, transport, routes } = futureFixture(approved)
  const route = `${api}/runs/51`
  const base = await routes.get(route)().json()
  const pins = { ...expected, harnessRef: approved }
  for (const mismatch of [
    { head_sha: hex(5, 40) },
    { head_repository: { ...base.head_repository, id: 33 } },
    { head_branch: "other-harness" },
    { path: ".github/workflows/untrusted.yml" },
  ]) {
    routes.set(route, () => Response.json({ ...base, ...mismatch }))
    await assert.rejects(collectFutureProductionEvidence(pins, transport), /workflow repository/)
  }
})

test("bare and exact-qualified REST paths are consistent, not substitutes for v2 runner observations", async () => {
  const { expected, transport, routes } = futureFixture(approved)
  for (const [kind, { runId, runAttempt }] of Object.entries(expected.runs)) {
    const current = `${api}/runs/${runId}`
    const attempt = `${current}/attempts/${runAttempt}`
    const path = `.github/workflows/production-${kind}-smoke.yml`
    const row = await routes.get(current)().json()
    routes.set(current, () => Response.json({ ...row, path }))
    routes.set(attempt, () => Response.json({ ...row, path: `${path}@${approved}` }))
  }
  const proof = await collectFutureProductionEvidence(
    { ...expected, harnessRef: approved },
    transport,
  )
  assert(
    proof.runs.every((run) => run.headBranch === harnessName && !Object.hasOwn(run, "workflowRef")),
  )
  assert(proof.receipts.every((receipt) => receipt.workflowRef.endsWith(`@${approved}`)))
})

const firstJobPage = `${api}/runs/51/attempts/2/jobs?per_page=2&page=1`
const firstArtifactList = `${api}/runs/51/artifacts?per_page=2&name=production-receipt-51-2-${cases[0].role}`
const firstArtifactById = `${api}/artifacts/701`

function editResponse(routes, path, edit) {
  const original = routes.get(path)
  routes.set(path, async () => {
    const row = await (await original()).json()
    edit(row)
    return Response.json(row)
  })
}

test("legacy collection rejects an explicitly supplied harnessRef even with valid v1 receipts", async () => {
  const { expected, transport, calls } = fixture()
  for (const harnessRef of [approved, undefined, null]) {
    await assert.rejects(
      collectVerifiedProductionEvidence({ ...expected, harnessRef }, transport),
      /Legacy production diagnostics cannot accept a harnessRef pin/,
    )
  }
  assert.equal(calls.length, 0)
})

for (const observed of ["other-harness", approved, 123, ""]) {
  test(`future rejects contradictory job head_branch ${JSON.stringify(observed)} before logs`, async () => {
    const { expected, transport, routes, calls } = futureFixture(approved)
    editResponse(routes, firstJobPage, ({ jobs }) => (jobs[0].head_branch = observed))
    await assert.rejects(
      collectFutureProductionEvidence({ ...expected, harnessRef: approved }, transport),
      /native job identity/,
    )
    assert(!calls.some(({ url }) => url.endsWith("/logs")))
  })
}

for (const [label, path, runFor] of [
  ["run artifact listing", firstArtifactList, (row) => row.artifacts[0].workflow_run],
  ["second metadata read by artifact ID", firstArtifactById, (row) => row.workflow_run],
]) {
  for (const observed of ["other-harness", approved, null, 123, ""]) {
    test(`future rejects contradictory head_branch ${JSON.stringify(observed)} in the ${label}`, async () => {
      const { expected, transport, routes, calls } = futureFixture(approved)
      if (path === firstArtifactById)
        editResponse(
          routes,
          firstArtifactList,
          (row) => (row.artifacts[0].workflow_run.head_branch = harnessName),
        )
      editResponse(routes, path, (row) => (runFor(row).head_branch = observed))
      await assert.rejects(
        collectFutureProductionEvidence({ ...expected, harnessRef: approved }, transport),
        /artifact metadata does not match/,
      )
      assert.equal(
        calls.some(({ url }) => url === firstArtifactById),
        path === firstArtifactById,
      )
      assert(!calls.some(({ url }) => url.endsWith("/zip")))
    })
  }
}

test("consistent short-name metadata and a nullable job do not replace the exact v2 workflow ref", async () => {
  for (const observedRef of [approved, `refs/heads/${harnessName}`]) {
    const { expected, transport, routes } = futureFixture(observedRef)
    editResponse(routes, firstJobPage, ({ jobs }) => {
      jobs[0].head_branch = harnessName
      jobs[1].head_branch = null
    })
    editResponse(
      routes,
      firstArtifactList,
      (row) => (row.artifacts[0].workflow_run.head_branch = harnessName),
    )
    editResponse(routes, firstArtifactById, (row) => (row.workflow_run.head_branch = harnessName))
    const result = collectFutureProductionEvidence({ ...expected, harnessRef: approved }, transport)
    if (observedRef === approved)
      assert((await result).receipts.every((receipt) => receipt.schemaVersion === 2))
    else await assert.rejects(result, /exact release pins/)
  }
})

test("legacy collection leaves optional job and artifact head_branch unexamined", async () => {
  const { expected, transport, routes } = fixture()
  editResponse(routes, firstJobPage, ({ jobs }) => (jobs[0].head_branch = "legacy-other"))
  editResponse(
    routes,
    firstArtifactList,
    (row) => (row.artifacts[0].workflow_run.head_branch = "legacy-other"),
  )
  editResponse(routes, firstArtifactById, (row) => (row.workflow_run.head_branch = null))
  const result = await collectVerifiedProductionEvidence(expected, transport)
  assert(
    result.receipts.every(
      (receipt) => receipt.schemaVersion === 1 && !Object.hasOwn(receipt, "workflowRef"),
    ),
  )
})

function promotionFixture(
  t,
  { badTree = false, changeManifest = () => {}, chosenHarnessRef = approved, target = 2 } = {},
) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "omp-promotion-acceptance-"))
  t.after(() => rmSync(repositoryDirectory, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-C",
        repositoryDirectory,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=" + join(repositoryDirectory, "no-hooks"),
        ...args,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim()
  git("init", "--quiet", "--object-format=sha1")
  mkdirSync(join(repositoryDirectory, ".github"))
  writeFileSync(join(repositoryDirectory, ".github", "README"), "same tracked bytes\n")
  git("add", ".")
  git("commit", "--quiet", "-m", "H")
  const harnessSha = git("rev-parse", "HEAD")
  const separate = ({ assets, ...identity }) => identity
  const baseline = release(1)
  const candidate = release(target)
  const pin = join(repositoryDirectory, ".github", "production-acceptance")
  mkdirSync(pin)
  writeFileSync(
    join(pin, candidate.tag + ".json"),
    JSON.stringify({
      base: {
        releaseId: baseline.releaseId,
        sourceSha: baseline.sourceSha,
        tag: baseline.tag,
        tagObjectSha: baseline.tagObjectSha,
      },
      harnessSha,
      schema: 1,
      tag: candidate.tag,
    }) + "\n",
  )
  if (badTree)
    writeFileSync(join(repositoryDirectory, ".github", "README"), "changed tracked bytes\n")
  git("add", ".")
  git("commit", "--quiet", "-m", "C")
  candidate.sourceSha = git("rev-parse", "HEAD")
  const publication = { workflowId: 87, runId: 93, runAttempt: 1 }
  const repo = { id: 11, full_name: project }
  const expected = {
    repositoryId: repo.id,
    baseline: separate(baseline),
    candidate: separate(candidate),
    harnessRef: chosenHarnessRef,
    harnessSha,
    publication,
    runs: {
      install: { runId: 51, runAttempt: 2, workflowId: 71 },
      updater: { runId: 52, runAttempt: 1, workflowId: 72 },
    },
  }
  const manifest = {
    schemaVersion: 1,
    repository: project,
    tag: candidate.tag,
    version: candidate.tag.slice(1),
    provenance: {
      sourceSha: candidate.sourceSha,
      releaseId: candidate.releaseId,
      buildRunId: publication.runId,
      buildRunAttempt: publication.runAttempt,
    },
  }
  changeManifest(manifest)
  const manifestBody = Buffer.from(JSON.stringify(manifest) + "\n")
  const manifestPin = candidate.assets.find(
    (asset) => asset.name === "release-assets-manifest.json",
  )
  manifestPin.bytes = manifestBody.length
  manifestPin.sha256 = createHash("sha256").update(manifestBody).digest("hex")
  const wrap = (pin, prerelease) => ({
    release: {
      url: `https://api.github.com/repos/${project}/releases/${pin.releaseId}`,
      id: pin.releaseId,
      tag_name: pin.tag,
      target_commitish: pin.sourceSha,
      immutable: true,
      draft: false,
      prerelease,
      published_at: "2026-12-01T10:00:00Z",
      assets: pin.assets.map(({ bytes, sha256, ...asset }) => ({
        ...asset,
        url: `https://api.github.com/repos/${project}/releases/assets/${asset.id}`,
        size: bytes,
        digest: `sha256:${sha256}`,
        content_type: "application/json",
        state: "uploaded",
      })),
    },
    ref: { ref: `refs/tags/${pin.tag}`, object: { type: "tag", sha: pin.tagObjectSha } },
    tag: {
      sha: pin.tagObjectSha,
      tag: pin.tag,
      object: { type: "commit", sha: pin.sourceSha },
      verification: { verified: true, reason: "valid" },
    },
  })
  const stable = wrap(baseline, false)
  const source = {
    repository: repo,
    baseline: stable,
    candidate: wrap(candidate, true),
    latest: { ...stable.release },
    candidateMain: { status: "ahead", merge_base_commit: { sha: candidate.sourceSha } },
    harness: {
      ref: expected.harnessRef,
      sourceSha: harnessSha,
      commit: { sha: harnessSha, commit: { verification: { verified: true, reason: "valid" } } },
    },
  }
  const buildPath = ".github/workflows/release-artifacts.yml"
  const original = {
    run: {
      ...success,
      id: publication.runId,
      run_attempt: publication.runAttempt,
      workflow_id: publication.workflowId,
      event: "push",
      head_sha: candidate.sourceSha,
      head_branch: candidate.tag,
      path: `${buildPath}@${candidate.tag}`,
      repository: repo,
      head_repository: repo,
    },
    jobs: [
      {
        ...success,
        id: 385,
        name: "Publish public candidate prerelease",
        run_id: publication.runId,
        run_attempt: publication.runAttempt,
        head_sha: candidate.sourceSha,
        steps: [
          { ...success, name: "Verify release assets and upload manifest", number: 7 },
          { ...success, name: "Publish release after all platform uploads", number: 8 },
        ],
      },
    ],
    origin: {
      repository: project,
      repositoryId: repo.id,
      gitRef: `refs/tags/${candidate.tag}`,
      gitSha: candidate.sourceSha,
      tagObjectSha: candidate.tagObjectSha,
      workflowRef: `${project}/${buildPath}@refs/tags/${candidate.tag}`,
      workflowSha: candidate.sourceSha,
      releaseId: candidate.releaseId,
      runId: publication.runId,
      runAttempt: publication.runAttempt,
      assetId: manifestPin.id,
      readbackDigest: `sha256:${manifestPin.sha256}`,
    },
  }
  const { transport, calls, routes } = futureFixture(chosenHarnessRef, undefined, {
    ...expected,
    baseline,
    candidate: {
      ...candidate,
      buildRunId: publication.runId,
      buildRunAttempt: publication.runAttempt,
    },
  })
  const attempt = `${api}/runs/${publication.runId}/attempts/${publication.runAttempt}`
  const log = `${api}/jobs/385/steps/7/logs`
  const location = `https://${storage}/original-upload-step?temporary=synthetic`
  const assetUrl = `https://api.github.com/repos/${project}/releases/assets/${manifestPin.id}`
  const repoRoute = `/repos/${project}`
  const repositoryUrl = `https://api.github.com${repoRoute}`
  const currentUrl = `${api}/runs/${publication.runId}`
  const approvalsUrl = `${currentUrl}/approvals`
  const owner = { id: 652, login: "Omnividente", type: "User" }
  const approval = {
    user: owner,
    state: "approved",
    environments: [{ id: 19401832476, name: "production-release" }],
    comment: productionApprovalComment({
      tag: candidate.tag,
      sourceSha: candidate.sourceSha,
      baseline,
      harnessSha,
      harnessRef: approved,
    }),
  }
  routes.set(repositoryUrl, () => Response.json({ ...repo, private: false, owner }))
  routes.set(currentUrl, () => Response.json(original.run))
  routes.set(approvalsUrl, () => Response.json([
    { ...approval, comment: "" },
    { ...approval, comment: "", environments: [...approval.environments, ...approval.environments] },
    approval,
  ]))
  routes.set(attempt, () => Response.json(original.run))
  routes.set(attempt + "/jobs?per_page=100&page=1", () =>
    Response.json({ total_count: original.jobs.length, jobs: original.jobs }),
  )
  routes.set(log, () => new Response(null, { status: 302, headers: { location } }))
  routes.set(
    location,
    () =>
      new Response(
        original.origin
          ? `2026-12-19T13:45:02.7281934Z OMP_ORIGINAL_PUBLICATION_V1 ${JSON.stringify(original.origin)}\r\n`
          : "no marker",
      ),
  )
  routes.set(assetUrl, () => new Response(manifestBody))
  const steps = []
  const adapters = {
    async readReleaseSource(lookup) {
      steps.push("source")
      const { publication: _publication, runs: _runs, ...sourcePins } = expected
      assert.deepEqual(lookup, sourcePins)
      return source
    },
    smokeTransport: {
      ...transport,
      async requestJson(path) {
        const currentPath = `${repoRoute}/actions/runs/${publication.runId}`
        const label =
          path === repoRoute || path === currentPath || path === currentPath + "/approvals"
            ? "approval"
            : path.includes(`/runs/${publication.runId}/attempts/`)
              ? "original"
              : "smoke"
        if (steps.at(-1) !== label) steps.push(label)
        return transport.requestJson(path)
      },
      async readStepLog(path, options) {
        if (path.includes("/jobs/385/")) steps.push("origin-log")
        return transport.readStepLog(path, options)
      },
      async readPublishedManifestAsset(pin) {
        steps.push("manifest")
        assert.deepEqual(pin, {
          repositoryId: repo.id,
          releaseId: candidate.releaseId,
          assetId: manifestPin.id,
          maxBytes: manifestPin.bytes,
          digest: `sha256:${manifestPin.sha256}`,
        })
        return transport.readPublishedManifestAsset(pin)
      },
    },
  }
  return {
    accept: () => collectFuturePromotionAcceptance(repositoryDirectory, expected, adapters),
    expected,
    repositoryDirectory,
    source,
    original,
    adapters,
    routes,
    assetUrl,
    currentUrl,
    approvalsUrl,
    approval,
    location,
    log,
    calls,
    steps,
  }
}

test("future promotion composition binds source, original publication and readback before collecting five roles", async (t) => {
  const f = promotionFixture(t)
  f.source.candidate.release.target_commitish = "main"
  const proof = await f.accept()
  assert.deepEqual(f.steps, ["source", "original", "origin-log", "approval", "manifest", "smoke"])
  assert.equal(proof.receipts.length, 5)
  assert(f.calls.some(({ url }) => url === f.log))
  assert(!f.calls.find(({ url }) => url === f.location).options.headers.authorization)
  assert.equal(
    f.calls.find(({ url }) => url === f.assetUrl).options.headers.accept,
    "application/octet-stream",
  )
  assert(
    proof.receipts.every(
      (receipt) =>
        receipt.schemaVersion === 2 &&
        receipt.candidate.buildRunAttempt === 1 &&
        receipt.candidate.sourceSha === f.expected.candidate.sourceSha,
    ),
  )
  assert(
    f.calls.every(({ options, url }) => options.method === "GET" && !url.includes("filter=latest")),
  )
})

test("future promotion composition rejects bad pins before issuing any read, and a bad C tree before build evidence", async (t) => {
  const f = promotionFixture(t, { badTree: true })
  await assert.rejects(f.accept(), /another Git entry changed/)
  assert.deepEqual(f.steps, ["source"])
  f.steps.length = 0
  f.expected.harnessRef = "unqualified"
  await assert.rejects(f.accept(), /fully qualified production harness ref/)
  assert.deepEqual(f.steps, [])
  assert.equal(f.calls.length, 0)
})

for (const [label, change, error, expectedSteps] of [
  ["advanced Latest", (f) => f.source.latest.id++, /Latest/, ["source"]],
  [
    "retargeted signed tag",
    (f) => (f.source.candidate.tag.object.sha = f.expected.harnessSha),
    /signed tag/,
    ["source"],
  ],
  [
    "wrong H source",
    (f) => (f.source.harness.sourceSha = f.expected.candidate.sourceSha),
    /harness source/,
    ["source"],
  ],
  [
    "source not on main",
    (f) => (f.source.candidateMain.status = "diverged"),
    /ancestry/,
    ["source"],
  ],
  [
    "latest rerun in place of original",
    (f) => f.original.run.run_attempt++,
    /original successful publication workflow attempt/,
    ["source", "original"],
  ],
  [
    "job from wrong attempt",
    (f) => f.original.jobs[0].run_attempt++,
    /original successful publication job/,
    ["source", "original"],
  ],
  [
    "reconciliation instead of actual publish",
    (f) => (f.original.jobs[0].steps[1].conclusion = "skipped"),
    /upload\/publish step/,
    ["source", "original"],
  ],
  [
    "missing authenticated origin",
    (f) => delete f.original.origin,
    /original publication marker/,
    ["source", "original", "origin-log"],
  ],
  [
    "same-name branch origin",
    (f) =>
      (f.original.origin.workflowRef = f.original.origin.workflowRef.replace(
        "@refs/tags/",
        "@refs/heads/",
      )),
    /original publication marker/,
    ["source", "original", "origin-log"],
  ],
  [
    "origin claims a later attempt",
    (f) => f.original.origin.runAttempt++,
    /tagged workflow context/,
    ["source", "original", "origin-log"],
  ],
  [
    "the marker exists only on a different step",
    (f) => f.routes.set(f.log, () => new Response(null, { status: 404 })),
    /signed download redirect/,
    ["source", "original", "origin-log"],
  ],
  [
    "replaced manifest with same bytes but new ID",
    (f) => {
      const asset = f.source.candidate.release.assets.find(
        ({ name }) => name === "release-assets-manifest.json",
      )
      asset.id++
      asset.url = `https://api.github.com/repos/${project}/releases/assets/${asset.id}`
    },
    /pinned bounded manifest asset/,
    ["source", "original", "origin-log", "approval"],
  ],
  [
    "corrupt readback despite same ID and size",
    (f) => {
      const original = f.routes.get(f.assetUrl)
      f.routes.set(
        f.assetUrl,
        async () => new Response(Buffer.alloc((await original().arrayBuffer()).byteLength, 65)),
      )
    },
    /asset bytes do not match/,
    ["source", "original", "origin-log", "approval", "manifest"],
  ],
]) {
  test(`future promotion composition refuses ${label} before subsequent reads`, async (t) => {
    const f = promotionFixture(t)
    change(f)
    await assert.rejects(f.accept(), error)
    assert.deepEqual(f.steps, expectedSteps)
    assert(
      !f.calls.some(
        ({ url }) => url.startsWith(`${api}/runs/51`) || url.startsWith(`${api}/runs/52`),
      ),
    )
  })
}

test("published manifest without original provenance still fails the future composition", async (t) => {
  const f = promotionFixture(t, { changeManifest: (manifest) => delete manifest.provenance })
  await assert.rejects(f.accept(), /original publication attempt/)
  assert.deepEqual(f.steps, ["source", "original", "origin-log", "approval", "manifest"])
  assert(
    !f.calls.some(
      ({ url }) => url.startsWith(`${api}/runs/51`) || url.startsWith(`${api}/runs/52`),
    ),
  )
})

test("the authentic manifest bytes cannot point to a later attempt", async (t) => {
  const f = promotionFixture(t, {
    changeManifest: (manifest) => manifest.provenance.buildRunAttempt++,
  })
  await assert.rejects(f.accept(), /original publication attempt/)
  assert.deepEqual(f.steps, ["source", "original", "origin-log", "approval", "manifest"])
  assert(
    !f.calls.some(
      ({ url }) => url.startsWith(`${api}/runs/51`) || url.startsWith(`${api}/runs/52`),
    ),
  )
})

test("the future promotion reader rejects a rerun pin before contacting any provider", async (t) => {
  const f = promotionFixture(t)
  f.expected.publication.runAttempt = 2
  await assert.rejects(f.accept(), /workflow pins/)
  assert.deepEqual(f.steps, [])
  assert.equal(f.calls.length, 0)
})

test("matching native v2 receipts at a same-SHA alternate H ref cannot replace the original approval", async (t) => {
  const f = promotionFixture(t, { chosenHarnessRef: `refs/heads/${harnessName}` })
  await assert.rejects(f.accept(), /harness ref differs from the original protected approval/)
  assert.deepEqual(f.steps, ["source", "original", "origin-log", "approval"])
  assert(
    !f.calls.some(
      ({ url }) =>
        url === f.assetUrl || url.startsWith(`${api}/runs/51`) || url.startsWith(`${api}/runs/52`),
    ),
  )
})

test("native adapter can derive the sole approved full H ref and exact C object before any receipts exist", async (t) => {
  const f = promotionFixture(t)
  const { harnessRef: submitted, runs: _runs, ...pins } = f.expected
  const proof = await readOriginalPublicationBinding(pins, f.adapters.smokeTransport)
  assert.equal(proof.harnessRef, submitted)
  assert.equal(proof.harnessSha, pins.harnessSha)
  assert.equal(proof.candidate.tagObjectSha, pins.candidate.tagObjectSha)
  assert.equal(proof.manifest.tagObjectSha, pins.candidate.tagObjectSha)
  assert.equal(proof.candidate.buildRunId, pins.publication.runId)
  assert.deepEqual(f.steps, ["original", "origin-log", "approval"])
})

test("exact attempt-1 origin cannot reuse run-scoped approval after a newer run attempt", async (t) => {
  const f = promotionFixture(t)
  f.routes.set(f.currentUrl, () => Response.json({ ...f.original.run, run_attempt: 2 }))
  await assert.rejects(f.accept(), /no longer the successful first attempt/)
  assert.deepEqual(f.steps, ["source", "original", "origin-log", "approval"])
  assert(!f.calls.some(({ url }) => url === f.approvalsUrl || url === f.assetUrl))
})

function stableFixture(t, options) {
  const f = promotionFixture(t, options)
  const { expected: pins, routes, source, repositoryDirectory: dir } = f
  const p = `https://api.github.com/repos/${project}`
  const hName = harnessName
  const hTagObject = hex(13, 40)
  const stableWorkflow = ".github/workflows/promote-release.yml"
  const stableRunId = 106
  const stableWorkflowId = 108
  const stableRunUrl = `${api}/runs/${stableRunId}`
  const repo = { id: pins.repositoryId, full_name: project }
  const exactTag = pins.candidate.tag
  const tag = source.candidate.tag
  const sha = pins.candidate.sourceSha
  const run = {
    ...success,
    id: stableRunId,
    run_attempt: 1,
    workflow_id: stableWorkflowId,
    event: "workflow_dispatch",
    head_sha: sha,
    head_branch: exactTag,
    path: stableWorkflow,
    repository: repo,
    head_repository: repo,
  }
  const review = {
    user: f.approval.user,
    state: "approved",
    environments: f.approval.environments,
    comment: productionStableApprovalComment(pins),
  }
  const workflow = (filename, id) =>
    routes.set(`${api}/workflows/${filename}`, () =>
      Response.json({
        id,
        path: `.github/workflows/${filename}`,
      }),
    )
  workflow("promote-release.yml", stableWorkflowId)
  workflow("release-artifacts.yml", pins.publication.workflowId)
  workflow("production-install-smoke.yml", pins.runs.install.workflowId)
  workflow("production-updater-smoke.yml", pins.runs.updater.workflowId)
  routes.set(stableRunUrl, () => Response.json(run))
  workflow("updater-e2e.yml", 7000)
  const upgrade = {
    ...run, id: 7001, event: "workflow_run", workflow_id: 7000, head_branch: "main",
    head_sha: hex(23, 40), path: ".github/workflows/updater-e2e.yml",
    display_title: `Updater ${pins.publication.runId} @ ${sha}`,
  }
  const upgradeStatus = {
    context: "Published Updater Upgrade E2E", creator: { id: 41898282 }, state: "success",
    target_url: `https://github.com/${project}/actions/runs/7001/attempts/1`,
    description: `Signed Linux and Windows legacy scenario passed (publication ${pins.publication.runId})`,
  }
  const upgradeJobs = ["Linux", "Windows"].map((platform) => ({
    ...success, run_id: 7001, head_sha: upgrade.head_sha, run_attempt: 1,
    name: `legacy ${pins.baseline.tag} to ${exactTag} (${platform.toLowerCase()}-x86_64)`,
    steps: [
      { ...success, name: `Exercise ${platform} selected scenario (native SDK, isolated test trust)` },
      { ...success, name: "Retain isolated signed upgrade events" },
    ],
  }))
  const statuses = [upgradeStatus]
  routes.set(p + `/commits/${sha}/statuses?per_page=100`, () => Response.json(statuses))
  routes.set(api + "/runs/7001", () => Response.json(upgrade))
  routes.set(api + "/runs/7001/attempts/1/jobs?per_page=100&page=1", () =>
    Response.json({ jobs: upgradeJobs, total_count: upgradeJobs.length }),
  )
  routes.set(stableRunUrl + "/approvals", () => Response.json([review]))
  routes.set(p + "/releases/latest", () => Response.json(source.baseline.release))
  routes.set(p + `/compare/${sha}...main`, () => Response.json(source.candidateMain))
  routes.set(p + "/commits/" + pins.harnessSha, () => Response.json(source.harness.commit))
  for (const role of ["baseline", "candidate"]) {
    const current = source[role]
    routes.set(p + "/releases/" + pins[role].releaseId, () => Response.json(current.release))
    routes.set(p + "/releases/tags/" + pins[role].tag, () => Response.json(current.release))
    routes.set(p + "/git/ref/tags/" + pins[role].tag, () => Response.json(current.ref))
    routes.set(p + "/git/tags/" + pins[role].tagObjectSha, () => Response.json(current.tag))
  }
  routes.set(p + "/git/ref/tags/" + hName, () =>
    Response.json({
      ref: pins.harnessRef,
      object: { type: "tag", sha: hTagObject },
    }),
  )
  routes.set(p + "/git/tags/" + hTagObject, () =>
    Response.json({
      sha: hTagObject,
      tag: hName,
      object: { type: "commit", sha: pins.harnessSha },
      verification: { verified: true, reason: "valid" },
    }),
  )
  routes.set(p + "/git/ref/heads/" + hName, () => new Response(null, { status: 404 }))
  const fixtureManifest = routes.get(f.assetUrl)
  const manifestURL = `https://${fixtureDeliveryHosts.manifest[0]}/immutable?temporary=synthetic`
  routes.set(
    f.assetUrl,
    () => new Response(null, { status: 302, headers: { location: manifestURL } }),
  )
  routes.set(manifestURL, fixtureManifest)
  const temp = mkdtempSync(join(tmpdir(), "omp-stable-runner-"))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  writeFileSync(join(temp, "release-tag-object.json"), JSON.stringify(tag))
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_JOB: "promote",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_REPOSITORY: project,
    GITHUB_REPOSITORY_ID: String(repo.id),
    RELEASE_TAG: exactTag,
    RELEASE_SHA: sha,
    EXPECTED_RELEASE_ID: String(pins.candidate.releaseId),
    LIVE_C_TAG_OBJECT: pins.candidate.tagObjectSha,
    GITHUB_SHA: sha,
    GITHUB_WORKFLOW_SHA: sha,
    GITHUB_REF: `refs/tags/${exactTag}`,
    GITHUB_WORKFLOW_REF: `${project}/${stableWorkflow}@refs/tags/${exactTag}`,
    GITHUB_RUN_ID: String(stableRunId),
    GITHUB_RUN_ATTEMPT: "1",
    RUNNER_TEMP: temp,
    GH_TOKEN: "SYNTHETIC_GH_ONLY",
  }
  const reads = []
  const patches = []
  const config = { wrongStepHost: false, changeLatestAfterNative: false, dropReceipt: false }
  const adapter = {
    loadHarness(path, commit) {
      assert.equal(path, dir)
      assert.equal(commit, pins.harnessSha)
    },
    async fetchImpl(value, options) {
      const url = new URL(value)
      reads.push(url)
      assert.equal(options.method, "GET")
      if (url.href === "https://api.github.com/meta") {
        assert(!Object.keys(options.headers).some((key) => /authorization|cookie/i.test(key)))
        return Response.json(fixtureMeta)
      }
      const key = url.href
      let route = routes.get(key)
      if (url.origin === "https://api.github.com") {
        assert.equal(options.headers.authorization, "Bearer SYNTHETIC_GH_ONLY")
      } else {
        assert.deepEqual(options.headers, { "accept-encoding": "identity" })
        if (!route) route = routes.get(`https://${storage}${url.pathname}${url.search}`)
      }
      if (config.dropReceipt && url.pathname.endsWith("/artifacts/705/zip"))
        return new Response(null, { status: 410 })
      if (
        config.changeLatestAfterNative &&
        url.pathname.endsWith("/releases/latest") &&
        reads.some((prior) => prior.pathname === "/artifact-705")
      )
        return Response.json({ ...source.baseline.release, id: 700 })
      assert(route, `unconfigured fixture ${url.pathname}`)
      const fetched = await route()
      const redirect = fetched.headers.get("location")
      if (!redirect?.startsWith(`https://${storage}/`)) return fetched
      const host = url.pathname.endsWith("/logs")
        ? config.wrongStepHost ? "unapproved.blob.core.windows.net" : fixtureDeliveryHosts.step[0]
        : fixtureDeliveryHosts.archive[0]
      return new Response(null, {
        status: fetched.status,
        headers: { location: redirect.replace(storage, host) },
      })
    },
  }
  return {
    ...f,
    env,
    adapter,
    config,
    reads,
    review,
    run,
    patches,
    upgrade, upgradeStatus, upgradeJobs, statuses,
    async promotion() {
      const result = await requireFutureStablePromotion(dir, env, adapter)
      // The workflow's sole mutation is deliberately represented by a spy;
      // all provider operations above, including the actual five-role reader, are real code.
      patches.push(env.EXPECTED_RELEASE_ID)
      return result
    },
  }
}

test("protected future Stable gate verifies the exact original and all five receipts before allowing one mock PATCH", async (t) => {
  const f = stableFixture(t)
  const summary = await f.promotion()
  assert.match(summary, /actions\/runs\/7001\/attempts\/1/)
  assert(summary.includes(f.expected.candidate.sourceSha))
  assert.equal(summary.match(/: [a-f0-9]{64}$/gm)?.length, 5)
  assert.deepEqual(f.patches, [String(f.expected.candidate.releaseId)])
  assert.equal(f.reads.filter(({ pathname }) => /^\/artifact-[0-9]+$/.test(pathname)).length, 5)
  assert(f.reads.some(({ hostname }) => hostname === fixtureDeliveryHosts.manifest[0]))
  assert(f.reads.some(({ hostname }) => hostname === fixtureDeliveryHosts.step[0]))
})

// A competing writer can still land during the final approval and E2E reads.
function duringFinalUpgrade(f, change) {
  const jobs = `${api}/runs/7001/attempts/1/jobs?per_page=100&page=1`
  const respond = f.routes.get(jobs)
  let first = true
  f.routes.set(jobs, async () => {
    if (!first) await change()
    first = false
    return respond()
  })
}

const latestUrl = `https://api.github.com/repos/${project}/releases/latest`
for (const [winner, loser] of [[3, 2], [2, 3]]) {
  test(`Stable v1.0.${winner} wins while v1.0.${loser} still has approval for v1.0.1`, async (t) => {
    const first = stableFixture(t, { target: winner })
    const stale = stableFixture(t, { target: loser })
    let latest = first.source.baseline.release
    for (const f of [first, stale]) f.routes.set(latestUrl, () => Response.json(latest))
    duringFinalUpgrade(stale, async () => {
      await first.promotion()
      latest = { ...first.source.candidate.release, prerelease: false }
    })
    await assert.rejects(stale.promotion(), /Latest changed from the approved baseline/)
    assert.deepEqual(first.patches, [first.env.EXPECTED_RELEASE_ID])
    assert.deepEqual(stale.patches, [])
  })
}

for (const target of [0, 1]) {
  test(`Stable refuses non-advancing v1.0.${target} before provider access`, async (t) => {
    const f = stableFixture(t, { target })
    await assert.rejects(f.promotion(), /non-advancing target/)
    assert.deepEqual(f.reads, [])
    assert.deepEqual(f.patches, [])
  })
}

test("Stable rejects a replacement asset under the same Latest release ID and tag", async (t) => {
  const f = stableFixture(t)
  duringFinalUpgrade(f, () => {
    const asset = f.source.baseline.release.assets[0]
    asset.id = 901
    asset.url = `https://api.github.com/repos/${project}/releases/assets/${asset.id}`
  })
  await assert.rejects(f.promotion(), /Latest changed from the approved baseline/)
  assert.deepEqual(f.patches, [])
})

test("Stable refuses a failed final Latest read without using a previous response", async (t) => {
  const f = stableFixture(t)
  duringFinalUpgrade(f, () => f.routes.set(latestUrl, () => new Response(null, { status: 503 })))
  await assert.rejects(f.promotion())
  assert.equal(f.reads.at(-1).href, latestUrl)
  assert.deepEqual(f.patches, [])
})

test("Stable rejects a changed owner selection after receipt verification", async (t) => {
  const f = stableFixture(t)
  const approvals = `${api}/runs/${f.env.GITHUB_RUN_ID}/approvals`
  f.routes.set(approvals, () => {
    const response = Response.json([f.review])
    f.review.comment = f.review.comment.replace(" I=51/2 ", " I=51/3 ")
    return response
  })
  await assert.rejects(f.promotion(), /protected Stable approval changed/)
  assert.deepEqual(f.patches, [])
})

test("a later manual upgrade cannot mask or replace the published upgrade", async (t) => {
  const f = stableFixture(t)
  const manual = {
    ...f.upgradeStatus,
    context: "Updater Upgrade E2E",
    description: "Signed Linux and Windows legacy scenario passed",
    target_url: `https://github.com/${project}/actions/runs/7002/attempts/1`,
  }
  f.statuses.unshift(manual)
  const summary = await f.promotion()
  assert.match(summary, /actions\/runs\/7001\/attempts\/1/)
  f.statuses.pop()
  await assert.rejects(f.promotion(), /missing automatic updater status/)
  assert.equal(f.patches.length, 1)
})

test("a missing per-tag pin blocks Stable before provider access or PATCH", async (t) => {
  const f = stableFixture(t)
  f.env.RELEASE_TAG = "v0.11.6"
  delete f.env.GH_TOKEN
  await assert.rejects(f.promotion(), /missing committed production acceptance pin/)
  assert.equal(f.reads.length, 0)
  assert.deepEqual(f.patches, [])
})

for (const [label, change, error] of [
  ["missing Stable comment", (f) => (f.review.comment = ""), /missing exact protected/],
  ["manual E2E on the same SHA", (f) => (f.upgrade.event = "workflow_dispatch"), /automatic attempt/],
  ["newer failed publication attempt", (f) => f.statuses.unshift({ ...f.upgradeStatus, state: "failure" }), /automatic updater status/],
  ["unrelated publication", (f) => (f.upgradeStatus.description += "0"), /automatic updater status/],
  ["substituted status sender", (f) => f.upgradeStatus.creator.id++, /automatic updater status/],
  ["skipped Windows upgrade", (f) => (f.upgradeJobs[1].conclusion = "skipped"), /signed upgrade on windows/],
  ["missing Linux upgrade", (f) => f.upgradeJobs.shift(), /signed upgrade on linux/],
  ["different tagged source in E2E", (f) => (f.upgrade.display_title = `Updater ${f.expected.publication.runId} @ ${hex(24, 40)}`), /automatic attempt/],
  ["wrong updater workflow", (f) => f.upgrade.workflow_id++, /automatic attempt/],
  ["green job with skipped SDK exercise", (f) => (f.upgradeJobs[0].steps[0].conclusion = "skipped"), /signed upgrade on linux/],
  ["missing retained Windows events", (f) => f.upgradeJobs[1].steps.pop(), /signed upgrade on windows/],
  ["older attempt in upgrade jobs", (f) => f.upgradeJobs[0].run_attempt++, /signed upgrade on linux/],
  [
    "replayed prerelease approval",
    (f) => (f.review.comment = f.approval.comment),
    /mismatched or duplicate/,
  ],
  [
    "replayed approval at a later Stable attempt",
    (f) => (f.env.GITHUB_RUN_ATTEMPT = "2"),
    /wrong hosted protected Stable/,
  ],
  [
    "replaced signed tag object with same C",
    (f) => (f.env.LIVE_C_TAG_OBJECT = hex(19, 40)),
    /signed candidate tag object changed/,
  ],
  [
    "unapproved Azure account substituted for step log host",
    (f) => (f.config.wrongStepHost = true),
    /redirect host or URL is not approved/,
  ],
  [
    "one missing verified native receipt",
    (f) => (f.config.dropReceipt = true),
    /signed download redirect/,
  ],
  [
    "changed Latest after evidence downloads",
    (f) => (f.config.changeLatestAfterNative = true),
    /Latest is not the exact frozen/,
  ],
]) {
  test(`future Stable gate refuses ${label} before mock PATCH`, async (t) => {
    const f = stableFixture(t)
    change(f)
    await assert.rejects(f.promotion(), error)
    assert.equal(f.patches.length, 0)
  })
}

test("the actual Stable Bash step invokes the real configured reader before its sole PATCH", async (t) => {
  const f = stableFixture(t)
  const replies = {}
  // Record only synthetic fixture responses (including synthetic receipt ZIPs).
  // Hosted credentials, URLs and bytes are never needed by this checker.
  await requireFutureStablePromotion(f.repositoryDirectory, f.env, {
    ...f.adapter,
    async fetchImpl(value, options) {
      const response = await f.adapter.fetchImpl(value, options)
      replies[new URL(value).href] = {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        bytes: Buffer.from(await response.clone().arrayBuffer()).toString("base64"),
      }
      return response
    },
  })
  const temp = f.env.RUNNER_TEMP
  const responses = join(temp, "synthetic-responses.json")
  writeFileSync(responses, JSON.stringify(replies))
  const preload = join(temp, "deny-real-network.mjs")
  writeFileSync(
    preload,
    `
    import { readFileSync, writeFileSync } from 'node:fs'
    const replies=JSON.parse(readFileSync(process.env.TEST_RESPONSES))
    globalThis.fetch=async (url, opts) => {
      const reply=replies[new URL(url).href]
      if (!reply || opts.method!=='GET') throw Error('unexpected network request')
      writeFileSync(process.env.TEST_LAST_READ, new URL(url).pathname)
      return new Response(Buffer.from(reply.bytes,'base64'), {status:reply.status,headers:reply.headers})
    }
  `,
  )
  const workflow = readFileSync(
    new URL("../workflows/promote-release.yml", import.meta.url),
    "utf8",
  )
  const step = workflow
    .split("      - name: Promote release to stable\n")[1]
    .split("      - name: Verify latest release endpoint\n")[0]
    .split("        run: |\n")[1]
    .replace(/^ {10}/gm, "")
  // Model actions/checkout's depth: 1. H must be absent until the real
  // signed-object loader requests exactly H without changing C's HEAD.
  const checkout = join(temp, "depth-one-c")
  execFileSync("git", [
    "clone",
    "--quiet",
    "--depth=1",
    pathToFileURL(f.repositoryDirectory).href,
    checkout,
  ])
  const gitAtC = (...args) =>
    execFileSync("git", ["-C", checkout, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  assert.equal(gitAtC("rev-parse", "HEAD"), f.expected.candidate.sourceSha)
  assert.equal(gitAtC("rev-parse", "--is-shallow-repository"), "true")
  assert.throws(() => gitAtC("cat-file", "-t", f.expected.harnessSha))
  const scripts = fileURLToPath(new URL(".", import.meta.url))
  cpSync(scripts, join(checkout, ".github", "scripts"), { recursive: true })
  const bin = join(temp, "bin")
  mkdirSync(bin)
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  const shim = (name, script) =>
    writeFileSync(join(bin, name), "#!/bin/sh\nset -eu\n" + script, { mode: 0o700 })
  shim(
    "git",
    `
    if [ "\${1:-}" = ls-remote ]; then
      printf '%s\\trefs/tags/%s\\n%s\\trefs/tags/%s^{}\\n' "$LIVE_C_TAG_OBJECT" "$RELEASE_TAG" "$RELEASE_SHA" "$RELEASE_TAG"
    elif [ "\${15:-}" = fetch ]; then
      [ "\${16:-}" = --no-tags ]
      [ "\${17:-}" = --no-write-fetch-head ]
      [ "\${18:-}" = --depth=1 ]
      [ "\${19:-}" = "https://github.com/Omnividente/omp-desktop.git" ]
      [ "\${20:-}" = '${f.expected.harnessSha}' ]
      [ "\$#" = 20 ]
      # Only the test endpoint is substituted. Git resolves and stores the
      # genuine exact H object using the production fetch arguments.
      exec '${realGit}' -C '${checkout}' fetch --no-tags --no-write-fetch-head --depth=1 '${pathToFileURL(f.repositoryDirectory).href}' '${f.expected.harnessSha}'
    else
      exec '${realGit}' "$@"
    fi
  `,
  )
  shim(
    "node",
    `
    if [ "\${1:-}" = .github/scripts/verify-release-assets.mjs ]; then exit 0; fi
    exec '${process.execPath}' "$@"
  `,
  )
  shim(
    "gh",
    `
    case "$1/$2" in
      api/--method)
        [ "$3" = PATCH ]
        [ "$(cat "$TEST_LAST_READ")" = "/repos/Omnividente/omp-desktop/releases/latest" ]
        [ "$4" = "repos/Omnividente/omp-desktop/releases/$EXPECTED_RELEASE_ID" ]
        printf '%s\\n' "$*" >> "$TEST_PATCH"
        ;;
      api/*/status) echo status > "$TEST_LAST_READ"; printf 'success\\n' ;;
      api/*/releases/*) echo release > "$TEST_LAST_READ"; printf '{"id":%s,"body":"Original notes"}\n' "$EXPECTED_RELEASE_ID" ;;
      release/download) echo download > "$TEST_LAST_READ" ;;
      *) exit 88 ;;
    esac
  `,
  )
  writeFileSync(join(temp, "release-id"), f.env.EXPECTED_RELEASE_ID + "\n")
  writeFileSync(join(temp, "release-tag-sha"), f.env.RELEASE_SHA + "\n")
  const command = (patchPath) =>
    execFileSync("bash", ["-c", step], {
      cwd: checkout,
      env: {
        ...process.env,
        ...f.env,
        PATH: `${bin}:${process.env.PATH}`,
        TEST_RESPONSES: responses,
        TEST_PATCH: patchPath,
        TEST_LAST_READ: join(temp, "last-read"),
        NODE_OPTIONS: "--import " + pathToFileURL(preload).href,
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  const positive = join(temp, "permitted-mock-patch")
  command(positive)
  assert.equal(gitAtC("cat-file", "-t", f.expected.harnessSha), "commit")
  assert.equal(gitAtC("rev-parse", "HEAD"), f.expected.candidate.sourceSha)
  assert.throws(() => readFileSync(join(checkout, ".git", "FETCH_HEAD")), { code: "ENOENT" })
  const published = readFileSync(positive, "utf8")
  assert.equal(published.match(/api --method PATCH/g)?.length, 1)
  assert.match(published, /body=Original notes\n\n<details>/)
  assert.match(published, /Verified receipt archive SHA-256/)
  assert.match(readFileSync(positive, "utf8"), /make_latest=true/)

  for (const [kind, path] of [["step", "jobs/101/steps/6/logs"], ["archive", "artifacts/701/zip"]]) {
    const headers = replies[`${api}/${path}`].headers
    const original = headers.location
    headers.location = "https://unreviewed.example/private?sig=untrusted-value"
    writeFileSync(responses, JSON.stringify(replies))
    const refused = join(temp, `blocked-${kind}`)
    assert.throws(() => command(refused), (error) => {
      assert.equal(error.status, 1)
      assert.equal(
        error.stderr.trim(),
        `Future Stable admission: GitHub ${kind} redirect host or URL is not approved`,
      )
      return true
    })
    assert.throws(() => readFileSync(refused), { code: "ENOENT" })
    headers.location = original
  }

  // Replay a Pre-release approval at the Stable route. It is not a Stable approval.
  const stableApprovals = Object.keys(replies).find((url) =>
    url.endsWith(`/runs/${f.env.GITHUB_RUN_ID}/approvals`),
  )
  const wrong = [{ ...f.review, comment: f.approval.comment }]
  replies[stableApprovals].bytes = Buffer.from(JSON.stringify(wrong)).toString("base64")
  writeFileSync(responses, JSON.stringify(replies))
  const denied = join(temp, "denied-mock-patch")
  assert.throws(() => command(denied), {
    status: 1,
    stderr: /mismatched or duplicate protected approval/,
  })
  assert.throws(() => readFileSync(denied), { code: "ENOENT" })
})
