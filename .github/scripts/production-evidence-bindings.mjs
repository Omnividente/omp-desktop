// Pure consistency check for normalized JSON, not an artifact authenticator or a promotion gate.
// The caller must independently verify the signed release/harness pins, current latest baseline,
// successful tagged build ID/attempt and full published inventories (including asset bytes).
// Supply current GitHub run metadata and jobs from each exact attempt, never filter=latest.
// Map the three required, role-specific native workflow steps to their actual API conclusions.
// Authenticate each unexpired artifact to that run/attempt/job, bound and verify its bytes,
// and validate the native observations (including SDK-started process, state and restart for
// updater) before normalizing the three results. Raw uploads or an arbitrary signed harness
// are not trusted inputs. Call again against fresh identities immediately before promotion.
import { isDeepStrictEqual } from "node:util"
import { harnessRefName, requireLegacyProductionReceiptPins } from "./production-harness-ref.mjs"

const repository = "Omnividente/omp-desktop"
const workflows = {
  install: {
    path: ".github/workflows/production-install-smoke.yml",
    jobs: new Map([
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
    ]),
  },
  updater: {
    path: ".github/workflows/production-updater-smoke.yml",
    jobs: new Map([
      [
        "Actual production-trust broker SDK and FIRST target native UI (windows-2022)",
        "production-trust-new-broker-win32",
      ],
      [
        "Actual production-trust broker SDK and FIRST target native UI (ubuntu-22.04)",
        "production-trust-new-broker-linux",
      ],
    ]),
  },
}

const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const hash = (value, length) =>
  typeof value === "string" && value.length === length && /^[a-f0-9]+$/.test(value)

function requireThat(condition, message) {
  if (!condition) throw new Error(message)
}

function validateReleasePin(pin) {
  requireThat(
    typeof pin.tag === "string" &&
      /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(pin.tag) &&
      hash(pin.sourceSha, 40) &&
      hash(pin.tagObjectSha, 40) &&
      positiveId(pin.releaseId) &&
      Array.isArray(pin.assets) &&
      pin.assets.length > 0,
    "Invalid release pin",
  )
  // The trusted collector sorts the complete, verified inventory by name. An asset ID
  // changing with identical bytes is still a different release asset.
  const ids = new Set()
  const names = new Set()
  let previous = ""
  for (const asset of pin.assets) {
    requireThat(
      positiveId(asset.id) &&
        !ids.has(asset.id) &&
        positiveId(asset.bytes) &&
        typeof asset.name === "string" &&
        asset.name > previous &&
        !names.has(asset.name.toLowerCase()) &&
        hash(asset.sha256, 64),
      "Invalid or duplicate asset pin; expected the full inventory sorted by name",
    )
    previous = asset.name
    ids.add(asset.id)
    names.add(asset.name.toLowerCase())
  }
  // These are a minimum for the five native roles, not a replacement for the complete
  // signed release-asset verifier in the collector.
  const version = pin.tag.slice(1)
  for (const requiredName of [
    `OMP.Desktop_${version}_x64-setup.exe`,
    `OMP.Desktop_${version}_amd64.AppImage`,
    "latest.json",
    "release-assets-manifest.json",
  ]) {
    requireThat(
      pin.assets.some((asset) => asset.name === requiredName),
      "Missing required native asset or metadata pin",
    )
  }
  return ids
}

export function assertProductionReleaseInventories(baseline, candidate) {
  const baseAssetIds = validateReleasePin(baseline)
  const targetAssetIds = validateReleasePin(candidate)
  requireThat(![...targetAssetIds].some((id) => baseAssetIds.has(id)), "Shared release asset ID")
}

// expected.runs selects one {workflowId, runId, runAttempt} for each named workflow.
// Runs and receipts come from separate sources. A receipt cannot choose its own job,
// release, scenario, harness or workflow. Throw on the first absent or conflicting binding.
export function assertProductionEvidenceBindings(expected, runs, receipts) {
  requireLegacyProductionReceiptPins(expected)
  checkBindings(expected, runs, receipts, null)
}

// This layer checks normalized data, not its origin. Never select the schema
// by inspecting a receipt. The future caller must independently authorize one
// full ref and exact H for both workflows (not derive them from their output).
export function assertFutureProductionEvidenceBindings(expected, runs, receipts) {
  const name = harnessRefName(expected.harnessRef)
  checkBindings(expected, runs, receipts, { ref: expected.harnessRef, name })
}

function checkBindings(expected, runs, receipts, harness) {
  const { baseline, candidate, harnessSha } = expected
  assertProductionReleaseInventories(baseline, candidate)
  requireThat(
    positiveId(candidate.buildRunId) &&
      positiveId(candidate.buildRunAttempt) &&
      baseline.releaseId !== candidate.releaseId &&
      baseline.sourceSha !== candidate.sourceSha &&
      baseline.tag !== candidate.tag &&
      baseline.tagObjectSha !== candidate.tagObjectSha &&
      hash(harnessSha, 40) &&
      harnessSha !== candidate.sourceSha,
    "Invalid candidate, baseline or independent harness pin",
  )
  requireThat(
    Array.isArray(runs) && runs.length === 2,
    "Both production workflow runs are required",
  )
  requireThat(Array.isArray(receipts) && receipts.length === 5, "Five native receipts are required")

  const jobIds = new Set()
  const runIds = new Set()
  const workflowIds = new Set()
  for (const [kind, { path, jobs }] of Object.entries(workflows)) {
    const pin = expected.runs[kind]
    requireThat(
      positiveId(pin.workflowId) &&
        !workflowIds.has(pin.workflowId) &&
        positiveId(pin.runId) &&
        !runIds.has(pin.runId) &&
        pin.runId !== candidate.buildRunId &&
        positiveId(pin.runAttempt),
      "Invalid or duplicate production workflow pin",
    )
    runIds.add(pin.runId)
    workflowIds.add(pin.workflowId)
    const matching = runs.filter((run) => run.runId === pin.runId)
    requireThat(matching.length === 1, "Missing or duplicate workflow run")
    const [run] = matching
    requireThat(
      run.repository === repository &&
        run.headRepository === repository &&
        run.path === path &&
        run.workflowId === pin.workflowId &&
        run.event === "workflow_dispatch" &&
        run.headSha === harnessSha &&
        (harness === null || run.headBranch === harness.name) &&
        run.runAttempt === pin.runAttempt &&
        run.latestAttempt === pin.runAttempt &&
        run.status === "completed" &&
        run.conclusion === "success",
      "Wrong workflow source, attempt or conclusion",
    )
    requireThat(Array.isArray(run.jobs) && run.jobs.length === jobs.size, "Wrong native job count")
    for (const [name, role] of jobs) {
      const matchingJobs = run.jobs.filter((job) => job.name === name)
      requireThat(matchingJobs.length === 1, "Missing or duplicate native job")
      const [job] = matchingJobs
      requireThat(
        positiveId(job.id) &&
          !jobIds.has(job.id) &&
          job.runId === pin.runId &&
          job.runAttempt === pin.runAttempt &&
          job.headSha === harnessSha &&
          job.status === "completed" &&
          job.conclusion === "success" &&
          isDeepStrictEqual(job.requiredStepConclusions, {
            acquisition: "success",
            native: "success",
            finalRecheck: "success",
          }),
        "Wrong native job identity, attempt or conclusion",
      )
      jobIds.add(job.id)
      const matchedReceipts = receipts.filter((receipt) => receipt.role === role)
      requireThat(matchedReceipts.length === 1, "Missing or duplicate native role")
      requireThat(
        isDeepStrictEqual(matchedReceipts[0], {
          schemaVersion: harness === null ? 1 : 2,
          ...(harness === null ? {} : { workflowRef: `${repository}/${path}@${harness.ref}` }),
          repository,
          workflowPath: path,
          runId: pin.runId,
          runAttempt: pin.runAttempt,
          jobId: job.id,
          harnessSha,
          role,
          baseline,
          candidate,
          acquisition: "PASS",
          native: "PASS",
          finalRecheck: "PASS",
        }),
        "Native receipt does not match the successful job and exact release pins",
      )
    }
  }
}
