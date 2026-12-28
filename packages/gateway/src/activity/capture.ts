import type { JsonObject, JsonValue } from "@device-mcp/core";

const maxCaptureBytes = 8_192;
const credentialKey =
  /authorization|cookie|password|passwd|credential|secret|token|api.?key|private.?key|client.?assertion|code.?verifier|device.?code|user.?code|auth.?code|session.?id/i;
const credentialText =
  /\b(?:bearer|basic)\s+[a-z0-9+/_=-]{8,}|\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b|-----BEGIN [\w ]*PRIVATE KEY-----|(?<![a-z0-9_-])[a-z0-9_-]{32,43}(?![a-z0-9_-])|\b(?:authorization|cookie|password|passwd|credential|secret|token|api.?key|private.?key|client.?assertion|code.?verifier|device.?code|user.?code|auth.?code|session.?id)["']?\s*[:=]|:\/\/[^/\s]+:[^/\s]+@/i;

export function protectText(value: string, secret: string): string {
  return credentialText.test(value) || (secret.length > 0 && value.includes(secret))
    ? "[redacted]"
    : value;
}

export function captureValue(
  value: unknown,
  secret: string,
): JsonValue | undefined {
  if (value === undefined) return undefined;
  let remaining = 1_024;
  function clean(item: unknown, depth: number): JsonValue {
    if (--remaining < 0 || depth > 16) throw new RangeError();
    if (item === null || typeof item === "boolean") return item;
    if (typeof item === "number") return Number.isFinite(item) ? item : null;
    if (typeof item === "string") {
      if (item.length > maxCaptureBytes) throw new RangeError();
      return protectText(item, secret);
    }
    if (Array.isArray(item)) return item.map((entry) => clean(entry, depth + 1));
    if (typeof item !== "object") return null;
    const result: JsonObject = Object.create(null);
    for (const [key, entry] of Object.entries(item)) {
      if (key.length > maxCaptureBytes || --remaining < 0) throw new RangeError();
      const safeKey = protectText(key, secret);
      result[safeKey] = credentialKey.test(key) || safeKey !== key
        ? "[redacted]"
        : clean(entry, depth + 1);
    }
    return result;
  }
  try {
    const captured = clean(value, 0);
    const serialized = JSON.stringify(captured);
    if (
      serialized.length > maxCaptureBytes ||
      new TextEncoder().encode(serialized).length > maxCaptureBytes
    ) {
      return "[capture omitted: exceeds size limit]";
    }
    return captured;
  } catch (error) {
    return error instanceof RangeError ? "[capture omitted: exceeds size limit]" : undefined;
  }
}
