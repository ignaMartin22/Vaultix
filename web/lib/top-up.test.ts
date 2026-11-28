import { describe, expect, it } from "vitest";

import { parseTopUpHash, topUpHref } from "./top-up";

describe("top-up paths", () => {
  it("links each path to its landing anchor", () => {
    expect(topUpHref("new")).toBe("/#no-tengo-cripto");
    expect(topUpHref("crypto")).toBe("/#ya-tengo-cripto");
  });

  it("round-trips through the URL hash", () => {
    for (const path of ["new", "crypto"] as const) {
      const url = new URL(topUpHref(path), "https://vaultix.app");
      expect(parseTopUpHash(url.hash)).toBe(path);
    }
  });

  it("ignores other hashes", () => {
    expect(parseTopUpHash("")).toBeNull();
    expect(parseTopUpHash("#")).toBeNull();
    expect(parseTopUpHash("#flow-title")).toBeNull();
    expect(parseTopUpHash("#YA-TENGO-CRIPTO")).toBeNull();
  });

  it("accepts the id without the leading #", () => {
    expect(parseTopUpHash("ya-tengo-cripto")).toBe("crypto");
  });
});
