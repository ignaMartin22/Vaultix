import { connection } from "next/server";

import { nowSecs } from "../../../../../lib/deadlines";
import { simulateCs2Order } from "../../../../../lib/server/cs2-demo-order";
import { steamDemoEnabled } from "../../../../../lib/server/steam-demo";

export async function GET() {
  await connection();
  const headers = { "Cache-Control": "no-store" };
  if (!steamDemoEnabled()) return new Response(null, { status: 404, headers });

  return Response.json(await simulateCs2Order(nowSecs()), { headers });
}
