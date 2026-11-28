import { connection } from "next/server";

import { demoInventory, steamDemoEnabled } from "../../../../../lib/server/steam-demo";

export async function GET() {
  await connection();
  const headers = { "Cache-Control": "no-store" };
  if (!steamDemoEnabled()) return new Response(null, { status: 404, headers });

  return Response.json(demoInventory, { headers });
}
