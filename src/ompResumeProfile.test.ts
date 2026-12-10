import { describe, expect, it } from "vitest"
import { differentResumeProfile } from "./ompResumeProfile"

describe("the resumed session's OMP profile", () => {
  const linux = { profilesRoot: "/home/user/.omp/profiles", catalogProfile: "beta" }

  it("only identifies a different named profile below the exact config root", () => {
    expect(
      differentResumeProfile(linux, "/home/user/.omp/profiles/alpha/sessions/a.jsonl", "linux"),
    ).toBe("alpha")
    expect(
      differentResumeProfile(linux, "/home/user/.omp/profiles/beta/sessions/a.jsonl", "linux"),
    ).toBeNull()
    expect(
      differentResumeProfile(linux, "/tmp/profiles/alpha/sessions/a.jsonl", "linux"),
    ).toBeNull()
    expect(
      differentResumeProfile(linux, "/home/user/.omp/profiles-copy/alpha/a.jsonl", "linux"),
    ).toBeNull()
    expect(
      differentResumeProfile(null, "/home/user/.omp/profiles/alpha/a.jsonl", "linux"),
    ).toBeNull()
  })

  it("accepts either Windows path separator, without silently changing the profile name", () => {
    const scope = { profilesRoot: "C:\\Users\\Sample\\.omp\\profiles", catalogProfile: null }
    expect(
      differentResumeProfile(scope, "c:/Users/SAMPLE/.omp/profiles/alpha/a.jsonl", "windows"),
    ).toBe("alpha")
    expect(
      differentResumeProfile(scope, "C:\\Users\\Sample\\.omp\\profiles\\alpha\\a.jsonl", "windows"),
    ).toBe("alpha")
    expect(
      differentResumeProfile(scope, "C:\\Users\\Sample\\.omp\\profiles\\Alpha\\a.jsonl", "windows"),
    ).toBeNull()
  })

  it("does not interpret defaults, unsupported names, or unresolved paths as a profile", () => {
    for (const suffix of [
      "default/a.jsonl",
      "nul/a.jsonl",
      "a./a.jsonl",
      "alpha/../a.jsonl",
      "alpha",
    ]) {
      expect(differentResumeProfile(linux, linux.profilesRoot + "/" + suffix, "linux")).toBeNull()
    }
  })
})
