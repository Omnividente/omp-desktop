// GitHub Actions metadata adapter for the reviewed production-evidence contract.
// No network defaults, downloads, release state changes or credential handling.
import { harnessRefName } from "./production-harness-ref.mjs"

const repository = "Omnividente/omp-desktop"
const actions = `/repos/${repository}/actions`
const recorder = "Record promotion receipt upload"
const marker = "OMP_PRODUCTION_RECEIPT_V1"
const maxLogBytes = 64 * 1024
const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const successful = (value) => value?.status === "completed" && value.conclusion === "success"

const installWindows = {
  jobKey: "windows-production-install",
  acquisition: "Download and verify every immutable production asset",
  native: "Exercise real production normal NSIS startup and persistence",
  finalRecheck: "Recheck immutable metadata and every asset before final acceptance",
  receipt: "NSIS",
}
const installLinux = {
  jobKey: "linux-production-install",
  acquisition: "Acquire all immutable production assets with unchanged cryptographic verifier",
  native: "Exercise candidate first launch and shipped stable AppImage replacement",
  finalRecheck: "Recheck frozen metadata and every immutable asset after native scenario",
  receipt: "AppImage",
}
const updater = (os) => ({
  jobKey: "production-broker",
  acquisition: "Acquire every production asset and verify production signatures",
  native: `${os} exact candidate onboarding then shipped stable state and separate PROBE actual SDK relaunch`,
  finalRecheck: "Freeze recheck every immutable release field and asset",
  receipt: "production SDK",
})
const workflows = {
  install: {
    path: ".github/workflows/production-install-smoke.yml",
    jobs: [
      ...["clean", "upgrade"].map((scenario) => ({
        ...installWindows,
        name: `Production normal NSIS ${scenario} startup/state (Windows Server 2022)`,
        role:
          scenario === "clean"
            ? "production-normal-nsis-clean-startup"
            : "production-normal-nsis-upgrade-state",
      })),
      {
        ...installLinux,
        name: "Production normal AppImage replacement native UI and state (Ubuntu 22.04)",
        role: "production-normal-appimage-replacement-state",
      },
    ],
  },
  updater: {
    path: ".github/workflows/production-updater-smoke.yml",
    jobs: [
      {
        ...updater("Windows"),
        name: "Actual production-trust broker SDK and FIRST target native UI (windows-2022)",
        role: "production-trust-new-broker-win32",
      },
      {
        ...updater("Linux"),
        name: "Actual production-trust broker SDK and FIRST target native UI (ubuntu-22.04)",
        role: "production-trust-new-broker-linux",
      },
    ],
  },
}

function requireThat(condition, reason) {
  if (!condition) throw new Error(reason)
}

export function parseProductionReceiptUploadMarker(bytes) {
  requireThat(
    bytes instanceof Uint8Array && bytes.byteLength <= maxLogBytes,
    "Invalid recorder log size",
  )
  // The Runner may prepend its UTC timestamp. Accept only the complete message
  // line; echoed scripts, unrelated output and embedded marker text do not count.
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z /
  const markers = text
    .split(/\r?\n/)
    .map((line) => line.replace(timestamp, ""))
    .filter((line) => line.startsWith(marker))
  requireThat(markers.length === 1, "Missing or duplicate receipt upload marker")
  const match = /^OMP_PRODUCTION_RECEIPT_V1 artifact-id=([1-9][0-9]*) sha256=([a-f0-9]{64})$/.exec(
    markers[0],
  )
  const artifactId = Number(match?.[1])
  requireThat(match?.[0] === markers[0] && positiveId(artifactId), "Invalid receipt upload marker")
  return { artifactId, sha256: match[2] }
}

function sameWorkflowPath(actual, expected, branch, harness) {
  if (harness !== null) {
    // A bare path or short suffix cannot establish the namespace. Only the
    // marker-bound v2 runner receipt supplies that observation. Do not ignore
    // a conflicting namespace if REST does include one.
    return (
      branch === harness.name &&
      (actual === expected ||
        actual === `${expected}@${branch}` ||
        actual === `${expected}@${harness.ref}`)
    )
  }
  // REST can return the path alone or append its workflow ref. Never truncate
  // an arbitrary suffix and never use any ref or URL returned here as a request.
  return (
    actual === expected ||
    [branch, `refs/heads/${branch}`, `refs/tags/${branch}`].some(
      (ref) => actual === `${expected}@${ref}`,
    )
  )
}

function checkRun(row, workflow, pin, repositoryId, harnessSha, harness) {
  requireThat(
    successful(row) &&
      row.id === pin.runId &&
      row.run_attempt === pin.runAttempt &&
      row.workflow_id === pin.workflowId &&
      row.event === "workflow_dispatch" &&
      row.head_sha === harnessSha &&
      typeof row.head_branch === "string" &&
      row.head_branch.length > 0 &&
      sameWorkflowPath(row.path, workflow.path, row.head_branch, harness) &&
      [row.repository, row.head_repository].every(
        (repo) => repo?.id === repositoryId && repo.full_name === repository,
      ),
    "Wrong production workflow repository, path, SHA, attempt, or conclusion",
  )
}

async function exactJobs(requestJson, path, expectedCount) {
  const pageSize = 2
  const jobs = []
  for (let page = 1; jobs.length < expectedCount; page += 1) {
    const row = await requestJson(`${path}?per_page=${pageSize}&page=${page}`)
    requireThat(
      row?.total_count === expectedCount &&
        Array.isArray(row.jobs) &&
        row.jobs.length === Math.min(pageSize, expectedCount - jobs.length),
      "Missing, extra, or inconsistent exact-attempt job page",
    )
    jobs.push(...row.jobs)
  }
  return jobs
}

function checkSteps(job, expected) {
  const names = [
    expected.acquisition,
    expected.native,
    expected.finalRecheck,
    `Create promotion receipt from successful ${expected.receipt} evidence`,
    `Upload required ${expected.receipt} promotion receipt`,
    recorder,
  ]
  requireThat(
    Array.isArray(job.steps) &&
      job.steps.every((step) => positiveId(step?.number)) &&
      new Set(job.steps.map((step) => step.number)).size === job.steps.length,
    "Missing or ambiguous GitHub step numbers",
  )
  let previous = 0
  return names.map((name) => {
    const matching = job.steps.filter((step) => step.name === name)
    const [step] = matching
    requireThat(
      matching.length === 1 && successful(step) && step.number > previous,
      `Missing, duplicated, misordered, or unsuccessful required step: ${name}`,
    )
    previous = step.number
    return step
  })
}

// Adapters accept only constructed relative API paths and use Actions: read.
// readStepLog must enforce its stream byte limit, authenticate only the API
// request, and return the raw step bytes, never the full job log. This function
// deliberately does not authenticate artifact bytes or approve a release.
export async function collectProductionEvidenceJobs(
  expected,
  { requestJson, readStepLog },
  authorizedRef = null,
) {
  const { repositoryId, harnessSha } = expected
  const harness =
    authorizedRef === null ? null : { ref: authorizedRef, name: harnessRefName(authorizedRef) }
  const entries = Object.entries(workflows).map(([kind, workflow]) => {
    const { workflowId, runId, runAttempt } = expected.runs?.[kind] ?? {}
    return [workflow, { workflowId, runId, runAttempt }]
  })
  requireThat(
    positiveId(repositoryId) &&
      typeof harnessSha === "string" &&
      harnessSha.length === 40 &&
      /^[a-f0-9]+$/.test(harnessSha) &&
      entries.every(([, pin]) =>
        [pin?.workflowId, pin?.runId, pin?.runAttempt].every(positiveId),
      ) &&
      new Set(entries.map(([, pin]) => pin.workflowId)).size === entries.length &&
      new Set(entries.map(([, pin]) => pin.runId)).size === entries.length,
    "Missing or invalid production evidence lookup pins",
  )
  const jobIds = new Set()
  const artifactIds = new Set()
  const runs = []
  const artifactPins = []
  const dispatchRefs = new Map()
  for (const [workflow, pin] of entries) {
    const runPath = `${actions}/runs/${pin.runId}`
    const attemptPath = `${runPath}/attempts/${pin.runAttempt}`
    const current = await requestJson(runPath)
    checkRun(current, workflow, pin, repositoryId, harnessSha, harness)
    const attempt = await requestJson(attemptPath)
    checkRun(attempt, workflow, pin, repositoryId, harnessSha, harness)
    requireThat(current.head_branch === attempt.head_branch, "Workflow dispatch refs disagree")
    dispatchRefs.set(pin.runId, current.head_branch)
    const jobRows = await exactJobs(requestJson, `${attemptPath}/jobs`, workflow.jobs.length)
    const jobs = []
    for (const required of workflow.jobs) {
      const byName = jobRows.filter((row) => row?.name === required.name)
      const [job] = byName
      requireThat(
        byName.length === 1 &&
          successful(job) &&
          positiveId(job.id) &&
          !jobIds.has(job.id) &&
          job.run_id === pin.runId &&
          // Some API versions omit this property. Membership comes from
          // the exact-attempt endpoint; a conflicting field is never accepted.
          (!Object.hasOwn(job, "run_attempt") || job.run_attempt === pin.runAttempt) &&
          job.head_sha === harnessSha &&
          // GitHub's job schema permits null. No value is not proof of a ref;
          // it does not replace the required qualified receipt.
          (harness === null ||
            !Object.hasOwn(job, "head_branch") ||
            job.head_branch === null ||
            job.head_branch === harness.name),
        `Wrong native job identity, attempt, or conclusion: ${required.role}`,
      )
      jobIds.add(job.id)
      const [acquisition, native, finalRecheck, , , record] = checkSteps(job, required)
      const logPath = `${actions}/jobs/${job.id}/steps/${record.number}/logs`
      const { artifactId, sha256 } = parseProductionReceiptUploadMarker(
        await readStepLog(logPath, { maxBytes: maxLogBytes }),
      )
      requireThat(!artifactIds.has(artifactId), "Artifact ID reused across native jobs")
      artifactIds.add(artifactId)
      jobs.push({
        id: job.id,
        runId: job.run_id,
        runAttempt: attempt.run_attempt,
        headSha: job.head_sha,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion,
        requiredStepConclusions: {
          acquisition: acquisition.conclusion,
          native: native.conclusion,
          finalRecheck: finalRecheck.conclusion,
        },
      })
      artifactPins.push({
        role: required.role,
        jobKey: required.jobKey,
        jobId: job.id,
        runId: job.run_id,
        runAttempt: attempt.run_attempt,
        artifactId,
        name: `production-receipt-${job.run_id}-${attempt.run_attempt}-${required.role}`,
        sha256,
      })
    }
    runs.push({
      repository: attempt.repository.full_name,
      headRepository: attempt.head_repository.full_name,
      path: workflow.path,
      workflowId: attempt.workflow_id,
      runId: attempt.id,
      runAttempt: attempt.run_attempt,
      latestAttempt: current.run_attempt,
      headSha: attempt.head_sha,
      ...(harness === null ? {} : { headBranch: attempt.head_branch }),
      event: attempt.event,
      status: attempt.status,
      conclusion: attempt.conclusion,
      jobs,
    })
  }
  // Reuse the same pinned inputs and original dispatch refs after any longer
  // evidence read. This is a fresh read of both runs, not an atomic lock.
  const recheckCurrentRuns = async () => {
    for (const [workflow, pin] of entries) {
      const current = await requestJson(`${actions}/runs/${pin.runId}`)
      checkRun(current, workflow, pin, repositoryId, harnessSha, harness)
      requireThat(
        current.head_branch === dispatchRefs.get(pin.runId),
        "Workflow dispatch ref changed",
      )
    }
  }
  // Reject reruns seen during marker collection before archive downloads.
  await recheckCurrentRuns()
  return { runs, artifactPins, recheckCurrentRuns }
}
