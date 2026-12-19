import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import test from "node:test"
import {
  collectFutureProductionEvidence,
  collectVerifiedProductionEvidence,
} from "./collect-production-evidence.mjs"
import { createProductionEvidenceTransport } from "./production-evidence-transport.mjs"

const project = "Omnividente/omp-desktop"
const api = `https://api.github.com/repos/${project}/actions`
const storage = "reviewed-synthetic-storage.example"
const expires = "2026-12-20T00:00:00Z"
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

function fixture(mutate = () => {}) {
  const expected = {
    repositoryId: 11,
    harnessSha: hex(3, 40),
    candidate: { ...release(2), buildRunId: 93, buildRunAttempt: 2 },
    baseline: release(1),
    runs: {
      install: { runId: 51, runAttempt: 2, workflowId: 71 },
      updater: { runId: 52, runAttempt: 1, workflowId: 72 },
    },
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
function futureFixture(observedRef, edit = () => {}) {
  return fixture((receipts) => {
    receipts.forEach((receipt, i) => {
      receipt.schemaVersion = 2
      receipt.workflowRef = qualifiedRef(cases[i].kind, observedRef)
    })
    edit(receipts)
  })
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
