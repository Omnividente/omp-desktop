import { describe, expect, it, vi } from "vitest"
import {
  MAX_PROJECT_PROMPT_DRAFT_CHARS,
  readProjectPromptDraft,
  saveProjectPromptDraft,
} from "./projectPromptDraft"

function storageFixture() {
  const values = new Map<string, string>()
  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, raw: string) => values.set(key, raw)),
    removeItem: vi.fn((key: string) => values.delete(key)),
  }
}

describe("project prompt drafts", () => {
  it("only touches the exact project, preserves text and removes only an explicitly cleared draft", () => {
    const storage = storageFixture()
    const first = "/synthetic/a"
    const other = "/synthetic/a "
    const text = "  <unsafe> \\ template\nПроверить синтетический сценарий.\n "
    expect(readProjectPromptDraft(first, storage)).toEqual({ status: "ready", text: "" })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(saveProjectPromptDraft(first, "", text, storage)).toBe("saved")
    expect(readProjectPromptDraft(first, storage)).toEqual({ status: "ready", text })
    expect(readProjectPromptDraft(other, storage)).toEqual({ status: "ready", text: "" })
    expect(saveProjectPromptDraft(other, "", "other", storage)).toBe("saved")
    expect(saveProjectPromptDraft(first, text, "", storage)).toBe("saved")
    expect(storage.values.size).toBe(1)
    expect(readProjectPromptDraft(other, storage)).toEqual({ status: "ready", text: "other" })
  })

  it("does not clobber changed or malformed stored text", () => {
    const storage = storageFixture()
    const first = "/synthetic/a"
    expect(saveProjectPromptDraft(first, "", "first", storage)).toBe("saved")
    expect(saveProjectPromptDraft(first, "", "outdated", storage)).toBe("changed")
    const key = [...storage.values.keys()][0]
    storage.values.set(key, '{"unsafe":true}')
    expect(readProjectPromptDraft(first, storage)).toEqual({ status: "unavailable" })
    expect(saveProjectPromptDraft(first, "first", "replacement", storage)).toBe("unavailable")
    expect(storage.setItem).toHaveBeenCalledTimes(1)
  })

  it("rejects oversize input, keeps the prior draft when persistence fails", () => {
    const storage = storageFixture()
    const first = "/synthetic/a"
    expect(saveProjectPromptDraft(first, "", "first", storage)).toBe("saved")
    expect(
      saveProjectPromptDraft(
        first,
        "first",
        "x".repeat(MAX_PROJECT_PROMPT_DRAFT_CHARS + 1),
        storage,
      ),
    ).toBe("too-long")
    storage.setItem.mockImplementationOnce(() => {
      throw new Error("storage unavailable")
    })
    expect(saveProjectPromptDraft(first, "first", "replacement", storage)).toBe("unavailable")
    expect(readProjectPromptDraft(first, storage)).toEqual({ status: "ready", text: "first" })
  })
})
