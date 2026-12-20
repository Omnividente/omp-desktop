// Read-only source binding only. Caller authenticates the fixed repository, current
// stable, reviewed H and its frozen target/base, and exact candidate commit separately.
// Never treat success as publication provenance, native evidence or Stable approval.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"

const oid = (s) => typeof s === "string" && s.length === 40 && !/[^a-f0-9]/.test(s)
const tagRx = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/
const maxTree = 8 * 1024 * 1024
function need(ok, what) {
  if (!ok) throw new Error("Future source binding: " + what)
}
function version(tag) {
  const match = typeof tag === "string" && tag.length <= 64 && tagRx.exec(tag)
  need(match && match[0] === tag, "invalid version tag")
  return match.slice(1).map(BigInt)
}
function expected({ baseline: b, candidate: c, harnessSha }) {
  need(oid(c.sourceSha) && ![b.sourceSha, b.tagObjectSha, harnessSha].includes(c.sourceSha),
    "invalid or overlapping git objects")
  return productionPin(b, c.tag, harnessSha)
}

export function productionPin(b, tag, harnessSha) {
  const from = version(b.tag)
  const to = version(tag)
  const first = to.findIndex((v, i) => v !== from[i])
  need(first >= 0 && to[first] > from[first], "non-advancing target")
  const ids = [b.sourceSha, b.tagObjectSha, harnessSha]
  need(ids.every(oid) && new Set(ids).size === 3, "invalid or overlapping git objects")
  need(Number.isSafeInteger(b.releaseId) && b.releaseId > 0, "invalid stable release ID")
  // Generate canonical bytes from trusted pins rather than accepting JSON supplied by C.
  const base = {
    releaseId: b.releaseId,
    sourceSha: b.sourceSha,
    tag: b.tag,
    tagObjectSha: b.tagObjectSha,
  }
  const bytes = Buffer.from(JSON.stringify({ base, harnessSha, schema: 1, tag }) + "\n")
  return { path: ".github/production-acceptance/" + tag + ".json", bytes }
}
function entries(raw) {
  need(
    Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= maxTree && raw.at(-1) === 0,
    "invalid inventory",
  )
  // latin1 is a byte-for-byte representation, not a possibly lossy UTF-8 path decode.
  const map = new Map(),
    parents = new Set()
  for (const row of raw.toString("latin1").slice(0, -1).split("\0")) {
    const sep = row.indexOf("\t"),
      meta = row.slice(0, sep),
      name = row.slice(sep + 1)
    need(
      sep > 0 &&
        !map.has(name) &&
        /^(?:040000 tree|100(?:644|755) blob) [0-9a-f]{40}$/.test(meta) &&
        meta.length === 52,
      "invalid Git entry",
    )
    const parts = name.split("/")
    need(
      parts.every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git"),
      "invalid raw Git path",
    )
    map.set(name, meta)
    parents.add(name.slice(0, Math.max(0, name.lastIndexOf("/"))))
  }
  for (const [name, meta] of map) {
    const i = name.lastIndexOf("/")
    need(i < 0 || map.get(name.slice(0, i))?.startsWith("040000 tree "), "missing directory")
    need(!meta.startsWith("040000 tree ") || parents.has(name), "empty directory")
  }
  return map
}
function matchTrees(pins, h, c, body) {
  const { path, bytes } = expected(pins)
  need(Buffer.isBuffer(body) && bytes.equals(body), "pin bytes differ from independent B/C/H")
  const id = createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex")
  need(
    !h.has(path) && c.get(path) === "100644 blob " + id,
    "pin is not one newly added regular blob",
  )
  const dirs = new Set([".github", ".github/production-acceptance"])
  need(h.get(".github")?.startsWith("040000 tree "), "missing original .github")
  for (const [name, meta] of h) {
    if (dirs.has(name))
      need(
        meta.startsWith("040000 tree ") && c.get(name)?.startsWith("040000 tree "),
        "pin parent type",
      )
    else need(c.get(name) === meta, "another Git entry changed")
  }
  for (const [name, meta] of c)
    need(
      h.has(name) || name === path || (dirs.has(name) && meta.startsWith("040000 tree ")),
      "another Git entry added",
    )
}
// Testable without release metadata, tokens, checkouts, downloads or GitHub.
export function checkFutureSourceInventories(pins, harnessListing, candidateListing, pinBytes) {
  matchTrees(pins, entries(harnessListing), entries(candidateListing), pinBytes)
}
function boundedGit(repositoryDirectory) {
  const env = {}
  for (const [k, v] of Object.entries(process.env))
    if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP)$/i.test(k)) env[k] = v
  return (limit, ...args) =>
    execFileSync(
      "git",
      [
        "--no-replace-objects",
        "--no-optional-locks",
        "--no-lazy-fetch",
        "-C",
        repositoryDirectory,
        ...args,
      ],
      { env, maxBuffer: limit, timeout: 30000, stdio: ["ignore", "pipe", "ignore"] },
    )
}

// Select only the record that is actually in the exact tagged checkout's Git
// tree. Caller authenticates the signed tag through the existing release gate.
export function readPublicationOptIn(repositoryDirectory, tag, sourceSha) {
  need(
    oid(sourceSha) &&
      typeof tag === "string" &&
      tag.length <= 256 &&
      !/[^0-9A-Za-z.+-]/.test(tag) &&
      tag.startsWith("v"),
    "invalid tagged publication source",
  )
  const git = boundedGit(repositoryDirectory)
  need(
    git(256, "rev-parse", "HEAD").toString() === sourceSha + "\n",
    "publication checkout differs",
  )
  need(git(256, "cat-file", "-t", sourceSha).toString() === "commit\n", "expected exact commit")
  const dir = ".github/production-acceptance"
  const parent = git(1024, "ls-tree", "-z", "--full-tree", sourceSha, "--", dir).toString()
  if (parent) need(/^040000 tree [a-f0-9]{40}\t/.test(parent), "opt-in parent is not a tree")
  const path = dir + "/" + tag + ".json"
  const row = git(1024, "ls-tree", "-z", "--full-tree", sourceSha, "--", path).toString()
  if (!row) return null
  const blob = /^100644 blob ([a-f0-9]{40})\t/.exec(row)?.[1]
  need(row === "100644 blob " + blob + "\t" + path + "\0", "opt-in is not a regular Git blob")
  const size = Number(git(32, "cat-file", "-s", blob).toString())
  need(Number.isSafeInteger(size) && size > 0 && size <= 4096, "invalid opt-in byte length")
  const bytes = git(4096, "cat-file", "blob", blob)
  const record = JSON.parse(bytes.toString("utf8"))
  const pins = {
    baseline: record?.base,
    candidate: { tag, sourceSha },
    harnessSha: record?.harnessSha,
  }
  need(bytes.equals(expected(pins).bytes), "invalid or noncanonical committed publication opt-in")
  return record
}

export function requireFutureSourceBinding(repositoryDirectory, pins) {
  const { path, bytes } = expected(pins)
  const git = boundedGit(repositoryDirectory)
  for (const sha of [pins.harnessSha, pins.candidate.sourceSha])
    need(git(256, "cat-file", "-t", sha).toString() === "commit\n", "expected exact commit")
  const trees = [pins.harnessSha, pins.candidate.sourceSha].map((sha) =>
    entries(git(maxTree, "ls-tree", "-r", "-t", "-z", "--full-tree", sha)),
  )
  const meta = trees[1].get(path)
  need(meta?.startsWith("100644 blob "), "pin missing or wrong mode")
  const blob = meta.slice(-40)
  need(git(256, "cat-file", "-s", blob).toString() === String(bytes.length) + "\n", "pin size")
  matchTrees(pins, trees[0], trees[1], git(4096, "cat-file", "blob", blob))
}
