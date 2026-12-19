import { assertProductionEvidenceBindings } from "./production-evidence-bindings.mjs"
import { collectProductionEvidenceJobs } from "./production-evidence-github.mjs"

// Read-only composition, not a promotion decision. The caller must supply independently
// verified release/inventory and harness pins, a trusted transport, and perform any
// fresh final checks required before a write. No output is returned for partial evidence.
export async function collectVerifiedProductionEvidence(expected, transport) {
  const pins = structuredClone(expected)
  const { requestJson, readStepLog, readProductionReceiptArtifact } = transport
  const { runs, artifactPins, recheckCurrentRuns } = await collectProductionEvidenceJobs(pins, {
    requestJson,
    readStepLog,
  })
  const { repositoryId, harnessSha } = pins
  const receipts = []
  for (const artifact of artifactPins) {
    const raw = await readProductionReceiptArtifact({ ...artifact }, { repositoryId, harnessSha })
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
  assertProductionEvidenceBindings(pins, runs, receipts)
  // Archives take time to verify. Fail if either current run ceased to be the
  // reviewed successful attempt in the meantime, without reading the archives
  // again. A future writer still needs its separate immediately-pre-write check.
  await recheckCurrentRuns()
  return { runs, receipts, artifactPins }
}
