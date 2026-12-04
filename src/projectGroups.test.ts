import { expect, it } from "vitest"
import { visibleProjectGroups, workspaceGroupFor, workspaceMatchesGroup } from "./projectGroups"

it("only offers groups from projects present in the rail, once per label", () => {
  const projects = [
    { path: "/p/alpha", pinned: true },
    { path: "/q/alpha", pinned: true },
    { path: "/p/beta", pinned: true },
    { path: "/p/not-added", pinned: false },
  ]
  const groups = {
    "/p/alpha": "Work 10",
    "/q/alpha": "Work 2",
    "/p/beta": "Work 2",
    "/p/hidden": "Hidden group",
    "/p/not-added": "Not added",
  }
  expect(visibleProjectGroups(projects, groups, "en")).toEqual(["Work 2", "Work 10"])
  expect(workspaceGroupFor(groups, "/q/alpha")).toBe("Work 2")
  expect(workspaceGroupFor(groups, "/p/alpha")).toBe("Work 10")
})

it("distinguishes all projects, ungrouped projects and real group labels", () => {
  expect(workspaceMatchesGroup("", "Work")).toBe(true)
  expect(workspaceMatchesGroup("ungrouped", "ungrouped")).toBe(false)
  expect(workspaceMatchesGroup("ungrouped", "")).toBe(true)
  expect(workspaceMatchesGroup("group:ungrouped", "ungrouped")).toBe(true)
  expect(workspaceMatchesGroup("group:Рабочие", "Рабочие")).toBe(true)
  expect(workspaceMatchesGroup("group:Рабочие", "рабочие")).toBe(false)
  expect(workspaceGroupFor({}, "constructor")).toBe("")
})
