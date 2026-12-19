import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync as exec } from "node:child_process"
import {
  checkFutureSourceInventories as check,
  requireFutureSourceBinding as inspect,
} from "./future-production-source.mjs"

const id = (v) => v.repeat(40)
const B = { tag: "v901.0.1", sourceSha: id("b"), tagObjectSha: id("d"), releaseId: 321 }
const pins = {
  baseline: B,
  candidate: { tag: "v901.0.2", sourceSha: id("c") },
  harnessSha: id("a"),
}
const pin = ".github/production-acceptance/v901.0.2.json"
const data = Buffer.from(
  '{"base":{"releaseId":321,"sourceSha":"' +
    id("b") +
    '","tag":"v901.0.1","tagObjectSha":"' +
    id("d") +
    '"},"harnessSha":"' +
    id("a") +
    '","schema":1,"tag":"v901.0.2"}\n',
)
const hash = (b) => exec("git", ["hash-object", "--stdin"], { input: b }).toString().trim()
const row = (meta, name) => meta + "\t" + name + "\0"
const tree = (name, oid = id("1")) => row("040000 tree " + oid, name)
const file = (name, oid = id("2")) => row("100644 blob " + oid, name)
const a =
  tree(".github") +
  tree(".github/workflows") +
  file(".github/workflows/a") +
  tree("scripts") +
  file("scripts/xtermUtf8.mjs") +
  file("odd\t\n" + String.fromCharCode(255))
const plus = (body = data) => tree(".github/production-acceptance") + file(pin, hash(body))
const c = a.replace(tree(".github"), tree(".github", id("3"))) + plus()
const b = (s) => Buffer.from(s, "latin1")
const verify = (p = pins, h = a, cand = c, body = data) => check(p, b(h), b(cand), body)
test("canonical pin alone; previous version's pin can remain unchanged", () => {
  verify()
  const prev = file(".github/production-acceptance/v900.9.9.json")
  verify(pins, a + tree(".github/production-acceptance", id("4")) + prev, c + prev)
})
test("reject independent identity substitutions", () => {
  for (const p of [
    { ...pins, harnessSha: id("f") },
    { ...pins, harnessSha: pins.candidate.sourceSha },
    { ...pins, candidate: { ...pins.candidate, tag: "v901.0.1" } },
    { ...pins, candidate: { ...pins.candidate, tag: "v901.0.02" } },
    { ...pins, candidate: { ...pins.candidate, tag: "v901.0.2\n" } },
    { ...pins, candidate: { ...pins.candidate, sourceSha: "a".repeat(39) + "\n" } },
    ...Object.entries({
      tag: "v901.0.0",
      releaseId: 322,
      sourceSha: id("e"),
      tagObjectSha: id("f"),
    }).map(([k, v]) => ({ ...pins, baseline: { ...B, [k]: v } })),
    { ...pins, baseline: { ...B, releaseId: Number.MAX_SAFE_INTEGER + 1 } },
  ])
    assert.throws(() => verify(p), /Future source binding/)
})
test("reject hidden extra/missing paths, modes, object IDs, unsupported/empty trees and pin substitution", () => {
  const cases = [
    a,
    c + file("another"),
    c.replace(file("scripts/xtermUtf8.mjs"), ""),
    c.replace(file("scripts/xtermUtf8.mjs"), file("scripts/xtermUtf8.mjs", id("3"))),
    c.replace(file(".github/workflows/a"), row("100755 blob " + id("2"), ".github/workflows/a")),
    c.replace(file(pin, hash(data)), row("100755 blob " + hash(data), pin)),
    c.replace(file(pin, hash(data)), file(pin, id("f"))),
    c + tree("extra"),
    c + tree(".github/production-acceptance/empty"),
    c.replace(file(".github/workflows/a"), row("120000 blob " + id("2"), ".github/workflows/a")),
    c + row("160000 commit " + id("2"), "module"),
    c + file("odd\t\n" + String.fromCharCode(254)),
    c.replace(file(".github/workflows/a"), file(".github/workflows/b")),
    c + file("other/path"),
    c + file(".github/../path"),
    c + file(".github/workflows/a"),
    c.slice(0, -1),
  ]
  for (const candidate of cases)
    assert.throws(() => verify(pins, a, candidate), /Future source binding/)
  assert.throws(() => verify(pins, c, c), /Future source binding/)
})
test("reject noncanonical, duplicate, malformed, oversized and future-ID content with matching blob", () => {
  const text = data.toString()
  for (const v of [
    text.trim(),
    text.replace('"schema":1', '"schema":1,"schema":1'),
    text.replace('"schema":1', '"schema":1,"runId":34'),
    text.replace('"releaseId":321', '"releaseId":"321"'),
    text.replace('"schema":1', '"schema":2'),
    text + " ".repeat(4096),
    "{}",
  ]) {
    const wrong = Buffer.from(v)
    assert.throws(() => verify(pins, a, a + plus(wrong), wrong), /Future source binding/)
  }
})

test("real disposable Git object DB: only the canonical pin may change", () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-future-binding-"))
  try {
    const env = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(dir, "no-user-config"),
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    }
    const git = (args, input = "") =>
      exec("git", ["-C", dir, ...args], { env, input })
        .toString()
        .trim()
    git(["init", "--bare", "--quiet", "--object-format=sha1"])
    const blob = (bytes) => git(["hash-object", "-w", "--stdin"], bytes)
    const tree = (entries) =>
      git(
        ["mktree", "-z"],
        entries.map(([type, name, oid]) => type + " " + oid + "\t" + name + "\0").join(""),
      )
    const commit = (gitTree, msg) => git(["commit-tree", gitTree, "-m", msg])
    const oldFile = blob("note\n")
    const regular = "100644 blob",
      directory = "040000 tree"
    const gh = tree([[regular, "README", oldFile]])
    const h = commit(
      tree([
        [directory, ".github", gh],
        [regular, "tracked", oldFile],
      ]),
      "H",
    )
    const wanted = Buffer.from(
      data.toString().replace('"harnessSha":"' + id("a") + '"', '"harnessSha":"' + h + '"'),
    )
    const make = (body = wanted, mode = regular, extra = [], tracked = oldFile) => {
      const record = tree([[mode, "v901.0.2.json", blob(body)]])
      const config = tree([
        [regular, "README", oldFile],
        [directory, "production-acceptance", record],
      ])
      return commit(
        tree([[directory, ".github", config], [regular, "tracked", tracked], ...extra]),
        "C",
      )
    }
    const run = (c) =>
      inspect(dir, { ...pins, harnessSha: h, candidate: { ...pins.candidate, sourceSha: c } })
    run(make())
    assert.throws(
      () => run(make(wanted, regular, [], blob("changed tracked bytes\n"))),
      /another Git entry changed/,
    )
    assert.throws(
      () => run(make(Buffer.from(wanted.toString().replace('"schema":1', '"schema":2')))),
      /pin bytes differ/,
    )
    assert.throws(() => run(make(Buffer.alloc(5000, 32))), /pin size/)
    assert.throws(() => run(make(wanted, "100755 blob")), /wrong mode/)
    assert.throws(
      () => run(make(wanted, regular, [[directory, "extra", tree([])]])),
      /empty directory/,
    )
    assert.throws(
      () =>
        run(
          commit(
            tree([
              [directory, ".github", gh],
              [regular, "tracked", oldFile],
            ]),
            "no pin",
          ),
        ),
      /pin missing/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
