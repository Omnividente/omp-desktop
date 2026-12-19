import { appendFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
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
  "step redirect",
  "archive redirect",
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

function candidateHostname(location) {
  const match = /^https:\/\/([a-z0-9.-]+)\//.exec(location ?? "")
  requireThat(match && !/[\u0000-\u0020\u007f\\]/.test(location))
  const url = new URL(location)
  requireThat(
    url.protocol === "https:" &&
      url.hostname === match[1] &&
      validHostname(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash,
  )
  return url.hostname
}

export async function discover(env, fetchImpl = globalThis.fetch) {
  let stage = 0
  let apiStatus
  const enter = (next) => {
    stage = next
    apiStatus = undefined
  }
  try {
    requireThat(
      env.GITHUB_REPOSITORY === project &&
        env.GITHUB_REF === "refs/heads/dot/proof-552-evidence-read" &&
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
    const baseConfig = { token: env.PROOF_TOKEN, redirectHosts: [] }
    const apiFetch = async (target, options) => {
      // Enforce all requests from this discovery probe independently of transport.
      requireThat(
        typeof target === "string" &&
          target.startsWith(api + root + "/") &&
          options.method === "GET" &&
          options.redirect === "manual",
      )
      const response = await fetchImpl(target, options)
      if (Number.isInteger(response.status) && response.status >= 400 && response.status <= 599) {
        apiStatus = response.status
      }
      return response
    }
    const transport = createProductionEvidenceTransport({ ...baseConfig, fetchImpl: apiFetch })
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
    const zipPath = `${root}/artifacts/${artifactId}/zip`
    const pin = {
      artifactId,
      runId,
      runAttempt,
      role,
      name: `production-receipt-${runId}-${runAttempt}-${role}`,
      sha256: env.PROOF_DIGEST,
    }
    const readHostname = async (route, read) => {
      let host
      const inspector = createProductionEvidenceTransport({
        ...baseConfig,
        fetchImpl: async (target, options) => {
          const response = await apiFetch(target, options)
          if (target === api + route && [302, 303].includes(response.status)) {
            host = candidateHostname(response.headers.get("location"))
          }
          return response
        },
      })
      let denied = false
      try {
        await read(inspector)
      } catch (error) {
        denied = error.message === "GitHub download redirect host or URL is not approved"
      }
      requireThat(denied && validHostname(host))
      return host
    }
    enter(2)
    const step = await readHostname(logPath, (t) => t.readStepLog(logPath, { maxBytes: 64 * 1024 }))
    enter(3)
    const archive = await readHostname(zipPath, (t) =>
      t.readProductionReceiptArtifact(pin, { repositoryId, harnessSha }),
    )
    enter(4)
    validate(await transport.requestJson(runPath))
    return { state: "discovered", step, archive }
  } catch {
    // Drop exception text and all partially discovered data.
    return { state: "closed", stage: stages[stage], apiStatus }
  }
}

export function formatSummary(report) {
  const title = "### Synthetic transport discovery (not production evidence)\n\n"
  if (
    report?.state === "discovered" &&
    validHostname(report.step) &&
    validHostname(report.archive)
  ) {
    return (
      title +
      [
        "- State: **two redirect candidates; neither approved nor fetched**",
        `- Recorder step hostname: \`${report.step}\``,
        `- Artifact archive hostname: \`${report.archive}\``,
        "- Verification: **not performed**",
      ].join("\n") +
      "\n"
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

export function formatDiscoveryOutputs(report) {
  const { state, step, archive } = report ?? {}
  if (state !== "discovered" || !validHostname(step) || !validHostname(archive)) return null
  return `recorder_hostname=${step}\narchive_hostname=${archive}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await discover(process.env)
  try {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, formatSummary(report), "utf8")
    const outputs = formatDiscoveryOutputs(report)
    if (outputs === null) {
      console.error("Synthetic discovery failed closed; see Step Summary.")
      process.exitCode = 1
    } else {
      await appendFile(process.env.GITHUB_OUTPUT, outputs, "utf8")
      console.log(
        "Discovery only; no redirects followed and no receipt was verified. See Step Summary.",
      )
    }
  } catch {
    console.error("Could not publish synthetic discovery summary or outputs.")
    process.exitCode = 1
  }
}
