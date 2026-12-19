import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import test from "node:test"
import { collectVerifiedProductionEvidence } from "./collect-production-evidence.mjs"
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
  assert(proof.receipts.every((receipt) => !Object.hasOwn(receipt, "jobKey")))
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
