import { describe, expect, it } from "vitest";

import { parseTradeUrl } from "./steam-trade-url";

const valid = "https://steamcommunity.com/tradeoffer/new/?partner=1&token=DemoOnly";

describe("Steam trade URL", () => {
  it("derives the exact SteamID64 without floating-point arithmetic", () => {
    expect(parseTradeUrl(valid)).toEqual({ partner: "1", token: "DemoOnly", steamId64: "76561197960265729" });
    expect(parseTradeUrl(valid.replace("partner=1", "partner=4294967295"))?.steamId64).toBe("76561202255233023");
  });

  it.each([
    valid.replace("https:", "http:"),
    valid.replace("steamcommunity.com", "steamcommunity.example"),
    valid.replace("steamcommunity.com", "steamcommunity.com:444"),
    valid.replace("/new/", "/sent/"),
    valid.replace("partner=1", "partner=4294967296"),
    valid.replace("partner=1", "partner=1&partner=2"),
    valid.replace("&token=DemoOnly", ""),
  ])("rejects malformed or unsupported trade URLs", (url) => {
    expect(parseTradeUrl(url)).toBeNull();
  });
});
