import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../app/api/steam/inventory/demo/route";

vi.mock("next/server", () => ({ connection: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

function enableDemo() {
  vi.stubEnv("STEAM_INVENTORY_DEMO", "true");
  vi.stubEnv("NEXT_PUBLIC_SOLANA_CLUSTER", "devnet");
  vi.stubEnv("VERCEL_ENV", "preview");
}

describe("Steam inventory demo", () => {
  it("returns explicitly synthetic, non-publishable items for the devnet preview", async () => {
    enableDemo();
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const inventory = await response.json();
    expect(inventory).toMatchObject({ source: "demo", publishable: false });
    expect(inventory.items.length).toBeGreaterThan(0);
    expect(inventory.items.every((item: { assetId: string }) => item.assetId.startsWith("demo-"))).toBe(true);
    expect(inventory).not.toHaveProperty("rawHash");
  });

  it("also works in local devnet development", async () => {
    enableDemo();
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "development");
    expect((await GET()).status).toBe(200);
  });

  it.each([
    ["STEAM_INVENTORY_DEMO", undefined],
    ["NEXT_PUBLIC_SOLANA_CLUSTER", undefined],
    ["NEXT_PUBLIC_SOLANA_CLUSTER", "mainnet-beta"],
    ["VERCEL_ENV", "production"],
  ])("returns 404 when %s is %s", async (key, value) => {
    enableDemo();
    vi.stubEnv(key, value);
    expect((await GET()).status).toBe(404);
  });

  it("fails closed in a production build without Vercel environment metadata", async () => {
    enableDemo();
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "production");
    expect((await GET()).status).toBe(404);
  });
});
