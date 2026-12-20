// Run from the reviewed harness checkout. No tag creation, commits or GitHub writes.
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { productionPin } from "./future-production-source.mjs"
import { assertVerifiedPublicationTag } from "./release-publication-provenance.mjs"

const repository = "Omnividente/omp-desktop"
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
const get = (path) => JSON.parse(execFileSync("gh", ["api", `repos/${repository}/${path}`], {
  timeout: 30000,
  maxBuffer: 1024 * 1024,
}))
const write = process.argv[2] === "--write"
if (process.argv.length !== (write ? 3 : 2)) throw new Error("Expected no arguments or --write")
const harnessSha = git("rev-parse", "HEAD")
const tag = `v${JSON.parse(git("show", "HEAD:package.json")).version}`
if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Expected an exact release version")
const branch = `release/${tag}-harness`
const ref = get(`git/ref/heads/${branch}`)
const harness = get(`commits/${harnessSha}`)
if (ref.ref !== `refs/heads/${branch}` || ref.object.type !== "commit" || ref.object.sha !== harnessSha ||
    harness.sha !== harnessSha || harness.commit.verification.verified !== true ||
    harness.commit.verification.reason !== "valid") throw new Error("Expected the signed remote harness tip")
const latest = get("releases/latest")
if (latest.draft !== false || latest.prerelease !== false || latest.immutable !== true ||
    !/^v\d+\.\d+\.\d+$/.test(latest.tag_name)) throw new Error("Latest is not an immutable stable release")
const baseRef = get(`git/ref/tags/${latest.tag_name}`)
if (baseRef.object.type !== "tag" || !/^[0-9a-f]{40}$/.test(baseRef.object.sha))
  throw new Error("Expected an annotated baseline tag")
const object = get(`git/tags/${baseRef.object.sha}`)
const base = { tag: latest.tag_name, releaseId: latest.id, sourceSha: object.object.sha, tagObjectSha: object.sha }
assertVerifiedPublicationTag({ ref: baseRef, object }, { repository, tag: base.tag, sourceSha: base.sourceSha })
const { path, bytes } = productionPin(base, tag, harnessSha)
if (write) {
  if (git("status", "--porcelain")) throw new Error("Create the pin only in a clean harness checkout")
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes, { flag: "wx" })
  console.error(`Created ${path}. Only this file may differ between the harness and release trees.`)
} else process.stdout.write(bytes)
