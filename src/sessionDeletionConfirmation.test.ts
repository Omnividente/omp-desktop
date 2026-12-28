import { describe, expect, it } from "vitest"
import { t } from "./i18n"
import {
  DELETION_PATH_DISPLAY_LIMIT,
  prepareSessionDeletionConfirmation,
} from "./sessionDeletionConfirmation"

const base = {
  title: "Same title",
  cwd: "/fixture/project",
  createdAt: "2026-12-27T00:00:00Z",
  filePath: "/fixture/copy.jsonl",
}

describe("local deletion prompt representation", () => {
  it.each(["en", "ru", "zh"] as const)(
    "makes the path the first line in both prompts (%s)",
    (language) => {
      const make = (filePath: string) =>
        prepareSessionDeletionConfirmation({ ...base, filePath }, language)!
      const label = t(language, "sessionDetailsFile")
      const escapedLabel = label + " (" + t(language, "deleteSessionEscaped") + ")"
      const ordinary = make("/fixture/copy.jsonl")
      expect(ordinary.message.split("\n")[0]).toBe(label + ": /fixture/copy.jsonl")
      const invisible = [
        ["\u200b", "200b"],
        ["\ufeff", "feff"],
        ["\u00ad", "00ad"],
        ["\u034f", "034f"],
        ["\ufe0f", "fe0f"],
        ["\u{e0100}", "e0100"],
        ["\u001b", "001b"],
        ["\u202e", "202e"],
        ["\u2028", "2028"],
        ["\u2067", "2067"],
        ["\ud800", "d800"],
      ]
      for (const [character, hex] of invisible) {
        const display = make("/fixture/copy" + character + ".jsonl")
        const expected = escapedLabel + ': "/fixture/copy\\u{' + hex + '}.jsonl"'
        expect(display.message.split("\n")[0]).toBe(expected)
        expect(display.withWarning("Lease warning").split("\n")[0]).toBe(expected)
        expect(display.message).not.toContain(character)
      }
      const literal = make("/fixture/copy\\u{200b}.jsonl")
      expect(literal.message.split("\n")[0]).toBe(label + ": /fixture/copy\\u{200b}.jsonl")
      const ambiguous = make('/fixture/copy\\u{200b}\u200b".jsonl')
      expect(ambiguous.message.split("\n")[0]).toBe(
        escapedLabel + ': "/fixture/copy\\\\u{200b}\\u{200b}\\".jsonl"',
      )
      expect(ambiguous.message.split("\n")[0]).not.toBe(literal.message.split("\n")[0])
    },
  )

  it("uses the full ordinary Windows request and counts the exact representation against the path cap", () => {
    const make = (filePath: string) =>
      prepareSessionDeletionConfirmation({ ...base, filePath }, "en")
    const fixed = "C:\\fixture\\" + ".jsonl"
    const full = "C:\\fixture\\" + "x".repeat(DELETION_PATH_DISPLAY_LIMIT - fixed.length) + ".jsonl"
    expect(full.length).toBe(DELETION_PATH_DISPLAY_LIMIT)
    expect(make(full)!.message.split("\n")[0]).toBe("History file: " + full)
    expect(make(full + "x")).toBeNull()
    expect(make("")).toBeNull()

    // Quotes, backslash escapes and U+200B expand the representation.
    const build = (count: number) => "/fixture/" + "x".repeat(count) + "\u200b.jsonl"
    const escapeBase = '"/fixture/\\u{200b}.jsonl"'.length
    const accepted = build(DELETION_PATH_DISPLAY_LIMIT - escapeBase)
    expect(make(accepted)!.message.split("\n")[0].split(": ")[1]).toHaveLength(
      DELETION_PATH_DISPLAY_LIMIT,
    )
    expect(make(build(DELETION_PATH_DISPLAY_LIMIT - escapeBase + 1))).toBeNull()
  })

  it.each(["en", "ru", "zh"] as const)(
    "caps metadata without splitting clusters or encoded escapes (%s)",
    (language) => {
      const value = {
        title: "a".repeat(94) + "e\u0301" + "\u{1f600}".repeat(5000),
        cwd: "b".repeat(158) + "👩‍💻".repeat(5000),
        createdAt: "c".repeat(5000),
        filePath: "/" + "p".repeat(DELETION_PATH_DISPLAY_LIMIT - 7) + ".jsonl",
      }
      const prompt = prepareSessionDeletionConfirmation(value, language)!
      expect(prompt.message.split("\n")[0]).toBe(
        t(language, "sessionDetailsFile") + ": " + value.filePath,
      )
      expect(prompt.message).toContain("a".repeat(94) + "…")
      expect(prompt.message).not.toContain("a".repeat(94) + "e…")
      // Folder prefix includes a ZWJ; the escaped body is still shortened only
      // between whole clusters and cannot end in half of a generated escape.
      const folder = prompt.message.split("\n").at(-2)!
      expect(folder).toContain("…")
      expect(folder).not.toMatch(/\\u\{[^}]*…/)
      expect(prompt.message).toContain("c".repeat(47) + "…")
      expect(prompt.message.length).toBeLessThan(1700)
      expect(
        prompt.withWarning(
          t(language, "reclaimSessionLeaseDeleteConfirm").replace("{owner}", " (PID 2147483647)"),
        ).length,
      ).toBeLessThan(1700)
    },
  )

  it.each(["en", "ru", "zh"] as const)(
    "bounds worst escaped fields and repeated PID warning (%s)",
    (language) => {
      const escapeBase = '"/fixture/\\u{200b}.jsonl"'.length
      const path =
        "/fixture/" + "p".repeat(DELETION_PATH_DISPLAY_LIMIT - escapeBase) + "\u200b.jsonl"
      const huge = '\u200b\\"\u{e0100}'.repeat(30_000)
      const prompt = prepareSessionDeletionConfirmation(
        { ...base, title: huge, cwd: huge, createdAt: huge, filePath: path },
        language,
      )!
      const escapedLabel =
        t(language, "sessionDetailsFile") + " (" + t(language, "deleteSessionEscaped") + ")"
      expect(prompt.message.split("\n")[0]).toBe(
        escapedLabel + ': "' + path.replace("\u200b", "\\u{200b}") + '"',
      )
      expect(prompt.message.match(/…/g)).toHaveLength(3)
      expect(prompt.message).not.toContain("\u200b")
      expect(prompt.message).not.toContain("\u{e0100}")
      expect(prompt.message.length).toBeLessThan(1700)
      expect(
        prompt.withWarning(
          t(language, "reclaimSessionLeaseDeleteConfirm").replace(
            "{owner}",
            " (PID 9007199254740991)",
          ),
        ).length,
      ).toBeLessThan(1700)
    },
  )

  it("does not split an unbounded leading grapheme, even when the prefix ends mid-cluster", () => {
    const prompt = prepareSessionDeletionConfirmation(
      { ...base, title: "e" + "\u0301".repeat(10000) },
      "en",
    )!
    expect(prompt.message).toContain("“…”")
    expect(prompt.message).not.toContain("e\u0301")
  })
})
