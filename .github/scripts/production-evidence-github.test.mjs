import assert from "node:assert/strict"
import test from "node:test"
import {
  collectProductionEvidenceJobs,
  parseProductionReceiptUploadMarker,
} from "./production-evidence-github.mjs"

const project = "Omnividente/omp-desktop"
const api = `/repos/${project}/actions`
const harness = "a".repeat(40)
const digest = "d".repeat(64)
const timestamp = "2026-12-19T13:45:02.7281934Z "
const marker = (id = 701) => `OMP_PRODUCTION_RECEIPT_V1 artifact-id=${id} sha256=${digest}`
const recorder = "Record promotion receipt upload"
const success = { status: "completed", conclusion: "success" }

const jobSpecs = [
  [
    "Production normal NSIS clean startup/state (Windows Server 2022)",
    "production-normal-nsis-clean-startup",
    "windows-production-install",
    "Download and verify every immutable production asset",
    "Exercise real production normal NSIS startup and persistence",
    "Recheck immutable metadata and every asset before final acceptance",
    "NSIS",
  ],
  [
    "Production normal NSIS upgrade startup/state (Windows Server 2022)",
    "production-normal-nsis-upgrade-state",
    "windows-production-install",
    "Download and verify every immutable production asset",
    "Exercise real production normal NSIS startup and persistence",
    "Recheck immutable metadata and every asset before final acceptance",
    "NSIS",
  ],
  [
    "Production normal AppImage replacement native UI and state (Ubuntu 22.04)",
    "production-normal-appimage-replacement-state",
    "linux-production-install",
    "Acquire all immutable production assets with unchanged cryptographic verifier",
    "Exercise candidate first launch and shipped stable AppImage replacement",
    "Recheck frozen metadata and every immutable asset after native scenario",
    "AppImage",
  ],
  [
    "Actual production-trust broker SDK and FIRST target native UI (windows-2022)",
    "production-trust-new-broker-win32",
    "production-broker",
    "Acquire every production asset and verify production signatures",
    "Windows exact candidate onboarding then shipped stable state and separate PROBE actual SDK relaunch",
    "Freeze recheck every immutable release field and asset",
    "production SDK",
  ],
  [
    "Actual production-trust broker SDK and FIRST target native UI (ubuntu-22.04)",
    "production-trust-new-broker-linux",
    "production-broker",
    "Acquire every production asset and verify production signatures",
    "Linux exact candidate onboarding then shipped stable state and separate PROBE actual SDK relaunch",
    "Freeze recheck every immutable release field and asset",
    "production SDK",
  ],
]

function fixture() {
  const repository = { full_name: project, id: 11 }
  const expected = {
    repositoryId: repository.id,
    harnessSha: harness,
    runs: {
      install: { workflowId: 31, runId: 51, runAttempt: 2 },
      updater: { workflowId: 32, runId: 52, runAttempt: 1 },
    },
  }
  const json = new Map()
  const logs = new Map()
  const reads = []
  const workflow = (kind, start, end) => {
    const { workflowId, runId, runAttempt } = expected.runs[kind]
    const path = `${api}/runs/${runId}`
    const attempt = `${path}/attempts/${runAttempt}`
    const record = {
      id: runId,
      run_attempt: runAttempt,
      workflow_id: workflowId,
      path: `.github/workflows/production-${kind}-smoke.yml`,
      head_branch: "evidence-harness-v1",
      head_sha: harness,
      event: "workflow_dispatch",
      repository,
      head_repository: repository,
      // API URL fields are deliberately irrelevant to request construction.
      jobs_url: "https://example.invalid/ignore",
      logs_url: "https://example.invalid/ignore",
      ...success,
    }
    const jobs = jobSpecs
      .slice(start, end)
      .map(([name, , , acquisition, native, finalRecheck, receipt], index) => {
        const id = 101 + start + index
        const step = (name, number) => ({ name, number, ...success })
        const steps = [
          step(acquisition, 3),
          step(native, 5),
          step(finalRecheck, 8),
          step(`Create promotion receipt from successful ${receipt} evidence`, 9),
          step(`Upload required ${receipt} promotion receipt`, 10),
          step(recorder, 11),
        ]
        if (kind === "updater")
          steps.splice(2, 0, {
            name: "Native step for the other matrix OS",
            number: 6,
            status: "completed",
            conclusion: "skipped",
          })
        const log = `${api}/jobs/${id}/steps/11/logs`
        logs.set(
          log,
          Buffer.from(`${timestamp}##[group]Run recorder\r\n${timestamp}${marker(id + 600)}\r\n`),
        )
        return { id, name, run_id: runId, head_sha: harness, steps, ...success }
      })
    for (let i = 0; i < jobs.length; i += 2) {
      json.set(`${attempt}/jobs?per_page=2&page=${1 + i / 2}`, {
        total_count: jobs.length,
        jobs: jobs.slice(i, i + 2),
      })
    }
    json.set(path, structuredClone(record))
    json.set(attempt, { ...structuredClone(record), path: `${record.path}@${record.head_branch}` })
    return { current: json.get(path), attempt: json.get(attempt), jobs, path }
  }
  const install = workflow("install", 0, 3)
  const updater = workflow("updater", 3, 5)
  return {
    expected,
    json,
    logs,
    reads,
    install,
    updater,
    adapters: {
      async requestJson(path) {
        reads.push(path)
        assert(json.has(path), `Unexpected JSON request: ${path}`)
        return structuredClone(json.get(path))
      },
      async readStepLog(path, options) {
        reads.push(path)
        assert.deepEqual(options, { maxBytes: 64 * 1024 })
        assert(logs.has(path), `Unexpected log request: ${path}`)
        return logs.get(path)
      },
    },
  }
}

function collect({ expected, adapters }) {
  return collectProductionEvidenceJobs(expected, adapters)
}

test("collects five exact job and archive pins from the two fixed workflow attempts", async () => {
  const input = fixture()
  input.install.jobs[0].run_attempt = 2
  const { runs, artifactPins } = await collect(input)
  assert.deepEqual(
    runs.map((run) => ({
      repository: run.repository,
      headRepository: run.headRepository,
      path: run.path,
      workflowId: run.workflowId,
      runId: run.runId,
      runAttempt: run.runAttempt,
      latestAttempt: run.latestAttempt,
      headSha: run.headSha,
      event: run.event,
      status: run.status,
      conclusion: run.conclusion,
    })),
    ["install", "updater"].map((kind) => ({
      repository: project,
      headRepository: project,
      path: `.github/workflows/production-${kind}-smoke.yml`,
      ...input.expected.runs[kind],
      latestAttempt: input.expected.runs[kind].runAttempt,
      headSha: harness,
      event: "workflow_dispatch",
      ...success,
    })),
  )
  assert.deepEqual(
    runs.flatMap((run) => run.jobs),
    jobSpecs.map(([name], index) => ({
      id: 101 + index,
      runId: index < 3 ? 51 : 52,
      runAttempt: index < 3 ? 2 : 1,
      name,
      headSha: harness,
      ...success,
      requiredStepConclusions: {
        acquisition: "success",
        native: "success",
        finalRecheck: "success",
      },
    })),
  )
  assert.deepEqual(
    artifactPins,
    jobSpecs.map(([, role, jobKey], index) => {
      const [runId, runAttempt] = index < 3 ? [51, 2] : [52, 1]
      return {
        role,
        jobKey,
        runId,
        runAttempt,
        jobId: 101 + index,
        artifactId: 701 + index,
        name: `production-receipt-${runId}-${runAttempt}-${role}`,
        sha256: digest,
      }
    }),
  )
  assert.equal(input.reads.filter((path) => path.endsWith("/logs")).length, 5)
  assert(input.reads.includes(`${api}/runs/51/attempts/2/jobs?per_page=2&page=2`))
  assert(!input.reads.some((path) => path.includes("filter=latest")))
})

for (const [label, change, error] of [
  ["missing numeric repository pin", (f) => delete f.expected.repositoryId, /lookup pins/],
  ["malformed harness SHA", (f) => (f.expected.harnessSha = harness + "\n"), /lookup pins/],
  ["duplicate workflow pin", (f) => (f.expected.runs.updater.workflowId = 31), /lookup pins/],
  ["duplicate run pin", (f) => (f.expected.runs.updater.runId = 51), /lookup pins/],
  ["unusable attempt pin", (f) => (f.expected.runs.install.runAttempt = "2"), /lookup pins/],
  ["latest attempt is newer", (f) => (f.install.current.run_attempt += 1), /workflow repository/],
  ["missing latest attempt", (f) => delete f.install.current.run_attempt, /workflow repository/],
  ["exact attempt is older", (f) => (f.install.attempt.run_attempt -= 1), /workflow repository/],
  ["failed run", (f) => (f.updater.current.conclusion = "failure"), /workflow repository/],
  ["active attempt", (f) => (f.install.attempt.status = "in_progress"), /workflow repository/],
  ["foreign repository ID", (f) => (f.install.current.repository.id = 12), /workflow repository/],
  [
    "foreign head repository",
    (f) => (f.install.attempt.head_repository = { full_name: "other/desktop", id: 11 }),
    /workflow repository/,
  ],
  ["wrong workflow ID", (f) => (f.updater.attempt.workflow_id = 31), /workflow repository/],
  [
    "wrong workflow path",
    (f) => (f.updater.attempt.path = ".github/workflows/pr.yml"),
    /workflow repository/,
  ],
  ["wrong path suffix", (f) => (f.updater.attempt.path += "-other"), /workflow repository/],
  ["dispatch refs disagree", (f) => (f.updater.current.head_branch = "other"), /dispatch refs/],
  ["wrong event", (f) => (f.install.attempt.event = "pull_request"), /workflow repository/],
  [
    "unreviewed harness",
    (f) => (f.updater.current.head_sha = "b".repeat(40)),
    /workflow repository/,
  ],
  [
    "missing job on second page",
    (f) => f.json.get(`${api}/runs/51/attempts/2/jobs?per_page=2&page=2`).jobs.pop(),
    /job page/,
  ],
  [
    "extra jobs",
    (f) => f.json.get(`${api}/runs/51/attempts/2/jobs?per_page=2&page=1`).total_count++,
    /job page/,
  ],
  [
    "duplicate exact job",
    (f) => (f.install.jobs[2].name = f.install.jobs[1].name),
    /native job identity/,
  ],
  ["duplicate job ID", (f) => (f.install.jobs[1].id = f.install.jobs[0].id), /native job identity/],
  ["job from foreign run", (f) => (f.updater.jobs[0].run_id = 51), /native job identity/],
  ["job from another attempt", (f) => (f.updater.jobs[0].run_attempt = 2), /native job identity/],
  ["wrong job head", (f) => (f.install.jobs[1].head_sha = "c".repeat(40)), /native job identity/],
  ["native job skipped", (f) => (f.install.jobs[0].conclusion = "skipped"), /native job identity/],
  [
    "native step skipped",
    (f) => (f.install.jobs[0].steps[1].conclusion = "skipped"),
    /unsuccessful required step/,
  ],
  ["recheck out of order", (f) => (f.install.jobs[0].steps[2].number = 4), /misordered/],
  ["upload step absent", (f) => f.install.jobs[0].steps.splice(4, 1), /Upload required/],
  [
    "recorder step failed",
    (f) => (f.install.jobs[0].steps[5].conclusion = "failure"),
    /Record promotion/,
  ],
  [
    "duplicate recorder step",
    (f) => f.install.jobs[0].steps.push({ ...f.install.jobs[0].steps[5], number: 12 }),
    /Record promotion/,
  ],
  [
    "ambiguous recorder step number",
    (f) => (f.install.jobs[0].steps[5].number = 10),
    /step numbers/,
  ],
  [
    "artifact ID used for another role",
    (f) => f.logs.set(`${api}/jobs/102/steps/11/logs`, Buffer.from(marker())),
    /Artifact ID reused/,
  ],
  [
    "recorder API unavailable",
    (f) => {
      f.adapters.readStepLog = async () => {
        throw new Error("404 step logs")
      }
    },
    /404 step logs/,
  ],
]) {
  test(`rejects ${label}`, async () => {
    const input = fixture()
    change(input)
    await assert.rejects(collect(input), error)
  })
}

test("rejects a new attempt seen after reading the pinned jobs and markers", async () => {
  const input = fixture()
  const request = input.adapters.requestJson
  let currentReads = 0
  input.adapters.requestJson = async (path) => {
    const row = await request(path)
    if (path === input.install.path && ++currentReads === 2) row.run_attempt += 1
    return row
  }
  await assert.rejects(collect(input), /workflow repository/)
  assert.equal(input.reads.filter((path) => path.endsWith("/logs")).length, 5)
})

test("reads only one entire plain or UTC-timestamped canonical marker", () => {
  for (const log of [marker(), `output\n${timestamp}${marker()}\r\n`]) {
    assert.deepEqual(parseProductionReceiptUploadMarker(Buffer.from(log)), {
      artifactId: 701,
      sha256: digest,
    })
  }
})
for (const [label, bytes] of [
  ["no marker", Buffer.from("run completed")],
  ["embedded marker", Buffer.from(`recorder: ${marker()}`)],
  ["marker duplicated", Buffer.from(`${marker()}\n${timestamp}${marker()}\n`)],
  ["ambiguous canonical plus malformed marker", Buffer.from(`${marker()}\n${marker()} extra\n`)],
  ["leading zero", Buffer.from(marker("0701"))],
  ["zero ID", Buffer.from(marker(0))],
  ["unsafe ID", Buffer.from(marker("9007199254740993"))],
  ["uppercase digest", Buffer.from(marker().replace(digest, digest.toUpperCase()))],
  ["extra fields", Buffer.from(`${marker()} extra`)],
  ["lone trailing carriage return", Buffer.from(`${marker()}\r`)],
  ["oversized log", Buffer.alloc(64 * 1024 + 1)],
  ["unknown encoding", Buffer.from([255])],
]) {
  test(`rejects recorder log with ${label}`, () => {
    assert.throws(() => parseProductionReceiptUploadMarker(bytes))
  })
}
