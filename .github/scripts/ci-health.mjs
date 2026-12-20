import { appendFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const repo = "Omnividente/omp-desktop"
const day = 86_400_000
const maxRequests = 160
const checks = {
  pr: ["push"],
  codeql: ["push"],
  "release-health": ["schedule", "workflow_run"],
  "native-smoke": ["schedule"],
}
const workflows = [...Object.keys(checks), "updater-e2e", "release-artifacts", "promote-release",
  "production-install-smoke", "production-updater-smoke", "ci-health"]
function matchesWorkflow(run, name, mainOnly = false) {
  const path = `.github/workflows/${name}.yml`
  const ref = mainOnly ? "main" : run.head_branch
  return run.path === path || Boolean(ref && (run.path === `${path}@${ref}` ||
    run.path === `${path}@refs/heads/${ref}` || (!mainOnly && run.path === `${path}@refs/tags/${ref}`)))
}
const positive = (n) => Number.isSafeInteger(n) && n > 0
const failed = (result) => result === "failure" || result === "timed_out"
const mib = (bytes) => `${(bytes / 1048576).toFixed(2)} MiB`
const link = (id) => `[${id}](https://github.com/${repo}/actions/runs/${id})`
const iso = (time) => new Date(time).toISOString().slice(0, 19) + "Z"

class RequestError extends Error {}

async function readResponse(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) throw new RequestError("Response exceeds 8 MiB")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

function transportFailure(error) {
  if (error instanceof TypeError || error instanceof SyntaxError ||
      error.name === "TimeoutError" || error.name === "AbortError") {
    throw new RequestError("GitHub response unavailable")
  }
  throw error
}

export function github(token, request = fetch, count = 0) {
  let remaining = Infinity
  return {
    get count() { return count },
    async call(path, issue) {
      if (count >= maxRequests || remaining <= 5) throw new RequestError("API budget exhausted")
      count++
      const response = await request(`https://api.github.com/repos/${repo}/${path}`, {
        method: issue ? "POST" : "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2026-03-10",
          ...(issue && { "Content-Type": "application/json" }),
        },
        body: JSON.stringify(issue),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      }).catch(transportFailure)
      remaining = Number(response.headers.get("x-ratelimit-remaining") ?? Infinity)
      if (!response.ok) {
        await response.body?.cancel()
        if ([403, 429].includes(response.status) && response.headers.has("retry-after")) remaining = 0
        throw new RequestError(`GitHub HTTP ${response.status}`)
      }
      if (issue) {
        await response.body?.cancel()
        return
      }
      const data = await readResponse(response).catch(transportFailure)
      return { data, more: /rel="next"/.test(response.headers.get("link")) }
    },
  }
}

// Construct each page locally. Never follow Link URLs or redirects with the token.
async function pages(api, path, key, limit) {
  const rows = []
  for (let page = 1; page <= limit; page++) {
    const { data, more } = await api.call(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`)
    const items = key ? data[key] : data
    if (!Array.isArray(items)) throw new Error("Invalid GitHub collection")
    rows.push(...items)
    if (!more) return { rows, partial: data.total_count > rows.length }
  }
  return { rows, partial: true }
}

// The native witness can target dot branches even though it runs from main.
// Only automatic main checks are eligible. Query separately from the capped PR feed.
export async function incidents(api, now) {
  const result = []
  const since = now - 28 * day
  for (const [name, events] of Object.entries(checks)) {
    // Merge the two newest runs of each eligible event. Manual dispatches cannot
    // displace automatic failures or hide a later publication-triggered recovery.
    const recent = []
    for (const event of events) {
      const { data } = await api.call(`actions/workflows/${name}.yml/runs?branch=main&event=${event}&created=%3E%3D${iso(since)}&per_page=2`)
      recent.push(...data.workflow_runs)
    }
    const [a, b] = recent.sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at) || y.id - x.id)
    if (a && b && a.id !== b.id && a.workflow_id === b.workflow_id && [a, b].every((r) =>
      positive(r.id) && positive(r.workflow_id) && matchesWorkflow(r, name, true) && events.includes(r.event) &&
      r.head_repository?.full_name === repo && r.head_branch === "main" && Date.parse(r.created_at) >= since &&
      r.status === "completed" && failed(r.conclusion))) {
      result.push({ name, ids: [a.id, b.id] })
    }
  }
  return result
}

function evidence({ name, ids }) {
  return `${name} on main: ${ids.map(link).join(", ")}`
}

export async function notify(api, now) {
  const alerts = await incidents(api, now)
  if (!alerts.length) return
  const { rows, partial } = await pages(api, "issues?state=all&creator=github-actions%5Bbot%5D", null, 5)
  if (partial) throw new Error("Cannot establish issue uniqueness")
  for (const alert of alerts) {
    const marker = `<!-- ci-health:${alert.name}:main -->`
    const duplicate = rows.some((item) => !item.pull_request && item.user?.login === "github-actions[bot]" &&
      item.body?.startsWith(marker) && (item.state === "open" || item.body.includes(link(alert.ids[0]))))
    if (!duplicate) {
      await api.call("issues", {
        title: `CI: repeated ${alert.name} failures on main`,
        body: `${marker}\nThe two latest automatic runs failed within 28 days.\n\n${evidence(alert)}\n\nCheck the failing jobs and close this issue after recovery.`,
      })
    }
  }
}

function outcomes(items) {
  let ok = 0, failures = 0, cancelled = 0
  for (const item of items) {
    if (item.conclusion === "success") ok++
    else if (failed(item.conclusion)) failures++
    else if (item.conclusion === "cancelled") cancelled++
  }
  const rate = ok + failures ? `${(100 * ok / (ok + failures)).toFixed(1)}%` : "n/a"
  return `${ok} | ${failures} | ${cancelled} | ${items.length - ok - failures - cancelled} | ${rate}`
}

const header = "OK | Failed | Cancelled | Other | Pass rate"
function timing(runs) {
  const seconds = runs.filter((r) => r.run_attempt === 1 && (failed(r.conclusion) || r.conclusion === "success"))
    .map((r) => (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 1000)
    .filter((s) => s >= 0).sort((a, b) => a - b)
  const percentile = (p) => seconds[Math.ceil(seconds.length * p) - 1] ?? "–"
  return `${percentile(0.5)} | ${percentile(0.95)} | ${seconds.length}`
}

// A dispatch title describes requested scope, not the result of each scenario.
// Do not fetch logs or artifacts, or print arbitrary titles, branch names or SHAs.
function nativeScope(run) {
  const match = /^Native (all|Terminal|Sessions|Markdown|Settings|Navigation|Interface) · (?:main|dot\/[A-Za-z0-9._/-]+) @ [a-f0-9]{40}(?: \((?:both|Windows|Linux)\))?$/.exec(run.display_title)
  return match?.[1] ?? "unknown"
}

async function jobMetrics(api, runs, lines) {
  const steps = new Map([["Exercise actual Desktop", []], ["Compare native screenshots", []]])
  const finished = runs.filter((r) => r.status === "completed")
  const native = (r) => matchesWorkflow(r, "native-smoke")
  const nativeRuns = finished.filter(native)
  const selected = nativeRuns.slice(0, 40)
  const priority = new Set(selected)
  let inspected = 0, nativeCount = 0, jobs = 0, seconds = 0, unavailable = 0
  for (const run of [...selected, ...finished.filter((r) => !priority.has(r))]) {
    if (api.count >= maxRequests - 2) break
    let page
    try {
      page = await pages(api, `actions/runs/${run.id}/jobs?filter=all`, "jobs", 3)
    } catch (error) {
      if (!(error instanceof RequestError)) throw error
      unavailable++
      break
    }
    if (page.partial) { unavailable++; continue }
    inspected++
    const isNative = native(run)
    if (isNative) nativeCount++
    for (const job of page.rows) {
      const duration = Date.parse(job.completed_at) - Date.parse(job.started_at)
      if (job.conclusion !== "skipped" && duration >= 0) {
        jobs++
        seconds += duration / 1000
      }
      if (isNative) {
        for (const step of job.steps ?? []) steps.get(step.name)?.push(step)
      }
    }
  }
  lines.push("## Native and visual steps", "", `Step | ${header}`, "---|---:|---:|---:|---:|---:")
  for (const [name, items] of steps) lines.push(`${name} | ${items.length ? outcomes(items) : "n/a | n/a | n/a | n/a | n/a"}`)
  lines.push("", `All attempts in ${inspected}/${finished.length} completed runs, including ${nativeCount}/${nativeRuns.length} native runs. Newest 40 native first, then newest remaining runs. Incomplete job lists: ${unavailable}.`,
    "", "Step outcomes only. Requested scenarios come from run titles, not individual scenario results. Open a run for its job summary.",
    ...nativeRuns.slice(0, 5).map((run) => `- ${link(run.id)}: ${nativeScope(run)}`),
    "", "## Runner usage", "", `Observed runner minutes: ${jobs ? (seconds / 60).toFixed(1) : "n/a"} (${jobs} timed jobs, summed across parallel jobs and attempts, no extrapolation).`,
    "Actual billed minutes and charges: unavailable with repository read permissions. No billing multipliers or rounding applied.", "")
}

function releases(lines, page, latest, now) {
  const published = page.rows.filter((r) => !r.draft && r.published_at)
  const candidates = published.filter((r) => r.prerelease)
  const stable = published.filter((r) => !r.prerelease).sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
  const tag = (r) => /^v\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(r?.tag_name) ? r.tag_name : "n/a"
  lines.push("## Releases", "", `Visible releases${page.partial ? " (partial)" : ""}: ${stable.length} Stable, ${candidates.length} prereleases (${candidates.filter((r) => now - Date.parse(r.published_at) > day).length} older than 24h), ${page.rows.filter((r) => r.draft).length} drafts.`,
    `GitHub Latest: ${tag(latest)}. Newest published Stable: ${tag(stable[0])}.`, "")
  if (!stable.length) return
  const versions = stable.slice(0, 3)
  lines.push(`Installer | ${versions.map(tag).join(" | ")} | Change vs previous`, `---|${"---:|".repeat(versions.length)}---:`)
  for (const ext of ["-setup.exe", ".msi", ".AppImage", ".deb", ".rpm"]) {
    const sizes = versions.map((r) => {
      const assets = r.assets.filter((a) => a.state === "uploaded" && a.name.endsWith(ext))
      return assets.length === 1 && positive(assets[0].size) ? assets[0].size : null
    })
    const [current, previous] = sizes
    const change = current && previous ? `${(100 * (current / previous - 1)).toFixed(2)}%` : "n/a"
    lines.push(`${ext} | ${sizes.map((size) => size ? mib(size) : "missing or ambiguous").join(" | ")} | ${change}`)
  }
  lines.push("")
}

export async function report(api, now, alerts) {
  const since = iso(now - 7 * day)
  const history = await pages(api, `actions/runs?created=${since}..${iso(now)}&exclude_pull_requests=true`, "workflow_runs", 10)
  const runs = [...new Map(history.rows.map((r) => [r.id, r])).values()]
  if (!runs.every((r) => positive(r.id) && positive(r.run_attempt))) throw new Error("Invalid run metadata")
  const partial = history.partial || history.rows.length >= 1000 || history.rows.length !== runs.length
  const lines = ["# Weekly CI health", "", `${since} to ${iso(now)} by creation time, all branches and events. ${runs.length} runs${partial ? " (partial history)" : ""}.`, "",
    "## Repeated automatic main failures (28 days)", "", ...alerts.map(evidence),
    ...(alerts.length ? [] : ["None confirmed."]), "", "Checks: Quality Gate and CodeQL pushes, automatic Release Tag Health, scheduled Native Desktop smoke. Both latest runs must have failed.", "",
    `Workflow | ${header} | Reruns | p50 s | p95 s | Timed`, "---|---:|---:|---:|---:|---:|---:|---:|---:|---:"]
  const groups = new Map([["All", runs]])
  for (const run of runs) {
    const name = workflows.find((w) => matchesWorkflow(run, w)) ?? "Other"
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(run)
  }
  for (const [name, items] of groups) {
    lines.push(`${name} | ${outcomes(items)} | ${items.reduce((sum, r) => sum + r.run_attempt - 1, 0)} | ${timing(items)}`)
  }
  lines.push("", "Pass rate = success / (success + failure + timeout), latest conclusions. Other includes skipped and pending. Approximate elapsed time from run start to last update, single-attempt passes and failures only.", "")
  const reruns = runs.filter((r) => r.run_attempt > 1 && r.conclusion === "success")
  const flaky = []
  let checked = 0
  for (const run of reruns.slice(0, 20)) {
    try {
      const { data } = await api.call(`actions/runs/${run.id}/attempts/${run.run_attempt - 1}`)
      if (failed(data.conclusion)) flaky.push(link(run.id))
      checked++
    } catch (error) {
      if (!(error instanceof RequestError)) throw error
      break
    }
  }
  lines.push(`Possible flaky runs (failure immediately before success, not proof of a flaky test): ${flaky.length}. Checked ${checked}/${reruns.length} successful rerun histories, newest first. ${flaky.join(", ")}`, "")
  let releasePage
  try {
    releasePage = await pages(api, "releases", null, 3)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
  }
  let latest
  try {
    latest = (await api.call("releases/latest")).data
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
  }
  if (releasePage) releases(lines, releasePage, latest, now)
  else lines.push("## Releases", "", "Release history unavailable.", "")
  lines.push("## Current Actions storage", "")
  try {
    const { rows, partial } = await pages(api, "actions/artifacts", "artifacts", 10)
    const unique = new Map()
    for (const artifact of rows) {
      if (positive(artifact.id)) unique.set(artifact.id, artifact)
    }
    const artifacts = [...unique.values()].filter((a) => !a.expired)
    lines.push(`Unexpired artifacts: ${artifacts.length}, ${mib(artifacts.reduce((sum, a) => sum + a.size_in_bytes, 0))}${partial || unique.size !== rows.length ? " (partial)" : ""}.`)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    lines.push("Artifacts unavailable.")
  }
  try {
    const { data } = await api.call("actions/cache/usage")
    lines.push(`Active caches: ${Number(data.active_caches_count)}, ${mib(data.active_caches_size_in_bytes)}.`)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    lines.push("Caches unavailable.")
  }
  lines.push("")
  await jobMetrics(api, runs, lines)
  lines.push(`Repository API requests for this report: ${api.count}/${maxRequests}.`, "")
  return lines.join("\n")
}

function readSnapshot(value) {
  const { alerts, now, count } = JSON.parse(value)
  if (!positive(now) || !positive(count) || count > maxRequests || !Array.isArray(alerts) ||
      alerts.length > Object.keys(checks).length || !alerts.every(({ name, ids }) =>
        typeof name === "string" && Object.hasOwn(checks, name) && Array.isArray(ids) &&
        ids.length === 2 && ids.every(positive) && ids[0] !== ids[1])) throw new Error("Invalid incident snapshot")
  return { alerts, now, count }
}

export async function main(mode, env, request = fetch, now = Date.now()) {
  if (!env.GH_TOKEN) throw new Error("Set GH_TOKEN")
  if (!mode) {
    const api = github(env.GH_TOKEN, request)
    process.stdout.write(await report(api, now, await incidents(api, now)))
    return
  }
  if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_WORKFLOW_REF !== `${repo}/.github/workflows/ci-health.yml@refs/heads/main` ||
      !["workflow_dispatch", "schedule"].includes(env.GITHUB_EVENT_NAME)) throw new Error("Untrusted workflow context")
  if (mode === "--notify") return notify(github(env.GH_TOKEN, request), now)
  if (mode === "--detect") {
    const api = github(env.GH_TOKEN, request)
    const alerts = await incidents(api, now)
    const snapshot = JSON.stringify({ alerts, now, count: api.count })
    await appendFile(env.GITHUB_OUTPUT, `incidents=${alerts.length > 0}\nsnapshot=${snapshot}\n`)
    return
  }
  if (mode !== "--report") throw new Error("Unexpected argument")
  // Keep the original API budget and time window across both read-only jobs.
  const snapshot = readSnapshot(env.CI_HEALTH_SNAPSHOT)
  const markdown = await report(github(env.GH_TOKEN, request, snapshot.count), snapshot.now, snapshot.alerts)
  await writeFile(join(env.RUNNER_TEMP, "ci-health.md"), markdown)
  await appendFile(env.GITHUB_STEP_SUMMARY, markdown)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2], process.env).catch((error) => {
    console.error(error instanceof RequestError ? error.message : "CI health failed. Check GitHub access and workflow context.")
    process.exitCode = 1
  })
}
