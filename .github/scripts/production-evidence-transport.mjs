import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { harnessRefName } from "./production-harness-ref.mjs"

const origin = "https://api.github.com"
const repositoryRoute = "/repos/Omnividente/omp-desktop"
const releases = `${repositoryRoute}/releases`
const actions = `${repositoryRoute}/actions`
const apiVersion = "2026-03-10" // Includes the per-job-step log endpoint.
const actionsMetaPath = "/meta"
const manifestHosts = Object.freeze(["release-assets.githubusercontent.com"])
// The pattern only filters published DNS names; it does not authorize an account.
const actionStorageName = /^productionresultssa(?:0|[1-9][0-9]*)\.blob\.core\.windows\.net(?![\s\S])/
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
const publicationJobsRoute = new RegExp(
  `^${actions}/runs/${id}/attempts/${id}/jobs\\?per_page=100&page=1$`,
)
const approvalRoute = new RegExp(`^${actions}/runs/${id}/approvals$`)
const statusRoute = new RegExp(`^${repositoryRoute}/commits/[a-f0-9]{40}/statuses[?]per_page=100$`)
const oid = "[a-f0-9]{40}"
const tag = "v(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)"
const signedMetadataRoute = new RegExp(
  `^${repositoryRoute}/(?:releases/(?:latest|${id}|tags/${tag})|git/tags/${oid}|commits/${oid}|compare/${oid}\\.\\.\\.main|actions/workflows/(?:release-artifacts|promote-release|production-install-smoke|production-updater-smoke|updater-e2e)\\.yml)$`,
)
function exactRefRoute(path) {
  const prefix = repositoryRoute + "/git/ref/"
  if (typeof path !== "string" || !path.startsWith(prefix)) return false
  try {
    harnessRefName("refs/" + path.slice(prefix.length))
    return true
  } catch {
    return false
  }
}
const logRoute = new RegExp(`^${actions}/jobs/${id}/steps/${id}/logs$`)
const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const hash = (value, length) =>
  typeof value === "string" && value.length === length && /^[a-f0-9]+$/.test(value)

class TransportRejection extends Error {}

// Only the internal download kind is safe to show in the Stable job. Never
// include the signed Location, its hostname, or a fetch exception here.
export class EvidenceRedirectRejection extends TransportRejection {
  constructor(kind) {
    super(`GitHub ${kind} redirect host or URL is not approved`)
  }
}

function requireThat(condition, reason) {
  if (!condition) throw new TransportRejection(reason)
}

function routeMatches(route, path) {
  if (typeof path !== "string") return false
  const match = route.exec(path)
  return match?.[0] === path && match.slice(1).every((part) => !part || positiveId(Number(part)))
}

function ordinaryHttpsRedirect(location, hosts, kind) {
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
      url.hostname === canonicalHost,
    "Invalid GitHub download redirect",
  )
  if (!hosts.has(canonicalHost)) throw new EvidenceRedirectRejection(kind)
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

// JSON.parse alone hides duplicate object properties. The Meta response is a
// new trust input; reject ambiguous values even when a later key would look valid.
function requireUniqueMetaKeys(text) {
  const stack = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      const start = i++
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++
        i++
      }
      let next = i + 1
      while (next < text.length && /[ \r\n\t]/.test(text[next])) next++
      if (text[next] === ":") {
        const key = JSON.parse(text.slice(start, i + 1))
        const keys = stack.at(-1)
        if (!(keys instanceof Set) || keys.has(key)) throw new Error()
        keys.add(key)
      }
    } else if (text[i] === "{" || text[i] === "[") {
      stack.push(text[i] === "{" ? new Set() : null)
      if (stack.length > 64) throw new Error()
    } else if (text[i] === "}" || text[i] === "]") {
      stack.pop()
    }
  }
}

function exactActionsStorageHosts(bytes) {
  let metadata
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    metadata = JSON.parse(text)
    requireUniqueMetaKeys(text)
  } catch {
    throw new TransportRejection("Invalid GitHub Actions delivery metadata")
  }
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  const exactDns =
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?(?![\s\S])/
  const validList = (list, wildcardAllowed) =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.length <= 4096 &&
    list.every((host) => {
      if (typeof host !== "string" || host.length === 0 || host.length > 253) return false
      return exactDns.test(wildcardAllowed && host.startsWith("*.") ? host.slice(2) : host)
    })
  const domains = metadata?.domains
  const actions = domains?.actions
  const exact = domains?.actions_inbound?.full_domains
  requireThat(
    object(metadata) &&
      object(domains) &&
      object(domains.actions_inbound) &&
      validList(actions, true) &&
      validList(exact, false),
    "Invalid GitHub Actions delivery metadata",
  )
  const published = new Set(actions.filter((host) => actionStorageName.test(host)))
  const hosts = new Set(exact.filter((host) => actionStorageName.test(host) && published.has(host)))
  requireThat(hosts.size > 0, "Invalid GitHub Actions delivery metadata")
  return hosts
}

// The production caller selects one fresh official Actions delivery snapshot.
// Explicit host sets remain available for isolated/legacy transport fixtures,
// and cannot supplement or substitute for the official snapshot.
export function createProductionEvidenceTransport({
  token,
  officialActionsMetadata = false,
  redirectHosts = [],
  redirectHostsByKind,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  now = Date.now,
}) {
  const kinds = ["step", "archive", "manifest"]
  const validHosts = (hosts) =>
    Array.isArray(hosts) &&
    hosts.every(
      (host) =>
        typeof host === "string" &&
        host.length <= 253 &&
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(host) &&
        !/\s/.test(host) &&
        host !== "api.github.com",
    )
  requireThat(
    typeof token === "string" &&
      token.length > 0 &&
      !/[^\x21-\x7e]/.test(token) &&
      typeof fetchImpl === "function" &&
      typeof now === "function" &&
      positiveId(timeoutMs) &&
      timeoutMs <= 30000 &&
      validHosts(redirectHosts) &&
      typeof officialActionsMetadata === "boolean" &&
      (!officialActionsMetadata ||
        (redirectHosts.length === 0 && redirectHostsByKind === undefined)) &&
      (redirectHostsByKind === undefined ||
        (redirectHosts.length === 0 &&
          redirectHostsByKind &&
          Object.keys(redirectHostsByKind).length === kinds.length &&
          kinds.every(
            (kind) =>
              Object.hasOwn(redirectHostsByKind, kind) && validHosts(redirectHostsByKind[kind]),
          ))),
    "Invalid GitHub evidence transport configuration",
  )
  const hosts = new Map(
    kinds.map((kind) => [
      kind,
      new Set(
        officialActionsMetadata && kind === "manifest"
          ? manifestHosts
          : redirectHostsByKind?.[kind] ?? redirectHosts,
      ),
    ]),
  )

  // Share the first result (including a rejection) within this evidence reader.
  // Never reuse it across processes or retry with a stale hard-coded list.
  let actionStorageSnapshot
  function readActionStorageSnapshot() {
    actionStorageSnapshot ??= get(actionsMetaPath, apiJsonLimit, false, false, true).then(
      exactActionsStorageHosts,
    )
    return actionStorageSnapshot
  }

  function clock() {
    try {
      const current = now()
      if (Number.isFinite(current)) return current
    } catch {
      // The clock is an injectable dependency; its raw errors are not public.
    }
    throw new TransportRejection("GitHub evidence clock unavailable")
  }

  async function get(path, maxBytes, download = false, missingOK = false, publicMeta = false) {
    const allowedHosts =
      officialActionsMetadata && (download === "step" || download === "archive")
        ? await readActionStorageSnapshot()
        : hosts.get(download)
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
            ...(publicMeta && { credentials: "omit", cache: "no-store" }),
            headers: {
              accept:
                download === "manifest"
                  ? "application/octet-stream"
                  : "application/vnd.github+json",
              "accept-encoding": "identity",
              ...(!publicMeta && { authorization: `Bearer ${token}` }),
              "x-github-api-version": apiVersion,
            },
          })
          checkActiveResponse(apiResponse, controller.signal)
          if (
            publicMeta &&
            (apiResponse.redirected || (apiResponse.url && apiResponse.url !== origin + actionsMetaPath))
          ) {
            abandon(apiResponse.body)
            throw new TransportRejection("Invalid GitHub Actions delivery metadata")
          }
          if (missingOK && apiResponse.status === 404) {
            abandon(apiResponse.body)
            return null
          }
          if (!download || (download === "manifest" && apiResponse.status === 200))
            return await boundedBody(apiResponse, maxBytes, controller.signal)
          let url
          try {
            requireThat(
              apiResponse.status === 302 || apiResponse.status === 303,
              "GitHub did not return a signed download redirect",
            )
            url = ordinaryHttpsRedirect(
              apiResponse.headers.get("location"),
              allowedHosts,
              download,
            )
          } finally {
            abandon(apiResponse.body)
          }
          controller.signal.throwIfAborted()
          const downloadResponse = await fetchImpl(url, {
            ...options,
            // A signed URL conveys its own temporary access. No API credentials, even
            // if the downstream host returns another redirect or an error.
            credentials: "omit",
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

  async function json(path, missingOK = false) {
    const bytes = await get(path, apiJsonLimit, false, missingOK)
    if (bytes === null) return null
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
      throw new TransportRejection("Invalid GitHub evidence metadata response")
    }
  }

  return {
    async requestJson(path) {
      requireThat(
        path === repositoryRoute ||
          routeMatches(runRoute, path) ||
          routeMatches(publicationJobsRoute, path) ||
          routeMatches(approvalRoute, path) ||
          routeMatches(statusRoute, path),
        "Unapproved GitHub run or attempt route",
      )
      return await json(path)
    },

    async readReleaseEvidenceJson(path, { missingOK = false } = {}) {
      const exactRef = exactRefRoute(path)
      requireThat(
        typeof missingOK === "boolean" &&
          (exactRef || (!missingOK && routeMatches(signedMetadataRoute, path))),
        "Unapproved GitHub release evidence route",
      )
      return await json(path, missingOK)
    },

    async readStepLog(path, { maxBytes }) {
      requireThat(
        routeMatches(logRoute, path) && positiveId(maxBytes) && maxBytes <= stepLogLimit,
        "Unapproved GitHub step log route or limit",
      )
      return await get(path, maxBytes, "step")
    },

    async readPublishedManifestAsset({ assetId, maxBytes, digest }) {
      requireThat(
        positiveId(assetId) &&
          positiveId(maxBytes) &&
          maxBytes <= 64 * 1024 &&
          typeof digest === "string" &&
          digest.startsWith("sha256:") &&
          hash(digest.slice(7), 64),
        "Invalid published manifest asset pin",
      )
      const bytes = await get(`${releases}/assets/${assetId}`, maxBytes, "manifest")
      requireThat(
        bytes.byteLength === maxBytes &&
          createHash("sha256").update(bytes).digest("hex") === digest.slice(7),
        "Published manifest asset bytes do not match the original readback",
      )
      return bytes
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
      const archive = await get(`${path}/zip`, artifact.size, "archive")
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
