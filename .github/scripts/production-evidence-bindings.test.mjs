import assert from "node:assert/strict"
import test from "node:test"
import { assertProductionEvidenceBindings } from "./production-evidence-bindings.mjs"

const project = "Omnividente/omp-desktop"
const roleSets = [
  [
    [
      "Production normal NSIS clean startup/state (Windows Server 2022)",
      "production-normal-nsis-clean-startup",
    ],
    [
      "Production normal NSIS upgrade startup/state (Windows Server 2022)",
      "production-normal-nsis-upgrade-state",
    ],
    [
      "Production normal AppImage replacement native UI and state (Ubuntu 22.04)",
      "production-normal-appimage-replacement-state",
    ],
  ],
  [
    [
      "Actual production-trust broker SDK and FIRST target native UI (windows-2022)",
      "production-trust-new-broker-win32",
    ],
    [
      "Actual production-trust broker SDK and FIRST target native UI (ubuntu-22.04)",
      "production-trust-new-broker-linux",
    ],
  ],
]
const sha = (n, length) => n.toString(16).padStart(length, "0")

function release(n) {
  const version = `1.0.${n}`
  const assetNames = [
    `OMP.Desktop_${version}_amd64.AppImage`,
    `OMP.Desktop_${version}_x64-setup.exe`,
    "latest.json",
    "release-assets-manifest.json",
  ]
  return {
    tag: `v${version}`,
    releaseId: n,
    sourceSha: sha(n, 40),
    tagObjectSha: sha(n + 10, 40),
    assets: assetNames.map((name, i) => ({
      name,
      id: n * 100 + i,
      bytes: 42,
      sha256: sha(n * 100 + i, 64),
    })),
  }
}

function fixture() {
  const expected = {
    baseline: release(1),
    candidate: { ...release(2), buildRunId: 88, buildRunAttempt: 2 },
    harnessSha: sha(3, 40),
    runs: {
      install: { workflowId: 100, runId: 200, runAttempt: 2 },
      updater: { workflowId: 101, runId: 201, runAttempt: 1 },
    },
  }
  const receipts = []
  const runs = ["install", "updater"].map((kind, i) => {
    const { workflowId, runId, runAttempt } = expected.runs[kind]
    const path = `.github/workflows/production-${kind}-smoke.yml`
    const jobs = roleSets[i].map(([name, role], j) => {
      const jobId = 300 + 10 * i + j
      receipts.push(
        structuredClone({
          schemaVersion: 1,
          repository: project,
          workflowPath: path,
          runId,
          runAttempt,
          jobId,
          harnessSha: expected.harnessSha,
          role,
          baseline: expected.baseline,
          candidate: expected.candidate,
          acquisition: "PASS",
          native: "PASS",
          finalRecheck: "PASS",
        }),
      )
      return {
        id: jobId,
        runId,
        runAttempt,
        headSha: expected.harnessSha,
        name,
        status: "completed",
        conclusion: "success",
        requiredStepConclusions: {
          acquisition: "success",
          native: "success",
          finalRecheck: "success",
        },
      }
    })
    return {
      repository: project,
      headRepository: project,
      path,
      workflowId,
      runId,
      runAttempt,
      event: "workflow_dispatch",
      headSha: expected.harnessSha,
      latestAttempt: runAttempt,
      status: "completed",
      conclusion: "success",
      jobs,
    }
  })
  return { expected, runs, receipts }
}

const check = ({ expected, runs, receipts }) =>
  assertProductionEvidenceBindings(expected, runs, receipts)

test("binds two successful harness attempts and all five independent native receipts", () => {
  const input = fixture()
  input.runs.reverse()
  for (const run of input.runs) run.jobs.reverse()
  input.receipts.reverse()
  check(input)
})

test("legacy assertions accept implicit v1 pins but reject an explicitly supplied harnessRef", () => {
  const input = fixture()
  assert.doesNotThrow(() => check(input))
  for (const harnessRef of ["refs/tags/reviewed-harness", undefined, null]) {
    input.expected.harnessRef = harnessRef
    assert.throws(
      () => check(input),
      /Legacy production diagnostics cannot accept a harnessRef pin/,
    )
  }
})

// Even a defective collector cannot pass an inventory containing only its manifest,
// or one consistently missing a native carrier or updater metadata on either release.
for (const side of ["baseline", "candidate"]) {
  for (const match of [
    ".AppImage",
    "_x64-setup.exe",
    "latest.json",
    "release-assets-manifest.json",
  ]) {
    test(`rejects consistently missing ${side} ${match}`, () => {
      const input = fixture()
      for (const pin of [input.expected[side], ...input.receipts.map((receipt) => receipt[side])]) {
        pin.assets = pin.assets.filter((asset) => !asset.name.endsWith(match))
      }
      assert.throws(() => check(input))
    })
  }
}
test("rejects manifest-only inventories even when every source agrees", () => {
  const input = fixture()
  for (const source of [input.expected, ...input.receipts]) {
    for (const side of ["baseline", "candidate"]) {
      source[side].assets = source[side].assets.filter(
        (a) => a.name === "release-assets-manifest.json",
      )
    }
  }
  assert.throws(() => check(input))
})

// Mutate one field of a known-good fixture at a time; the pinned read-side values and
// the five decoded receipts are deliberately independent objects.
const replacements = [
  ["runs.0.path", ".github/workflows/pr.yml"],
  ["runs.0.workflowId", 99],
  ["runs.0.repository", "other/project"],
  ["runs.1.headRepository", "other/project"],
  ["runs.0.event", "pull_request"],
  ["runs.0.headSha", sha(2, 40)],
  ["runs.1.headSha", sha(9, 40)],
  ["runs.0.latestAttempt", 3],
  ["runs.0.runAttempt", 1],
  ["runs.1.status", "in_progress"],
  ["runs.1.conclusion", "failure"],
  ["runs.0.jobs.1.requiredStepConclusions.native", "skipped"],
  ["runs.1.jobs.0.requiredStepConclusions.acquisition", "failure"],
  ["runs.0.jobs.2.requiredStepConclusions.finalRecheck", null],
  ["runs.1.jobs.0.conclusion", "skipped"],
  ["runs.0.jobs.0.status", "queued"],
  ["runs.0.jobs.0.runAttempt", 1],
  ["runs.1.jobs.0.runId", 200],
  ["runs.0.jobs.0.headSha", sha(8, 40)],
  ["receipts.0.jobId", 301],
  ["receipts.0.runAttempt", 1],
  ["receipts.4.runId", 200],
  ["receipts.4.workflowPath", ".github/workflows/production-install-smoke.yml"],
  ["receipts.1.harnessSha", sha(8, 40)],
  ["receipts.0.schemaVersion", 2],
  ["receipts.0.finalRecheck", null],
  ["receipts.4.acquisition", "FAIL"],
  ["receipts.4.native", "SKIP"],
  ["receipts.2.role", "normal-linux"],
  ["receipts.2", { result: "PASS" }],
  ["receipts.0.candidate.tag", "v1.0.3"],
  ["receipts.2.candidate.sourceSha", sha(7, 40)],
  ["receipts.2.candidate.tagObjectSha", sha(7, 40)],
  ["receipts.3.candidate.releaseId", 99],
  ["receipts.4.candidate.buildRunId", 87],
  ["receipts.4.candidate.buildRunAttempt", 1],
  ["expected.candidate.buildRunAttempt", 3],
  ["expected.baseline.releaseId", 99],
  ["receipts.0.baseline.assets.3.sha256", sha(5, 64)],
  ["receipts.3.candidate.assets.0.sha256", sha(5, 64)],
  ["receipts.3.candidate.assets.1.id", 999],
  ["receipts.3.candidate.assets.1.bytes", 123],
  ["expected.candidate.assets.0.sha256", "absent"],
  ["expected.candidate.assets.0.id", 100],
  ["expected.harnessSha", sha(2, 40)],
  ["expected.candidate.buildRunId", 200],
]
for (const [path, replacement] of replacements) {
  test(`rejects a conflicting ${path}`, () => {
    const input = fixture()
    const keys = path.split(".")
    const field = keys.pop()
    const parent = keys.reduce((current, key) => current[key], input)
    assert(Object.hasOwn(parent, field))
    parent[field] = replacement
    assert.throws(() => check(input))
  })
}
for (const [label, change] of [
  [
    "missing build attempt in one native receipt",
    ({ receipts }) => {
      delete receipts[1].candidate.buildRunAttempt
    },
  ],
  [
    "missing build attempt in both the trusted pin and every receipt",
    ({ expected, receipts }) => {
      delete expected.candidate.buildRunAttempt
      for (const receipt of receipts) delete receipt.candidate.buildRunAttempt
    },
  ],
  [
    "invalid build attempt repeated consistently by all sources",
    ({ expected, receipts }) => {
      expected.candidate.buildRunAttempt = 0
      for (const receipt of receipts) receipt.candidate.buildRunAttempt = 0
    },
  ],
  ["missing run", ({ runs }) => runs.pop()],
  ["duplicate run", ({ runs }) => runs.splice(1, 1, runs[0])],
  ["missing Windows clean job", ({ runs }) => runs[0].jobs.shift()],
  ["duplicate clean instead of upgrade", ({ runs }) => runs[0].jobs.splice(1, 1, runs[0].jobs[0])],
  [
    "reused job ID across workflows",
    ({ runs, receipts }) => {
      runs[1].jobs[0].id = receipts[3].jobId = runs[0].jobs[0].id
    },
  ],
  ["missing Linux updater receipt", ({ receipts }) => receipts.pop()],
  ["duplicate role", ({ receipts }) => receipts.splice(0, 1, receipts[1])],
  ["incomplete inventory", ({ receipts }) => receipts[4].candidate.assets.pop()],
  ["missing trusted manifest pin", ({ expected }) => expected.baseline.assets.pop()],
]) {
  test(`rejects ${label}`, () => {
    const input = fixture()
    change(input)
    assert.throws(() => check(input))
  })
}
