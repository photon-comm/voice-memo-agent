import { describe, expect, it } from "vitest";
import { createAllowlist, maskHandle, normalizeHandle, parseHandleList } from "../src/allowlist.ts";

describe("normalizeHandle", () => {
  it("keeps only digits and a leading plus in phone numbers", () => {
    expect(normalizeHandle("+1 (415) 555-0123")).toBe("+14155550123");
    expect(normalizeHandle("tel:+14155550123")).toBe("+14155550123");
  });

  it("lowercases email addresses", () => {
    expect(normalizeHandle("  Alice@Example.COM ")).toBe("alice@example.com");
    expect(normalizeHandle("mailto:bob@example.com")).toBe("bob@example.com");
  });
});

describe("parseHandleList", () => {
  it("reads comma, semicolon and newline separated lists", () => {
    expect(parseHandleList("+14155550123, alice@example.com;\n+442071838750")).toEqual([
      "+14155550123",
      "alice@example.com",
      "+442071838750",
    ]);
  });

  it("reads a JSON array, as Photon's json binding format writes it", () => {
    expect(parseHandleList('["+14155550123", " alice@example.com "]')).toEqual(["+14155550123", "alice@example.com"]);
  });

  it("treats an empty value as an empty list", () => {
    expect(parseHandleList(undefined)).toEqual([]);
    expect(parseHandleList("   ")).toEqual([]);
    expect(parseHandleList("[]")).toEqual([]);
  });

  it("rejects malformed JSON instead of guessing", () => {
    expect(() => parseHandleList("[+1415")).toThrow(/not valid JSON/);
    expect(() => parseHandleList("[1, 2]")).toThrow(/array of strings/);
  });
});

describe("createAllowlist", () => {
  it("allows only listed handles, whatever their spelling", () => {
    const allowlist = createAllowlist(["+1 415 555 0123"], ["Alice@example.com"]);
    expect(allowlist.allows("+14155550123")).toBe(true);
    expect(allowlist.allows("alice@EXAMPLE.com")).toBe(true);
    expect(allowlist.allows("+14155550124")).toBe(false);
    expect(allowlist.allows("4155550123")).toBe(false);
    expect(allowlist.allows(undefined)).toBe(false);
    expect(allowlist.allows("")).toBe(false);
  });

  it("allows no one when it is empty", () => {
    const allowlist = createAllowlist([], []);
    expect(allowlist.size).toBe(0);
    expect(allowlist.everyone).toBe(false);
    expect(allowlist.allows("+14155550123")).toBe(false);
  });

  it("allows everyone only with an explicit *", () => {
    const allowlist = createAllowlist(["*"]);
    expect(allowlist.everyone).toBe(true);
    expect(allowlist.allows("+19995550000")).toBe(true);
  });
});

describe("maskHandle", () => {
  it("hides most of a handle", () => {
    expect(maskHandle("+14155550123")).toBe("***0123");
    expect(maskHandle("alice@example.com")).toBe("a***@example.com");
    expect(maskHandle(undefined)).toBe("(none)");
  });
});
