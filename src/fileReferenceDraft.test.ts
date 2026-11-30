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
