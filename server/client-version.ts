// Only stable, numeric SemVer releases are supported by the cloud policy.
function parseVersion(value: string): string[] | null {
  if (value.length > 128 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return null;
  return value.split(".");
}

export function checkClientVersion(minimum: string | undefined, supplied: string | string[] | undefined): "allowed" | "update" | "unavailable" {
  if (minimum === undefined) return "allowed";
  const required = parseVersion(minimum);
  if (!required) return "unavailable";
  const actual = typeof supplied === "string" ? parseVersion(supplied) : null;
  if (!actual) return "update";
  for (let index = 0; index < 3; index++) {
    if (actual[index].length !== required[index].length) {
      return actual[index].length > required[index].length ? "allowed" : "update";
    }
    if (actual[index] !== required[index]) return actual[index] > required[index] ? "allowed" : "update";
  }
  return "allowed";
}
