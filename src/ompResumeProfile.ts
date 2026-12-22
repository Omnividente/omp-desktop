import type { OmpResumeProfileScope } from "./types"

const PROFILE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const RESERVED_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/

// A null differentResumeProfile also means unrecognized/custom paths. Require positive
// evidence of the catalog's own standard profile for the terminal effort affordance.
export function hasKnownResumeCatalogProfile(
  scope: OmpResumeProfileScope | null | undefined,
  filePath: string | null,
  platform: string,
): boolean {
  if (!scope || !filePath) return false
  const normalize = (path: string) =>
    platform === "windows" ? path.replaceAll("\\", "/").toLowerCase() : path
  const root = normalize(scope.profilesRoot).replace(/\/+$/, "")
  if (!root.endsWith("/profiles")) return false
  const name = scope.catalogProfile
  if (
    name !== null &&
    (!PROFILE_NAME.test(name) || name.endsWith(".") || RESERVED_DEVICE.test(name))
  )
    return false
  const prefix = `${name === null ? root.slice(0, -"/profiles".length) : `${root}/${name}`}/agent/sessions/`
  const path = normalize(filePath)
  return (
    path.startsWith(prefix) &&
    path.endsWith(".jsonl") &&
    path
      .slice(prefix.length)
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  )
}

export function differentResumeProfile(
  scope: OmpResumeProfileScope | null | undefined,
  filePath: string | null,
  platform: string,
): string | null {
  if (!scope || !filePath) return null
  const windows = platform === "windows"
  const slashes = (path: string) => (windows ? path.replaceAll("\\", "/") : path)
  const root = slashes(scope.profilesRoot).replace(/\/+$/, "")
  const path = slashes(filePath)
  const prefix = root + "/"
  const underRoot = windows
    ? path.toLowerCase().startsWith(prefix.toLowerCase())
    : path.startsWith(prefix)
  if (!root || !underRoot) return null
  const [owner, ...tail] = path.slice(prefix.length).split("/")
  if (
    !owner ||
    !tail.length ||
    tail.some((part) => !part || part === "." || part === "..") ||
    owner === "default" ||
    owner.endsWith(".") ||
    !PROFILE_NAME.test(owner) ||
    RESERVED_DEVICE.test(owner) ||
    owner === scope.catalogProfile
  )
    return null
  return owner
}
