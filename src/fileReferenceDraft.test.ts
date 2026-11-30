import { describe, expect, it } from "vitest"
import { makeFileReferenceDraft, MAX_REFERENCE_FILES } from "./fileReferenceDraft"

describe("file reference draft", () => {
  it("keeps selection order and exact spelling, rather than guessing by basename", () => {
    expect(
      makeFileReferenceDraft(
        ["/tmp/проект/данные @2.txt", "/tmp/другой/данные @2.txt", "/tmp/проект/данные @2.txt"],
        "linux",
      ),
    ).toEqual({ text: '@"/tmp/проект/данные @2.txt" @"/tmp/другой/данные @2.txt"' })
  })

  it("spells drive paths literally and chooses a delimiter Linux names can use", () => {
    const path = String.raw`D:\Test folder\report.txt`
    expect(makeFileReferenceDraft([path], "windows")).toEqual({ text: `@"${path}"` })
    expect(makeFileReferenceDraft(['/tmp/"note".txt'], "linux")).toEqual({
      text: `@'/tmp/"note".txt'`,
    })
  })

  it.each([
    ["linux", "/tmp/file.txt\nsecond.txt"],
    ["linux", "/tmp/\u001b.txt"],
    ["linux", "/tmp/a\u202fb.txt"],
    ["linux", "/tmp/non-UTF-8-\ufffd.txt"],
    ["linux", "/tmp/report.txt "],
    ["linux", '/tmp/"quote\'s".txt'],
    ["linux", "/tmp/folder/"],
    ["linux", "relative.txt"],
    ["windows", String.raw`\\server\data\report.txt`],
    ["windows", String.raw`D:\Test\report.txt:other`],
    ["windows", "D:drive-relative.txt"],
  ])("refuses the entire %s selection if a path is ambiguous (%s)", (platform, path) => {
    const good = platform === "windows" ? "D:/safe.txt" : "/tmp/safe.txt"
    expect(makeFileReferenceDraft([good, path], platform)).toEqual({ error: "unsupportedPath" })
  })

  it("makes exact quoted references for the same relative layout in another checkout", () => {
    for (const root of ["/tmp/проект A", "/work/second checkout/"]) {
      const base = root.replace(/\/$/, "")
      expect(
        makeFileReferenceDraft(
          [base + "/docs/данные @2.txt", base + '/src/"spec".txt', base + "/@root.txt"],
          "linux",
          root,
        ),
      ).toEqual({ text: `@"./docs/данные @2.txt" @'./src/"spec".txt' @"./@root.txt"` })
    }
  })

  it("uses portable separators only in relative mode on Windows", () => {
    expect(
      makeFileReferenceDraft(
        [String.raw`D:\Work folder\docs\file @2.txt`],
        "windows",
        "D:/Work folder/",
      ),
    ).toEqual({ text: '@"./docs/file @2.txt"' })
  })

  it.each([
    ["/p/other/file", "/p/repo", "linux"],
    ["/p/repo-copy/file", "/p/repo", "linux"],
    ["/p/repo", "/p/repo", "linux"],
    ["/p/repo//file", "/p/repo", "linux"],
    ["/p/repo/./file", "/p/repo", "linux"],
    ["/p/repo/link/../file", "/p/repo", "linux"],
    ["/p/../repo/file", "/p/../repo", "linux"],
    ["D:/Work/dir./file", "D:/Work", "windows"],
    ["D:/Work/dir /file", "D:/Work", "windows"],
    ["D:/work/file", "D:/Work", "windows"],
    ["E:/Work/file", "D:/Work", "windows"],
  ])("does not convert %s from %s (%s)", (outside, root, platform) => {
    const inside = root + "/file"
    expect(makeFileReferenceDraft([inside, outside], platform, root)).toEqual({
      error: "notProjectRelative",
    })
  })

  it("does not silently truncate many paths or large text", () => {
    expect(
      makeFileReferenceDraft(
        Array.from({ length: MAX_REFERENCE_FILES + 1 }, (_, index) => `/tmp/${index}.txt`),
        "linux",
      ),
    ).toEqual({ error: "tooMany" })
    expect(makeFileReferenceDraft([`/tmp/${"x".repeat(8192)}`], "linux")).toEqual({
      error: "tooMany",
    })
  })
})
