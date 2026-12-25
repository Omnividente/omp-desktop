import { describe, expect, it } from "vitest"
import { projectSearchMatcher } from "./projectSearch"

describe("projectSearchMatcher", () => {
  const drive = { name: "Twin", path: "D:/Work/Client A/App" }
  const neighbor = { name: "Twin", path: drive.path + " tools" }
  const child = { name: "Twin", path: drive.path + "/server" }
  const unc = { name: "Twin", path: String.raw`\\files\Team Folder\Release\App` }
  const projects = [drive, neighbor, child, unc]
  const found = (query: string) => projects.filter(projectSearchMatcher(query, "windows"))

  it("finds slash variants and case-insensitive fragments without narrowing ordinary searches", () => {
    expect(found(String.raw`client A\App`)).toEqual([drive, neighbor, child])
    expect(found("team folder/release")).toEqual([unc])
    expect(found("  TWIN  ")).toEqual(projects)
    expect(found("   ")).toEqual(projects)
  })

  it("matches the whole quoted absolute path, preserving the original row", () => {
    expect(found(String.raw`  "d:\Work\Client A\App"  `)).toEqual([drive])
    expect(found(String.raw`"D:\Work\Client A\app"`)).toEqual([])
    expect(found('"//files/Team Folder/Release/App"')).toEqual([unc])
    expect(found(String.raw`"d:\work\client A\App too"`)).toEqual([])
    expect(found(String.raw`"App"`)).toEqual([])
    expect(found(String.raw`"d:\work\Client A\App`)).toEqual([])
  })

  it.each(["D:/Work/App", "//files/Team Folder/App", "//files/Team Folder"])(
    "ignores trailing separators on either side of a whole-path search for %s",
    (path) => {
      const row = { name: "Twin", path }
      expect(projectSearchMatcher('"' + path + '/"', "windows")(row)).toBe(true)
      expect(projectSearchMatcher('"' + path + '"', "windows")({ ...row, path: path + "/" })).toBe(
        true,
      )
    },
  )

  it("does not confuse an absolute drive root with a drive-relative spelling", () => {
    const rows = ["D:", "D:/", "D:/work"].map((path) => ({ name: "Twin", path }))
    expect(rows.filter(projectSearchMatcher(String.raw`"d:\"`, "windows"))).toEqual([rows[1]])
    expect(rows.filter(projectSearchMatcher('"D:"', "windows"))).toEqual([])
  })

  it("keeps Unicode path spellings distinct in whole-path mode but searchable as text", () => {
    const rows = ["D:/Work/Café", "D:/Work/Cafe\u0301"].map((path) => ({ name: "Twin", path }))
    expect(rows.filter(projectSearchMatcher('"d:/Work/Café"', "windows"))).toEqual([rows[0]])
    expect(rows.filter(projectSearchMatcher('"d:/Work/Cafe\u0301"', "windows"))).toEqual([rows[1]])
    expect(rows.filter(projectSearchMatcher("Café", "windows"))).toEqual(rows)
  })

  it("does not rewrite separators in project names or strip quotes from name searches", () => {
    const row = { name: String.raw`Team\Build "nightly"`, path: "D:/bucket" }
    expect(projectSearchMatcher("team/build", "windows")(row)).toBe(false)
    expect(projectSearchMatcher(String.raw`TEAM\build`, "windows")(row)).toBe(true)
    expect(projectSearchMatcher('"nightly"', "windows")(row)).toBe(true)
  })

  it.each(["linux", "macos"])("retains literal backslashes and quotes on %s", (platform) => {
    const data = [
      { name: "App", path: String.raw`/work/literal\name/App` },
      { name: "App", path: "/work/literal/name/App" },
      { name: "App", path: String.raw`/work/"D:\Work\App"/App` },
    ]
    expect(data.filter(projectSearchMatcher(String.raw`literal\name`, platform))).toEqual([data[0]])
    expect(data.filter(projectSearchMatcher("literal/name", platform))).toEqual([data[1]])
    expect(data.filter(projectSearchMatcher(String.raw`"D:\Work\App"`, platform))).toEqual([
      data[2],
    ])
  })

  it("keeps Unicode name and path search independent of the UI language", () => {
    const row = { name: "Café 文件", path: "/Работа/Проект" }
    expect(projectSearchMatcher("CAFE\u0301 文", "linux")(row)).toBe(true)
    expect(projectSearchMatcher("рАБоТа/ПРо", "linux")(row)).toBe(true)
  })
})
