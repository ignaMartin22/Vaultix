export function steamDemoEnabled(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  const demoEnvironment = vercelEnv === "preview" || (!vercelEnv && process.env.NODE_ENV === "development");
  return process.env.STEAM_INVENTORY_DEMO === "true" &&
    process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "devnet" &&
    demoEnvironment;
}


export const demoInventory = {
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
