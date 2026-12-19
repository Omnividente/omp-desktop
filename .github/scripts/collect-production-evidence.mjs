import {
  assertFutureProductionEvidenceBindings,
  assertProductionEvidenceBindings,
} from "./production-evidence-bindings.mjs"
import { collectProductionEvidenceJobs } from "./production-evidence-github.mjs"
import { harnessRefName, requireLegacyProductionReceiptPins } from "./production-harness-ref.mjs"

// Legacy schema-1 diagnostics only; never use its output for future acceptance.
// Read-only composition, not a promotion decision. The caller must supply independently
// verified release/inventory and harness pins, a trusted transport, and perform any
// fresh final checks required before a write. No output is returned for partial evidence.
export async function collectVerifiedProductionEvidence(expected, transport) {
  requireLegacyProductionReceiptPins(expected)
  return collect(structuredClone(expected), transport, null)
}

// Schema-2 receipt binding only. This is not a host ref lookup, proof of
// uniqueness/immutability, source-tree validation or a release authorization.
// If any such proof is required and unavailable, the caller must stop here.
// Pin the full harnessRef and harnessSha independently before collecting.
export async function collectFutureProductionEvidence(expected, transport) {
  const pins = structuredClone(expected)
  harnessRefName(pins.harnessRef) // No missing-pin fallback to legacy semantics.
  return collect(pins, transport, pins.harnessRef)
}

async function collect(pins, transport, authorizedRef) {
  const { requestJson, readStepLog, readProductionReceiptArtifact } = transport
  const { runs, artifactPins, recheckCurrentRuns } = await collectProductionEvidenceJobs(
    pins,
    { requestJson, readStepLog },
    authorizedRef,
  )
  const { repositoryId, harnessSha } = pins
  const artifactContext = {
    repositoryId,
    harnessSha,
    ...(authorizedRef === null ? {} : { harnessRef: authorizedRef }),
  }
  const receipts = []
  for (const artifact of artifactPins) {
    const raw = await readProductionReceiptArtifact({ ...artifact }, { ...artifactContext })
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.hasOwn(raw, "jobId") ||
      raw.jobKey !== artifact.jobKey ||
      raw.role !== artifact.role ||
      raw.runId !== artifact.runId ||
      raw.runAttempt !== artifact.runAttempt
    ) {
      throw new Error("Production receipt does not match the recorded job role and attempt")
    }
    const { jobKey: _jobKey, ...receipt } = raw
    receipts.push({ ...receipt, jobId: artifact.jobId })
  }
  const check =
    authorizedRef === null
      ? assertProductionEvidenceBindings
      : assertFutureProductionEvidenceBindings
  check(pins, runs, receipts)
  // Archives take time to verify. Fail if either current run ceased to be the
  // reviewed successful attempt in the meantime, without reading the archives
  // again. A future writer still needs its separate immediately-pre-write check.
  await recheckCurrentRuns()
  return { runs, receipts, artifactPins }
}
