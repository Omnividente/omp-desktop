import { expect, it } from "vitest"
import {
  filterSessionsByDate,
  sessionDateBounds,
  sessionDateCutoff,
  sessionDatePeriod,
} from "./sessionDateFilter"
import type { SessionSummary } from "./types"

it("uses local calendar midnights, including days around a daylight-saving transition", () => {
  const now = new Date(2026, 2, 9, 6).getTime()
  const midnight = (day: number) => new Date(2026, 2, day).getTime()
  expect(sessionDateBounds("today", now)).toEqual([midnight(9), midnight(10)])
  expect(sessionDateBounds("yesterday", now)).toEqual([midnight(8), midnight(9)])
  expect(sessionDateBounds("week", now)).toEqual([midnight(3), midnight(10)])
  expect(sessionDateBounds("month", now)).toEqual([midnight(-20), midnight(10)])
  expect(sessionDatePeriod("all")).toBeNull()
  expect(sessionDatePeriod("constructor")).toBeNull()
})

it("includes the first millisecond, excludes the next day's boundary, and leaves unknown dates in Any time", () => {
  const sessions = [0, NaN, 4999, 5000, 5999, 6000, Infinity].map(
    (updatedAt) => ({ updatedAt }) as SessionSummary,
  )
  expect(filterSessionsByDate(sessions, 5000, 6000)).toEqual([sessions[3], sessions[4]])
  expect(filterSessionsByDate(sessions, undefined, undefined)).toBe(sessions)
})

it("normalizes an inclusive local date to the following calendar midnight", () => {
  expect(sessionDateCutoff("2026-03-08")).toBe(new Date(2026, 2, 9).getTime())
  expect(sessionDateCutoff("2026-11-01")).toBe(new Date(2026, 10, 2).getTime())
  expect(sessionDateCutoff("2026-12-31")).toBe(new Date(2027, 0, 1).getTime())
  expect(sessionDateCutoff("2024-02-29")).toBe(new Date(2024, 2, 1).getTime())
})

it("distinguishes an empty cutoff from a malformed or rolled-over date", () => {
  expect(sessionDateCutoff("")).toBeUndefined()
  for (const invalid of [
    "2026-02-29",
    "2026-04-31",
    "2026-00-01",
    "2026-1-02",
    "0000-01-01",
    "null",
  ]) {
    expect(sessionDateCutoff(invalid)).toBeNull()
  }
})
