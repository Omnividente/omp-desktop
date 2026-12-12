import { expect, it } from "vitest"
import { summarizeSessionStorage } from "./sessionStorage"

it("counts known journal lengths without double-counting rows or revealing hidden projects", () => {
  const workspaces = [
    { key: "a", name: "Alpha", path: "/alpha" },
    { key: "b", name: "Beta", path: "/beta" },
  ]
  const sessions = [
    { projectKey: "a", title: "Short Alpha", filePath: "/sessions/a.jsonl", fileSizeBytes: 120 },
    { projectKey: "a", title: "Large Alpha", filePath: "/sessions/a2.jsonl", fileSizeBytes: 500 },
    { projectKey: "b", title: "Beta", filePath: "/sessions/b.jsonl", fileSizeBytes: 900 },
    { projectKey: "b", title: "Missing size", filePath: "/sessions/missing.jsonl" },
    {
      projectKey: "b",
      title: "Invalid size",
      filePath: "/sessions/invalid.jsonl",
      fileSizeBytes: -3,
    },
    {
      projectKey: "hidden",
      title: "Hidden",
      filePath: "/sessions/hidden.jsonl",
      fileSizeBytes: 10000,
    },
  ]
  const result = summarizeSessionStorage(workspaces, [...sessions, sessions[0]])
  expect(result?.known).toBe(3)
  expect(result?.unknown).toBe(2)
  expect(result?.totalBytes).toBe(1520)
  expect(result?.projects.map((item) => [item.name, item.bytes])).toEqual([
    ["Beta", 900],
    ["Alpha", 620],
  ])
  expect(result?.files.map((item) => [item.title, item.projectName])).toEqual([
    ["Beta", "Beta"],
    ["Large Alpha", "Alpha"],
    ["Short Alpha", "Alpha"],
  ])
})

it("limits both rankings while retaining the complete known total", () => {
  const workspaces = Array.from({ length: 10 }, (_, index) => ({
    key: String(index),
    name: "Project " + index,
    path: "/project/" + index,
  }))
  const sessions = workspaces.map((project, index) => ({
    projectKey: project.key,
    filePath: "/sessions/" + index + ".jsonl",
    title: "Session " + index,
    fileSizeBytes: index + 1,
  }))
  const result = summarizeSessionStorage(workspaces, sessions)
  expect(result?.totalBytes).toBe(55)
  expect(result?.projects).toHaveLength(6)
  expect(result?.files).toHaveLength(6)
  expect(result?.files[0]?.bytes).toBe(10)
  expect(result?.files.at(-1)?.bytes).toBe(5)
  expect(summarizeSessionStorage([], sessions)).toBeNull()
})
