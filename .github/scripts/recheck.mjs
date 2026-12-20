import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"

const workflow = ".github/workflows/pr.yml"

function sameRevision(row, pr) {
  return row.number === pr.number && ["head", "base"].every((side) =>
    row[side]?.sha === pr[side].sha && row[side].ref === pr[side].ref &&
    row[side].repo?.id === pr[side].repo.id)
}

// A reopen or a forced return to the same SHA needs a new build, even if the
// previous build is still the only one visible in the Actions index.
async function lifecycle(pr, get) {
  let since = Date.parse(pr.created_at)
  const ids = []
  for (let page = 1; page <= 10; page++) {
    const events = await get(`issues/${pr.number}/timeline?per_page=100&page=${page}`)
    for (const row of events) {
      if (["reopened", "base_ref_changed", "head_ref_force_pushed"].includes(row.event)) {
        if (!Number.isSafeInteger(row.id)) throw Error("Missing PR event identity")
        ids.push(row.id)
        // Timestamps have second precision. A run in the same second cannot
        // be ordered relative to a reset; never reuse an ambiguous pass.
        since = Math.max(since, Date.parse(row.created_at) + 1000)
      }
    }
    if (events.length < 100 && Number.isFinite(since)) return { since, events: ids.join(",") }
  }
  throw Error("Incomplete pull request history")
}

// Runs created by simultaneous edited/synchronize events can arrive in either order.
// The generated title pins the original base (the live PR association can change).
export async function recheck(pr, check, get, pause = sleep) {
  const title = `Test PR #${pr.number} into ${pr.base.ref}@${pr.base.sha}`
  const { id, path } = await get("actions/workflows/pr.yml")
  if (!Number.isSafeInteger(id) || path !== workflow) throw Error("Unknown quality workflow")
  const blob = async ref => (await get(`contents/${workflow}?ref=${ref}`)).sha
  const trusted = await blob(pr.base.sha)
  if (!trusted || trusted !== await blob(pr.head.sha)) {
    throw Error("Workflow changed. Reopen this PR for a full build instead of reusing checks.")
  }
  const { since, events } = await lifecycle(pr, get)
  async function newest() {
    let candidate
    for (let page = 1; page <= 10; page++) {
      const { workflow_runs: rows, total_count: total } = await get(
        `actions/workflows/${id}/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=100&page=${page}`,
      )
      for (const run of rows) {
        if (!(Date.parse(run.created_at) >= since) || run.display_title !== title || run.head_sha !== pr.head.sha ||
            run.workflow_id !== id || run.path !== workflow || run.event !== "pull_request") continue
        if (!candidate || run.run_number > candidate.run_number) candidate = run
      }
      if (page * 100 >= total) return candidate
    }
    throw Error("Incomplete workflow history")
  }
  async function current() {
    const live = await get(`pulls/${pr.number}`)
    if (live.state !== "open" || !sameRevision(live, pr)) throw Error("PR, head or base changed")
  }
  await current()
  let previous
  // Bound discovery separately from the 45-minute build. Require a second observation
  // even when an older successful build for this exact revision is already visible.
  for (let poll = 0; poll < 150; poll++) {
    const run = await newest()
    if (!run) {
      if (previous || poll >= 6) throw Error("No matching full check. Update the branch or reopen this PR.")
      await pause(5000)
      continue
    }
    if (run.repository?.id !== pr.base.repo.id || run.head_repository?.id !== pr.head.repo.id ||
        run.head_branch !== pr.head.ref || !Number.isSafeInteger(run.id) ||
        !Number.isSafeInteger(run.run_number) || !(run.run_attempt > 0) ||
        (run.pull_requests.length && !run.pull_requests.some((row) => sameRevision(row, pr)))) {
      throw Error("Full check identity mismatch")
    }
    if (previous && (run.run_number < previous.run_number ||
        (run.run_number === previous.run_number && (run.id !== previous.id || run.run_attempt < previous.run_attempt)))) {
      throw Error("Inconsistent full check history")
    }
    if (!previous || run.id !== previous.id || run.run_attempt !== previous.run_attempt || run.status !== "completed") {
      previous = run
      await pause(run.status === "completed" ? 5000 : 20000)
      continue
    }
    if (run.conclusion !== "success") throw Error(`Full check ${run.id} did not pass`)
    const attempt = `actions/runs/${run.id}/attempts/${run.run_attempt}`
    const { jobs, total_count: total } = await get(`${attempt}/jobs?per_page=100`)
    const matches = jobs.filter((job) => job.name === check)
    const [job] = matches
    if (jobs.length !== total || matches.length !== 1 || job.run_id !== run.id ||
        job.run_attempt !== run.run_attempt || job.head_sha !== pr.head.sha || job.conclusion !== "success" ||
        !job.steps.some((step) => step.name === "Check updater E2E feature" && step.conclusion === "success")) {
      throw Error(`Missing completed ${check} for ${attempt}`)
    }
    await current()
    const final = await newest()
    const latest = await lifecycle(pr, get)
    if (latest.since !== since || latest.events !== events) throw Error("PR lifecycle changed")
    if (final?.id !== run.id || final.run_number !== run.run_number || final.run_attempt !== run.run_attempt ||
        final.status !== "completed" || final.conclusion !== "success") throw Error("Full check changed during verification")
    return attempt
  }
  throw Error("Full check timed out")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GH_TOKEN, CHECK, PR_NUMBER, PR_CREATED, HEAD_SHA, BASE_SHA,
    HEAD_REPO_ID, BASE_REPO_ID, GITHUB_HEAD_REF, GITHUB_BASE_REF } = process.env
  if (![HEAD_SHA, BASE_SHA].every(sha => /^[a-f0-9]{40}$/.test(sha)) ||
      ![PR_NUMBER, HEAD_REPO_ID, BASE_REPO_ID].every(id => Number.isSafeInteger(Number(id)) && Number(id) > 0) ||
      !GITHUB_HEAD_REF || !GITHUB_BASE_REF || !Number.isFinite(Date.parse(PR_CREATED))) throw Error("Invalid PR identity")
  const pr = {
    number: Number(PR_NUMBER), created_at: PR_CREATED,
    head: { ref: GITHUB_HEAD_REF, sha: HEAD_SHA, repo: { id: Number(HEAD_REPO_ID) } },
    base: { ref: GITHUB_BASE_REF, sha: BASE_SHA, repo: { id: Number(BASE_REPO_ID) } },
  }
  const attempt = await recheck(pr, CHECK, async (path) => {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(15000), redirect: "error",
    })
    if (!response.ok) throw Error(`GitHub returned HTTP ${response.status} for ${path}`)
    return response.json()
  })
  console.log(`Verified https://github.com/${GITHUB_REPOSITORY}/${attempt}`)
}
