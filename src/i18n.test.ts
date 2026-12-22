import { describe, expect, it } from "vitest"
import { resolveLang, t, UI_TEXT, type Lang } from "./i18n"

const locales = ["ru", "en", "zh"] as const

type UiText = typeof UI_TEXT.ru
type UiKeyOf = keyof UiText

const keys = Object.keys(UI_TEXT.ru) as UiKeyOf[]

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
}

describe("UI translation catalogs", () => {
  it.each([
    ["ru", "Если модель и версия OMP поддерживают /effort"],
    ["en", "If the model and OMP version support /effort"],
    ["zh", "如果模型和 OMP 版本支持 /effort"],
  ] as const)("qualifies the unconfirmed effort hint for %s", (locale, condition) => {
    expect(t(locale, "startupThinkingUnconfirmedHint")).toContain(condition)
  })

  it("keeps every locale keyed identically", () => {
    const reference = Object.keys(UI_TEXT.ru).sort()
    for (const locale of locales) {
      expect(Object.keys(UI_TEXT[locale]).sort()).toEqual(reference)
    }
  })

  it("keeps placeholder tokens identical across locales", () => {
    for (const key of keys) {
      const expected = placeholders(UI_TEXT.ru[key])
      for (const locale of locales) {
        expect([key, locale, placeholders(UI_TEXT[locale][key])]).toEqual([key, locale, expected])
      }
    }
  })
})

describe("language resolution", () => {
  it.each(locales)("resolves the stored %s setting", (lang: Lang) => {
    expect(resolveLang(lang)).toBe(lang)
    expect(t(lang, "settingsTitle")).toBe(UI_TEXT[lang].settingsTitle)
  })

  it("falls back to Russian for unknown or missing values", () => {
    expect(resolveLang("de")).toBe("ru")
    expect(resolveLang(null)).toBe("ru")
    expect(t("de", "settingsTitle")).toBe(UI_TEXT.ru.settingsTitle)
  })
})
