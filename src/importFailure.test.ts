import { describe, expect, it } from "vitest"
import { importFailureMessage } from "./importFailure"
import type { ImportItemResult } from "./types"

const item = (message: string | null): ImportItemResult => ({
  sourcePath: "C:/source/исходник space.jsonl",
  destinationPath: null,
  status: "failed",
  message,
})

describe("import failure presentation", () => {
  it.each(["en", "ru"] as const)(
    "adds a neutral %s summary without losing raw detail",
    (language) => {
      const raw =
        "[session_lease_active] Сессия используется активным терминалом: C:/target/другая папка.jsonl\n  "
      const result = importFailureMessage(item(raw), language)
      expect(result).toBe(
        `${language === "en" ? "Cannot import: the session is in use" : "Невозможно импортировать: сессия используется"}\n${raw}`,
      )
      expect(result).not.toContain("another")
      expect(result).not.toContain(item(raw).sourcePath)
    },
  )

  it.each([
    "[unknown_code] untranslated detail",
    "ordinary detail",
    "",
    "prefix [session_lease_active] not a code",
    "[session_lease_stale] not active",
  ])("preserves an unrecognized diagnostic: %s", (raw) => {
    expect(importFailureMessage(item(raw), "en")).toBe(raw)
  })

  it.each(["en", "ru"] as const)("localizes invalid UTF-8 in %s", (language) => {
    const raw = "[session_import_invalid_encoding] Файл сессии содержит некорректный UTF-8"
    expect(importFailureMessage(item(raw), language)).toBe(
      language === "en"
        ? "Cannot import: the file contains invalid UTF-8 text. The source file was not changed."
        : "Невозможно импортировать: файл содержит повреждённый текст UTF-8. Исходный файл не изменён.",
    )
  })

  it.each([
    ["en", "Wait for the source session to finish writing, then retry."],
    ["ru", "дождитесь"],
    ["zh", "重试"],
  ] as const)("gives localized retry guidance for invalid Codex JSONL in %s", (language, retry) => {
    const raw =
      "[session_import_invalid_codex_json] Некорректная или незавершённая запись Codex JSONL в строке 4"
    const result = importFailureMessage(item(raw), language)
    expect(result.toLowerCase()).toContain(retry.toLowerCase())
    expect(result).toContain("JSONL")
    expect(result).not.toContain("[session_import_invalid_codex_json]")
    expect(result).not.toContain("в строке 4")
  })

  it.each([
    ["en", "Create a new copy instead."],
    ["ru", "Создайте новую копию."],
    ["zh", "请改为创建新副本。"],
  ] as const)("localizes the ACP import identity boundary in %s", (language, guidance) => {
    const raw = "[session_import_thread_identity] Существующая сессия не изменена."
    const result = importFailureMessage(item(raw), language)
    expect(result).toContain(guidance)
    expect(result).toContain("ACP")
    expect(result.endsWith(`\n${raw}`)).toBe(true)
  })

  it("retains the source fallback for an absent diagnostic", () => {
    expect(importFailureMessage(item(null), "en")).toBe(item(null).sourcePath)
  })

  it("does not truncate or reinterpret a long HTML-looking raw diagnostic", () => {
    const raw =
      "[session_lease_active] <img src=x onerror=alert(1)>" +
      "x".repeat(10000) +
      " C:/target/end.jsonl"
    expect(importFailureMessage(item(raw), "en")).toBe(
      `Cannot import: the session is in use\n${raw}`,
    )
  })
})
