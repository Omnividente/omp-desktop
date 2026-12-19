import { appendFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { parseProductionReceiptUploadMarker } from "./production-evidence-github.mjs"
import { createProductionEvidenceTransport } from "./production-evidence-transport.mjs"

const project = "Omnividente/omp-desktop"
const api = "https://api.github.com"
const root = `/repos/${project}/actions`
const branch = "dot/proof-552-evidence-upload"
const path = ".github/workflows/proof-552-upload.yml"
const role = "production-normal-appimage-replacement-state"
const stages = [
  "configuration",
  "producer identity",
  "selective recorder log",
  "artifact metadata and receipt archive",
  "final producer identity",
]
const stepNames = [
  "Prepare tiny synthetic receipt and pinned recorder",
  "Upload synthetic transport fixture",
  "Record promotion receipt upload",
]
const successful = (row) => row?.status === "completed" && row.conclusion === "success"

function requireThat(value) {
  if (!value) throw new Error("Unacceptable proof input or response")
}

function id(value) {
  requireThat(
    typeof value === "string" &&
      /^[1-9][0-9]*/.exec(value)?.[0] === value &&
      Number.isSafeInteger(Number(value)),
  )
  return Number(value)
}

function digest(value, length) {
  return (
    typeof value === "string" && value.length === length && /^[a-f0-9]+/.exec(value)?.[0] === value
  )
}

function validHostname(value) {
  return (
    typeof value === "string" &&
    value.length <= 253 &&
    value !== "api.github.com" &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?/.exec(
      value,
    )?.[0] === value
  )
}

export async function verify(env, fetchImpl = globalThis.fetch) {
  let stage = 0
  let apiStatus
  const enter = (next) => {
    stage = next
    apiStatus = undefined
  }
  try {
    requireThat(
      env.GITHUB_REPOSITORY === project &&
        env.GITHUB_REF === "refs/heads/dot/proof-552-evidence-verify" &&
        env.GITHUB_EVENT_NAME === "push" &&
        typeof env.PROOF_TOKEN === "string" &&
        env.PROOF_TOKEN.length > 0,
    )
    const runId = id(env.PROOF_RUN),
      runAttempt = id(env.PROOF_ATTEMPT),
      workflowId = id(env.PROOF_WORKFLOW),
      repositoryId = id(env.GITHUB_REPOSITORY_ID),
      jobId = id(env.PROOF_JOB),
      stepNumber = id(env.PROOF_STEP)
    const artifactId = id(env.PROOF_ARTIFACT)
    requireThat(
      repositoryId === 1305506982 && digest(env.PROOF_SHA, 40) && digest(env.PROOF_DIGEST, 64),
    )
    const harnessSha = env.PROOF_SHA
    const stepHost = env.PROOF_REVIEWED_STEP_HOST
    const archiveHost = env.PROOF_REVIEWED_ARCHIVE_HOST
    requireThat(validHostname(stepHost) && validHostname(archiveHost))
    const transport = createProductionEvidenceTransport({
      token: env.PROOF_TOKEN,
      redirectHosts: [...new Set([stepHost, archiveHost])],
      fetchImpl: async (target, options) => {
        requireThat(
          typeof target === "string" && options.method === "GET" && options.redirect === "manual",
        )
        const url = new URL(target)
        if (url.origin === api) {
          requireThat(
            target.startsWith(api + root + "/") &&
              options.headers.authorization === `Bearer ${env.PROOF_TOKEN}`,
          )
        } else {
          // A reviewed origin cannot substitute for the other role. No auth
          // header or unrelated options are permitted on a signed download.
          requireThat(
            ((stage === 2 && url.origin === `https://${stepHost}`) ||
              (stage === 3 && url.origin === `https://${archiveHost}`)) &&
              !url.username &&
              !url.password &&
              !url.hash &&
              isDeepStrictEqual(options.headers, { "accept-encoding": "identity" }),
          )
        }
        const response = await fetchImpl(target, options)
        if (
          url.origin === api &&
          Number.isInteger(response.status) &&
          response.status >= 400 &&
          response.status <= 599
        ) {
          apiStatus = response.status
        }
        return response
      },
    })
    enter(1)
    const runPath = `${root}/runs/${runId}`
    const attemptPath = `${runPath}/attempts/${runAttempt}`
    const validate = (row) => {
      requireThat(
        successful(row) &&
          row.id === runId &&
          row.run_attempt === runAttempt &&
          row.workflow_id === workflowId &&
          row.head_branch === branch &&
          row.head_sha === harnessSha &&
          row.event === "push" &&
          [path, `${path}@refs/heads/${branch}`, `${path}@${branch}`].includes(row.path) &&
          [row.repository, row.head_repository].every(
            (repo) => repo?.id === repositoryId && repo.full_name === project,
          ),
      )
    }
    validate(await transport.requestJson(runPath))
    validate(await transport.requestJson(attemptPath))
    const page = await transport.requestJson(`${attemptPath}/jobs?per_page=2&page=1`)
    requireThat(page?.total_count === 1 && Array.isArray(page.jobs) && page.jobs.length === 1)
    const [job] = page.jobs
    requireThat(
      successful(job) &&
        job.id === jobId &&
        job.name === "Synthetic transport fixture (not production)" &&
        job.run_id === runId &&
        job.head_sha === harnessSha &&
        (!Object.hasOwn(job, "run_attempt") || job.run_attempt === runAttempt) &&
        Array.isArray(job.steps) &&
        job.steps.every((step) => Number.isSafeInteger(step?.number) && step.number > 0) &&
        new Set(job.steps.map((step) => step.number)).size === job.steps.length,
    )
    let last = 0
    for (const name of stepNames) {
      const match = job.steps.filter((step) => step.name === name)
      requireThat(match.length === 1 && successful(match[0]) && match[0].number > last)
      last = match[0].number
    }
    requireThat(last === stepNumber)
    const logPath = `${root}/jobs/${jobId}/steps/${stepNumber}/logs`
    const pin = {
      artifactId,
      runId,
      runAttempt,
      role,
      name: `production-receipt-${runId}-${runAttempt}-${role}`,
      sha256: env.PROOF_DIGEST,
    }
    enter(2)
    const marker = parseProductionReceiptUploadMarker(
      await transport.readStepLog(logPath, { maxBytes: 64 * 1024 }),
    )
    requireThat(marker.artifactId === artifactId && marker.sha256 === pin.sha256)
    enter(3)
    const received = await transport.readProductionReceiptArtifact(pin, {
      repositoryId,
      harnessSha,
    })
    requireThat(
      isDeepStrictEqual(received, {
        fixture: "omp-552-transport-only",
        run: env.PROOF_RUN,
        attempt: env.PROOF_ATTEMPT,
        sha: harnessSha,
      }),
    )
    enter(4)
    validate(await transport.requestJson(runPath))
    return { state: "verified" }
  } catch {
    // Drop raw exception text and all API/download response data.
    return { state: "closed", stage: stages[stage], apiStatus }
  }
}

export function formatSummary(report) {
  const title = "### Synthetic transport verification (not production evidence)\n\n"
  if (report?.state === "verified") {
    return (
      title +
      "- State: **passed**\n- Selective recorder log, marker-pinned archive and isolated JSON fixture verified.\n"
    )
  }
  const stage = stages.includes(report?.stage) ? report.stage : "configuration"
  const status =
    Number.isInteger(report?.apiStatus) && report.apiStatus >= 400 && report.apiStatus <= 599
      ? ` (HTTP ${report.apiStatus})`
      : ""
  return (
    title +
    `- State: **failed closed**\n- Stage: ${stage}${status}\n- Verification: **not performed**\n`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await verify(process.env)
  try {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, formatSummary(report), "utf8")
    if (report.state !== "verified") {
      console.error("Synthetic transport verification failed closed; see Step Summary.")
      process.exitCode = 1
    } else {
      console.log("Synthetic transport verification passed. See Step Summary.")
    }
  } catch {
    console.error("Could not publish synthetic verification summary.")
    process.exitCode = 1
  }
}
