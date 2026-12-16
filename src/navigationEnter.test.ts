import { expect, it } from "vitest"
import { navigationEnterCode, type NavigationEnterCode } from "./navigationEnter"

it.each<[string, string, number, number, number, NavigationEnterCode | null]>([
  ["Enter", "Unidentified", 3, 13, 0, "Enter"],
  ["NumpadEnter", "Unidentified", 0, 0, 0, "NumpadEnter"],
  ["", "Enter", 0, 13, 0, "Enter"],
  ["Unidentified", "Unidentified", 3, 13, 0, "NumpadEnter"],
  ["", "Unidentified", 3, 0, 13, "NumpadEnter"],
  ["KeyX", "Enter", 3, 13, 13, null],
  ["Tab", "Unidentified", 0, 13, 13, null],
  ["", "Process", 0, 229, 0, null],
])(
  "classifies code %s, key %s, location %s, keyCode %s, which %s",
  (code, key, location, keyCode, which, expected) => {
    expect(navigationEnterCode({ code, key, location, keyCode, which })).toBe(expected)
  },
)
