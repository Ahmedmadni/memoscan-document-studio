import { describe, expect, it } from "vitest";
import { reviewedTextBytes } from "@/lib/reviewed-text-export";

describe("exact reviewed UTF-8 bytes", () => {
  it("preserves Arabic-Indic punctuation, whitespace, mixed directions and newlines exactly", () => {
    const input = " إجمالي INV-722 ٢٤٫٧٥\nAG-583 ١٬٢٣٤٫٥٠\nRef Z-100 ١٢٣٬٤٥٦٫٧٨ ";
    expect(new TextDecoder("utf-8", { fatal: true }).decode(reviewedTextBytes(input))).toBe(input);
  });
  it("rejects malformed Unicode", () => {
    expect(() => reviewedTextBytes("\uD800")).toThrow();
    expect(new TextDecoder().decode(reviewedTextBytes("💡"))).toBe("💡");
  });
});
