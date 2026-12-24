import type { OmpModelInfo } from "./types"

export type ModelPricingStatus = "fixed" | "free" | "included" | "variable" | "unknown"

// This identifies a catalog entry for display, not the runtime's effective model.
// Bare aliases may depend on runtime usage/provider preferences absent from the DTO.
type CatalogMatch =
  { kind: "found"; model: OmpModelInfo } | { kind: "ambiguous" | "missing" | "runtime" }

// Exact-case preference is a Settings catalog diagnostic only. Keep the more
// conservative live-control lookup unchanged: it is not runtime confirmation.
function matchCatalog(
  models: OmpModelInfo[],
  selector: string,
  selectorWithoutThinking: string,
  preferExactQualified: boolean,
): CatalogMatch {
  for (const candidate of new Set([selector, selectorWithoutThinking])) {
    const normalized = candidate.toLowerCase()
    const qualified = models.filter(
      (model) =>
        model.selector.toLowerCase() === normalized ||
        `${model.provider}/${model.id}`.toLowerCase() === normalized,
    )
    if (preferExactQualified && qualified.length > 0) {
      const slash = candidate.indexOf("/")
      const exact = qualified.filter(
        (model) =>
          model.selector === candidate ||
          (slash >= 0 &&
            model.provider.toLowerCase() === candidate.slice(0, slash).toLowerCase() &&
            model.id === candidate.slice(slash + 1)),
      )
      if (exact.length > 0)
        return exact.length === 1 ? { kind: "found", model: exact[0] } : { kind: "ambiguous" }
    }
    if (qualified.length > 0)
      return qualified.length === 1 ? { kind: "found", model: qualified[0] } : { kind: "ambiguous" }
    const bare = models.filter((model) => model.id.toLowerCase() === normalized)
    // A slash may name a known provider unavailable in this catalog. Do not
    // reinterpret it as another provider's raw ID without runtime evidence,
    // or fall through a literal raw ID to a different thinking-suffix match.
    if (normalized.includes("/") && bare.length > 0) return { kind: "runtime" }
    if (bare.length > 0)
      return bare.length === 1 ? { kind: "found", model: bare[0] } : { kind: "ambiguous" }
  }
  return { kind: "missing" }
}

export function catalogMatchForSelector(
  models: OmpModelInfo[],
  selector: string,
  selectorWithoutThinking: string,
): CatalogMatch {
  return matchCatalog(models, selector, selectorWithoutThinking, true)
}

export function catalogModelForSelector(
  models: OmpModelInfo[],
  selector: string,
  selectorWithoutThinking: string,
): OmpModelInfo | undefined {
  const match = matchCatalog(models, selector, selectorWithoutThinking, false)
  return match.kind === "found" ? match.model : undefined
}

// The runtime supplies pricing status. In particular, zero rates do not mean free.
export function modelPricingStatus(model: OmpModelInfo): ModelPricingStatus {
  switch (model.pricingStatus) {
    case "fixed":
    case "free":
    case "included":
    case "variable":
      return model.pricingStatus
    default:
      return "unknown"
  }
}

export function modelMetadataNumber(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? String(value) : null
}
