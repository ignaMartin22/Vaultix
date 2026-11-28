import { connection } from "next/server";

const demoInventory = {
  source: "demo",
  publishable: false,
  items: [
    {
      assetId: "demo-amber-carbine",
      marketHashName: "Carabina | Ámbar",
      iconUrl: null,
      stickers: ["Cometa", "Órbita"],
      nameTag: "Atardecer",
    },
    {
      assetId: "demo-polar-pistol",
      marketHashName: "Pistola | Polar",
      iconUrl: null,
      stickers: [],
      nameTag: null,
    },
    {
      assetId: "demo-copper-smg",
      marketHashName: "Subfusil | Cobre",
      iconUrl: null,
      stickers: ["Satélite"],
      nameTag: null,
    },
  ],
} as const;

export async function GET() {
  await connection();
  const headers = { "Cache-Control": "no-store" };
  const vercelEnv = process.env.VERCEL_ENV;
  const demoEnvironment = vercelEnv === "preview" || (!vercelEnv && process.env.NODE_ENV === "development");

  if (
    process.env.STEAM_INVENTORY_DEMO !== "true" ||
    process.env.NEXT_PUBLIC_SOLANA_CLUSTER !== "devnet" ||
    !demoEnvironment
  ) {
    return new Response(null, { status: 404, headers });
  }

  return Response.json(demoInventory, { headers });
}
