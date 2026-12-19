// Only the explicitly selected future entry points can accept a full ref pin.
export function requireLegacyProductionReceiptPins(expected) {
  if (Object.hasOwn(expected, "harnessRef"))
    throw new Error("Legacy production diagnostics cannot accept a harnessRef pin")
}

// Admit a conservative subset of Git branch/tag names for future evidence. No
// trim, short-name lookup, Git invocation or network request. This validates
// spelling only; it does not establish that the ref exists or is immutable.
export function harnessRefName(ref) {
  const match =
    typeof ref === "string" && ref.length <= 255 && /^refs\/(?:heads|tags)\/(.+)$/.exec(ref)
  const name = match && match[0] === ref && match[1]
  if (
    !name ||
    name.startsWith("refs/") ||
    name
      .split("/")
      .some(
        (part) =>
          !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) ||
          part.includes("..") ||
          part.endsWith(".") ||
          part.endsWith(".lock"),
      )
  ) {
    throw new Error("Missing or unsupported fully qualified production harness ref")
  }
  return name
}
