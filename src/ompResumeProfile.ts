import type { OmpResumeProfileScope } from "./types"

const PROFILE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const RESERVED_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/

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
