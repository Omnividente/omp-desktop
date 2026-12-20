import assert from "node:assert/strict"
import test from "node:test"
import { recheck } from "./recheck.mjs"

const pr = {
  number: 522, state: "open",
  head: { ref: "deps", sha: "0a656705", repo: { id: 2 } },
  base: { ref: "main", sha: "8688dcf7", repo: { id: 1 } },
}
const check = "Checks (windows-latest)"
const build = {
  id: 50605051870, run_number: 2000, run_attempt: 1,
  workflow_id: 3, path: ".github/workflows/pr.yml", event: "pull_request",
  head_sha: pr.head.sha, head_branch: "deps", repository: pr.base.repo, head_repository: pr.head.repo,
  display_title: "Test PR #522 into main@8688dcf7", pull_requests: [pr],
  status: "completed", conclusion: "success",
}
const edit = { ...build, id: 50605051543, run_number: 1999, display_title: "Recheck PR #522 into main@8688dcf7" }
const old = { ...build, id: 10, run_number: 1998 }
const job = { name: check, run_id: build.id, run_attempt: 1, head_sha: pr.head.sha, conclusion: "success",
  steps: [{ name: "Check updater E2E feature", conclusion: "success" }] }

function run(history, { live = pr, jobs = [job] } = {}) {
  let list = 0, pulls = 0
  return recheck(pr, check, async (path) => {
    if (path === "actions/workflows/pr.yml") return { id: 3, path: build.path }
    if (path === "pulls/522") return pulls++ ? live : pr
    if (path.startsWith("actions/workflows/3/runs?")) {
      const rows = history[Math.min(list++, history.length - 1)]
      return { workflow_runs: rows, total_count: rows.length }
    }
    if (path.includes("/jobs?")) return { jobs, total_count: jobs.length }
    throw Error("Unexpected request")
  }, async () => {})
}

test("#522: edit 1999 appears before build 2000, which finishes after discovery", async () => {
  const queued = { ...build, status: "queued", conclusion: null }
  assert.equal(await run([[edit], [edit, queued], [build, edit]]), "actions/runs/50605051870/attempts/1")
})
test("a later metadata edit can reuse an earlier complete build, even on a fork with no association", async () => {
  const fork = { ...build, pull_requests: [] }
  assert.equal(await run([[{ ...edit, run_number: 2001 }, fork]]), "actions/runs/50605051870/attempts/1")
})
for (const conclusion of ["failure", "cancelled", "skipped", "timed_out"]) {
  test(`never falls back from ${conclusion} to an older pass`, async () => {
    await assert.rejects(run([[old], [old, { ...build, conclusion }]]), /did not pass/)
  })
}
test("a new failed run or rerun during the jobs read invalidates success", async () => {
  for (const newer of [{ run_attempt: 2 }, { run_number: 2001, id: 50 }]) {
    await assert.rejects(run([[build], [build], [{ ...build, ...newer, conclusion: "failure" }]]), /did not pass/)
  }
})
test("only the selected attempt's full job counts", async () => {
  const rerun = { ...build, run_attempt: 2 }
  await assert.rejects(run([[rerun]]), /Missing completed/)
  assert.equal(await run([[rerun]], { jobs: [{ ...job, run_attempt: 2 }] }), "actions/runs/50605051870/attempts/2")
  for (const jobs of [[], [job, job], [{ ...job, steps: [] }], [{ ...job, conclusion: "skipped" }], [{ ...job, head_sha: "old" }]]) {
    await assert.rejects(run([[build]], { jobs }), /Missing completed/)
  }
})
test("wrong event, PR, workflow, original base or SHA cannot be used; waiting is bounded", async () => {
  const unrelated = [{ event: "push" }, { workflow_id: 9 }, { path: "other.yml" }, { head_sha: "other" },
    { display_title: "Test PR #523 into main@8688dcf7" }, { display_title: "Test PR #522 into main@old" }]
  await assert.rejects(run([unrelated.map((delta) => ({ ...build, ...delta }))]), /No matching/)
  await assert.rejects(run([[{ ...build, status: "queued" }]]), /timed out/)
  await assert.rejects(run([[build], [old]]), /Inconsistent/)
  await assert.rejects(run([[{ ...build, head_repository: { id: 9 } }]]), /identity/)
})
test("PR close, head update and retarget during verification invalidate the run", async () => {
  for (const change of [{ state: "closed" }, { head: { ...pr.head, sha: "new" } },
    { base: { ...pr.base, sha: "new" } }, { base: { ...pr.base, ref: "other" } }]) {
    await assert.rejects(run([[build]], { live: { ...pr, ...change } }), /changed/)
  }
})
