import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { harnessRefName } from "./production-harness-ref.mjs"

const origin = "https://api.github.com"
const actions = "/repos/Omnividente/omp-desktop/actions"
const apiVersion = "2026-03-10" // Includes the per-job-step log endpoint.
const apiJsonLimit = 1024 * 1024
const stepLogLimit = 64 * 1024
const archiveLimit = 256 * 1024
const receiptLimit = 128 * 1024
const zipReader = fileURLToPath(new URL("./read-production-receipt-zip.py", import.meta.url))
const roles = new Set([
  "production-normal-nsis-clean-startup",
  "production-normal-nsis-upgrade-state",
  "production-normal-appimage-replacement-state",
  "production-trust-new-broker-win32",
  "production-trust-new-broker-linux",
])
const id = "([1-9][0-9]{0,15})"
const runRoute = new RegExp(
  `^${actions}/runs/${id}(?:/attempts/${id}(?:/jobs\\?per_page=2&page=[12])?)?$`,
)
const logRoute = new RegExp(`^${actions}/jobs/${id}/steps/${id}/logs$`)
const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const hash = (value, length) =>
  typeof value === "string" && value.length === length && /^[a-f0-9]+$/.test(value)

class TransportRejection extends Error {}
function requireThat(condition, reason) {
  if (!condition) throw new TransportRejection(reason)
}

function routeMatches(route, path) {
  if (typeof path !== "string") return false
  const match = route.exec(path)
  return match?.[0] === path && match.slice(1).every((part) => !part || positiveId(Number(part)))
}

function ordinaryHttpsRedirect(location, hosts) {
  requireThat(
    typeof location === "string" && !/[\u0000-\u0020\u007f\\]/.test(location),
    "Invalid GitHub download redirect",
  )
  const canonicalHost = /^https:\/\/([a-z0-9.-]+)\//.exec(location)?.[1]
  let url
  try {
    url = new URL(location)
  } catch {
    throw new TransportRejection("Invalid GitHub download redirect")
  }
  requireThat(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      url.hostname === canonicalHost &&
      hosts.has(canonicalHost),
    "GitHub download redirect host or URL is not approved",
  )
  return url.href
}

function abandon(streamOrReader) {
  try {
    void streamOrReader?.cancel().catch(() => {})
  } catch {
    // Cleanup cannot replace the original error or disclose adapter diagnostics.
  }
}

function checkActiveResponse(response, signal) {
  if (signal.aborted) {
    abandon(response.body)
    signal.throwIfAborted()
  }
}

async function boundedBody(response, maxBytes, signal) {
  const length = response.headers.get("content-length")
  const encoding = response.headers.get("content-encoding")
  const body = response.body
  let reader
  const stop = () => abandon(reader)
  try {
    requireThat(
      response.status === 200 &&
        body &&
        (encoding === null || encoding.toLowerCase() === "identity") &&
        (length === null || (/^[0-9]+$/.test(length) && Number(length) <= maxBytes)),
      "GitHub response did not meet status or body limits",
    )
    signal.throwIfAborted()
    reader = body.getReader()
    signal.addEventListener("abort", stop, { once: true })
    const chunks = []
    let bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      requireThat(value instanceof Uint8Array, "Unexpected GitHub response body type")
      bytes += value.byteLength
      requireThat(bytes <= maxBytes, "GitHub response exceeded body limit")
      chunks.push(value)
    }
    requireThat(
      length === null || Number(length) === bytes,
      "GitHub response size differs from header",
    )
    return Buffer.concat(chunks, bytes)
  } finally {
    signal.removeEventListener("abort", stop)
    abandon(reader ?? body)
    reader?.releaseLock()
  }
}

function verifiedArchiveJson(bytes) {
  let result
  try {
    result = spawnSync("python3", ["-I", "-B", zipReader], {
      // No inherited credentials, project modules, or shell.
      env: {},
      input: bytes,
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: receiptLimit,
      stdio: ["pipe", "pipe", "ignore"],
    })
  } catch {
    throw new TransportRejection("Cannot read production receipt archive")
  }
  requireThat(
    !result.error &&
      result.status === 0 &&
      result.stdout?.byteLength > 0 &&
      result.stdout.byteLength <= receiptLimit,
    "Invalid or unreadable production receipt archive",
  )
  try {
    return JSON.parse(result.stdout.toString("utf8"))
  } catch {
    throw new TransportRejection("Invalid production receipt JSON")
  }
}

function artifactMetadata(row, pin, repositoryId, harnessSha, headBranch, now) {
  const run = row?.workflow_run
  const expiresAt = Date.parse(row?.expires_at)
  requireThat(
    row?.id === pin.artifactId &&
      row.name === pin.name &&
      row.digest === `sha256:${pin.sha256}` &&
      positiveId(row.size_in_bytes) &&
      row.size_in_bytes <= archiveLimit &&
      row.expired === false &&
      typeof row.expires_at === "string" &&
      Number.isFinite(expiresAt) &&
      expiresAt > now &&
      run?.id === pin.runId &&
      run.repository_id === repositoryId &&
      run.head_repository_id === repositoryId &&
      run.head_sha === harnessSha &&
      // GitHub's artifact schema makes this field optional but not nullable.
      // Compare only a returned value; absence does not prove a dispatch ref.
      (headBranch === null || !Object.hasOwn(run, "head_branch") || run.head_branch === headBranch),
    "Production artifact metadata does not match the recorded upload or is expired",
  )
  return { size: row.size_in_bytes, expiresAt }
}

// Trusted caller supplies the pinned repository ID and harness SHA, and must
// review the exact redirect hostnames before allowing them. GitHub documents
// the signed Location, not a fixed host list; do not guess from suffixes.
export function createProductionEvidenceTransport({
  token,
  redirectHosts = [],
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  now = Date.now,
}) {
  requireThat(
    typeof token === "string" &&
      token.length > 0 &&
      !/[^\x21-\x7e]/.test(token) &&
      typeof fetchImpl === "function" &&
      typeof now === "function" &&
      positiveId(timeoutMs) &&
      timeoutMs <= 30000 &&
      Array.isArray(redirectHosts) &&
      redirectHosts.every(
        (host) =>
          typeof host === "string" &&
          /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(host) &&
          !/\s/.test(host) &&
          host !== "api.github.com",
      ),
    "Invalid GitHub evidence transport configuration",
  )
  const hosts = new Set(redirectHosts)

  function clock() {
    try {
      const current = now()
      if (Number.isFinite(current)) return current
    } catch {
      // The clock is an injectable dependency; its raw errors are not public.
    }
    throw new TransportRejection("GitHub evidence clock unavailable")
  }

  async function get(path, maxBytes, download = false) {
    const controller = new AbortController()
    let timer
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new TransportRejection("GitHub evidence request timed out"))
        controller.abort()
      }, timeoutMs)
    })
    try {
      return await Promise.race([
        deadline,
        (async () => {
          const options = { method: "GET", redirect: "manual", signal: controller.signal }
          const apiResponse = await fetchImpl(origin + path, {
            ...options,
            headers: {
              accept: "application/vnd.github+json",
              "accept-encoding": "identity",
              authorization: `Bearer ${token}`,
              "x-github-api-version": apiVersion,
            },
          })
          checkActiveResponse(apiResponse, controller.signal)
          if (!download) return await boundedBody(apiResponse, maxBytes, controller.signal)
          let url
          try {
            requireThat(
              apiResponse.status === 302 || apiResponse.status === 303,
              "GitHub did not return a signed download redirect",
            )
            url = ordinaryHttpsRedirect(apiResponse.headers.get("location"), hosts)
          } finally {
            abandon(apiResponse.body)
          }
          controller.signal.throwIfAborted()
          const downloadResponse = await fetchImpl(url, {
            ...options,
            // A signed URL conveys its own temporary access. No API credentials, even
            // if the downstream host returns another redirect or an error.
            headers: { "accept-encoding": "identity" },
          })
          checkActiveResponse(downloadResponse, controller.signal)
          return await boundedBody(downloadResponse, maxBytes, controller.signal)
        })(),
      ])
    } catch (error) {
      // Fetch errors can include the requested URL. Expose only local diagnostics.
      if (error instanceof TransportRejection) throw error
      throw new TransportRejection("GitHub evidence request failed")
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  async function json(path) {
    const bytes = await get(path, apiJsonLimit)
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
      throw new TransportRejection("Invalid GitHub evidence metadata response")
    }
  }

  return {
    async requestJson(path) {
      requireThat(routeMatches(runRoute, path), "Unapproved GitHub run or attempt route")
      return await json(path)
    },

    async readStepLog(path, { maxBytes }) {
      requireThat(
        routeMatches(logRoute, path) && positiveId(maxBytes) && maxBytes <= stepLogLimit,
        "Unapproved GitHub step log route or limit",
      )
      return await get(path, maxBytes, true)
    },

    async readProductionReceiptArtifact(input, { repositoryId, harnessSha, harnessRef }) {
      const headBranch = harnessRef === undefined ? null : harnessRefName(harnessRef)
      // Snapshot the primitive upload markers before doing the first await.
      const { artifactId, runId, runAttempt, role, name, sha256 } = input ?? {}
      const pin = { artifactId, runId, runAttempt, role, name, sha256 }
      requireThat(
        positiveId(pin?.artifactId) &&
          positiveId(pin.runId) &&
          positiveId(pin.runAttempt) &&
          roles.has(pin.role) &&
          pin.name === `production-receipt-${pin.runId}-${pin.runAttempt}-${pin.role}` &&
          hash(pin.sha256, 64) &&
          positiveId(repositoryId) &&
          hash(harnessSha, 40),
        "Invalid production artifact pin",
      )
      const listed = await json(
        `${actions}/runs/${pin.runId}/artifacts?per_page=2&name=${encodeURIComponent(pin.name)}`,
      )
      requireThat(
        listed?.total_count === 1 &&
          Array.isArray(listed.artifacts) &&
          listed.artifacts.length === 1,
        "Missing or duplicate production artifact name in the pinned run",
      )
      const path = `${actions}/artifacts/${pin.artifactId}`
      const listedPin = artifactMetadata(
        listed.artifacts[0],
        pin,
        repositoryId,
        harnessSha,
        headBranch,
        clock(),
      )
      const individual = await json(path)
      const artifact = artifactMetadata(
        individual,
        pin,
        repositoryId,
        harnessSha,
        headBranch,
        clock(),
      )
      requireThat(
        artifact.size === listedPin.size && artifact.expiresAt === listedPin.expiresAt,
        "Run and by-ID GitHub artifact metadata disagree",
      )
      const archive = await get(`${path}/zip`, artifact.size, true)
      requireThat(
        archive.byteLength === artifact.size &&
          createHash("sha256").update(archive).digest("hex") === pin.sha256 &&
          artifact.expiresAt > clock(),
        "Production artifact bytes changed, failed digest verification, or expired",
      )
      return verifiedArchiveJson(archive)
    },
  }
}
