const PHONE_LIKE = /^\+?[\d\s().-]+$/;
const NOT_PHONE_CHARS = /[^\d+]/g;
const SCHEME = /^(tel|mailto|imessage|sms):/i;

/**
 * Normalizes a phone number or email address so two spellings of one handle
 * compare equal: phone numbers keep only digits and a leading "+", and email
 * addresses are lowercased.
 */
export function normalizeHandle(raw: string): string {
  const value = raw.trim().replace(SCHEME, "").trim();
  if (value === "") {
    return "";
  }
  if (PHONE_LIKE.test(value)) {
    const digits = value.replace(NOT_PHONE_CHARS, "");
    const plus = digits.startsWith("+") ? "+" : "";
    return plus + digits.replaceAll("+", "");
  }
  return value.toLowerCase();
}

/**
 * Reads a list of handles written as comma- or newline-separated text, or as
 * a JSON array of strings.
 */
export function parseHandleList(raw: string | undefined): string[] {
  const value = raw?.trim() ?? "";
  if (value === "") {
    return [];
  }
  if (value.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error("The allowlist looks like a JSON array but is not valid JSON.");
    }
    if (!(Array.isArray(parsed) && parsed.every((item) => typeof item === "string"))) {
      throw new Error("A JSON allowlist must be an array of strings.");
    }
    return parsed.map((item) => item.trim()).filter((item) => item !== "");
  }
  return value
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

export interface Allowlist {
  readonly everyone: boolean;
  readonly size: number;
  allows(handle: string | undefined): boolean;
}

/**
 * Builds the allowlist from every configured list. "*" allows every sender;
 * an empty allowlist allows no one.
 */
export function createAllowlist(...lists: string[][]): Allowlist {
  const entries = lists.flat();
  const everyone = entries.some((entry) => entry.trim() === "*");
  const handles = new Set(
    entries
      .filter((entry) => entry.trim() !== "*")
      .map(normalizeHandle)
      .filter((entry) => entry !== ""),
  );
  return {
    everyone,
    size: handles.size,
    allows(handle) {
      if (everyone) {
        return true;
      }
      if (!handle) {
        return false;
      }
      const normalized = normalizeHandle(handle);
      return normalized !== "" && handles.has(normalized);
    },
  };
}

/** Shows enough of a handle to recognize it in logs without printing all of it. */
export function maskHandle(handle: string | undefined): string {
  if (!handle) {
    return "(none)";
  }
  const at = handle.indexOf("@");
  if (at > 0) {
    return `${handle.slice(0, 1)}***${handle.slice(at)}`;
  }
  return handle.length > 4 ? `***${handle.slice(-4)}` : "***";
}
