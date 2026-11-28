# Dev 2 — Steam y listings CS2

Todo lo que conecta Vaultix con Steam y las APIs para crear y operar una venta CS2: base de datos, login con Steam, lectura de inventario, trade URL y alta del listing. Dev 3 y Dev 4 consumen lo que construís, así que **publicá las firmas temprano** aunque la implementación no esté.

Specs: [`06-cs2.md`](../../specs/06-cs2.md) §2–§5 y las tareas B-12..B-16. Índice: [`devpack-specs.md`](../devpack-specs.md).

## Orden

1. **B0** · Probar Steam desde Vercel (día 1)
2. **B-12** · Migración CS2
3. **B-14** · Lector de inventario y trade URL
4. **B-13** · Login con Steam (OpenID)
5. **B-16** · Trade URL del comprador y oferta del vendedor
6. **B-15** · Alta de listing CS2 (necesita C-03 de Dev 1: arrancala contra el mock)

## Reglas que no se negocian

- Nunca pedir la Steam Web API key ni la sesión de Steam. Solo SteamID por OpenID, trade URL e inventario público (06 §2.3).
- `buyer_trade_url`, `trade_offer_id` e `inventory_snapshots` los leen **solo** el comprador, el vendedor y el árbitro (RLS).
- Steam limita fuerte (429). Una consulta al publicar, una al marcar "Enviado" y una por día durante la protección, con caché y reintento con espera.

---

## B0 · Probar Steam desde Vercel

- **Depende de:** —
- **Qué:** un deploy de preview con una ruta temporal que haga `GET https://steamcommunity.com/inventory/{steam_id64}/730/2?l=english&count=2000` a un inventario público conocido. Anotá en un PR el status, el tiempo de respuesta y si aparece 429 después de 5 pedidos seguidos. Revisá también si `descriptions` trae float o pattern (06 §8.2).
- **Aceptación:** informe en el PR. La ruta temporal **no** se mergea.
- **Si falla:** frená B-14 y avisá a Dev 1 (06 §8.3: evaluar un proveedor pago).

## B-12 · Migración CS2

- **Depende de:** —
- **Archivos:** `supabase/migrations/0002_cs2.sql`, `web/lib/server/db-types.ts`.
- **Aceptación** (06 §5.2):
  - `profiles.steam_id64 text unique null`
  - `listings.category text not null default 'physical'` con check `in ('physical','cs2')`
  - `listings.cs2_item jsonb null` (forma de `Cs2Item` en `web/lib/cs2.ts`)
  - `orders.buyer_trade_url text null`, `orders.trade_offer_id text null`
  - tabla `inventory_snapshots` (`id`, `order_pda`, `side`, `steam_id64`, `taken_at`, `status`, `matched_asset jsonb`, `raw_hash`) con índice por `(order_pda, taken_at desc)`
  - RLS: lo privado, solo para buyer, seller y árbitro
- **Verificación:** aplicar en el proyecto hosted · `pnpm typecheck`.
- **Commit:** `feat(db): add cs2 listing, trade and inventory snapshot fields`

## B-14 · Lector de inventario y trade URL

- **Depende de:** B0
- **Archivos:** `web/lib/server/steam-inventory.ts` (+ test con fixtures), `web/lib/steam-trade-url.ts` (+ test), `web/app/api/steam/inventory/route.ts`.
- **Aceptación:** lo de 06 §5.4 con estas firmas:

```ts
// web/lib/steam-trade-url.ts — sin dependencias de servidor, lo usa también la UI
export interface TradeUrl { partner: string; token: string; steamId64: string }
/** null si no es https://steamcommunity.com/tradeoffer/new/?partner=<id32>&token=<token> */
export function parseTradeUrl(url: string): TradeUrl | null;
// steamId64 = BigInt(partner) + 76561197960265728n

// web/lib/server/steam-inventory.ts
export interface Cs2InventoryItem {
  assetId: string; classId: string; instanceId: string;
  marketHashName: string; iconUrl: string; inspectLink: string | null;
  stickers: string[]; nameTag: string | null; tradable: boolean;
}
export type InventoryResult =
  | { status: "ok"; items: Cs2InventoryItem[]; rawHash: string }
  | { status: "private" }                        // 403 o success:false
  | { status: "error"; reason: "rate_limited" | "unavailable" };
export function readInventory(steamId64: string, opts?: { fresh?: boolean }): Promise<InventoryResult>;
/** market_hash_name + stickers + name tag; el assetId cambia después del trade. */
export function matchItem(
  item: Pick<Cs2Item, "marketHashName" | "stickers" | "nameTag">,
  items: Cs2InventoryItem[],
): Cs2InventoryItem | null;
```

  - Une `assets` con `descriptions`, caché de 10 min por SteamID (`fresh: true` la saltea) y reintento con espera ante 429.
  - `GET /api/steam/inventory`: inventario del usuario logueado (requiere Steam vinculado). Devuelve `InventoryResult` con solo los ítems `tradable`. Lo usa la grilla de W-12.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(server): read public cs2 inventories and parse trade urls`

### Inventario de muestra para la demo

Mientras se resuelve el acceso real, Dev 4 puede usar `GET /api/steam/inventory/demo` para mostrar un inventario de ejemplo. Requiere `STEAM_INVENTORY_DEMO=true` y `NEXT_PUBLIC_SOLANA_CLUSTER=devnet`, en un preview de Vercel o en desarrollo local.

La respuesta trae `{ source: "demo", publishable: false, items }`. Los ítems tienen un `assetId` sintético con prefijo `demo-` y un `iconUrl` nulo para usar el placeholder de la grilla. Mostrar una etiqueta «Inventario de ejemplo» y deshabilitar la publicación con estos datos. La ruta no provee evidencia de persistencia, inventario vinculado ni snapshots. B-14 mantiene el contrato de lectura real y sigue pendiente del acceso a Steam.

Dev 4 también puede usar `GET /api/steam/orders/demo` con la misma configuración. Devuelve `{ source: "demo", publishable: false, item, amountUnits, listingHash, trackingHash, stages }`. Las etapas `created`, `paid`, `offered`, `protected` y `released` salen de una orden nueva en el mock en memoria. Cada etapa incluye `status`, `deliveredAt` y `deadline`. Los montos y las fechas en segundos Unix se serializan como strings. La respuesta permite recorrer la simulación sin consultar Steam, escribir en Supabase ni enviar transacciones a Solana.

## B-13 · Login con Steam (OpenID)

- **Depende de:** B-12
- **Archivos:** `web/app/api/steam/{login,callback}/route.ts`, `web/lib/server/steam-openid.ts` (+ test), `web/app/api/me/route.ts`.
- **Aceptación:**
  - `GET /api/steam/login?returnTo=/sell` redirige a Steam OpenID 2.0. `returnTo` solo acepta rutas internas.
  - `GET /api/steam/callback` valida la aserción con `check_authentication` contra `steamcommunity.com/openid/login` y rechaza un `claimed_id` con otro host. Guarda `steam_id64` en el perfil del usuario logueado y vuelve a `returnTo`.
  - Un SteamID solo puede estar en un perfil: si ya está en otro, vuelve con `?steam=taken`.
  - `GET /api/me` suma `steamId64: string | null`.
- **Verificación:** `pnpm test` (aserción válida, inválida y repetida).
- **Commit:** `feat(api): link a steam account through openid`

## B-16 · Trade URL del comprador y oferta del vendedor

- **Depende de:** B-12, B-14
- **Archivos:** `web/app/api/orders/[pda]/trade-url/route.ts`, `web/app/api/orders/[pda]/trade-offer/route.ts`, `web/app/api/orders/[pda]/cs2/route.ts`, `web/lib/server/cs2-orders.ts` (+ tests).
- **Aceptación:**
  - `PUT /api/orders/[pda]/trade-url` `{ tradeUrl }`: solo el comprador (o quien va a pagar), y solo si `parseTradeUrl(tradeUrl).steamId64` = su `steam_id64`. Si no coincide, error `trade_url_mismatch`.
  - `PUT /api/orders/[pda]/trade-offer` `{ tradeOfferId }`: solo el vendedor, solo numérico. Devuelve `trackingHash = sha256(tradeOfferId)` para `mark_shipped` y guarda un snapshot `seller`.
  - `GET /api/orders/[pda]/cs2`: `{ item: Cs2Item, sellerSteamId64, buyerSteamId64, buyerTradeUrl, tradeOfferId, lastSnapshot }`. `buyerTradeUrl` y `tradeOfferId` solo van al comprador, al vendedor y al árbitro. `lastSnapshot` queda en `null` hasta que Dev 3 lo complete en B-17.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(api): store the buyer trade url and the seller trade offer`

## B-15 · Alta de listing CS2

- **Depende de:** B-12, B-13, B-14, C-03 (Dev 1; mientras tanto, el mock de T-00)
- **Archivos:** `web/app/api/listings/route.ts`, `web/lib/server/listings.ts`, `web/lib/listing-hash.ts` (+ tests).
- **Aceptación:**
  - `POST /api/listings` acepta `{ category: "cs2", assetId, amount, title?, description }`. Si falta `title`, se usa `marketHashName`.
  - Exige Steam vinculado, el ítem presente y `tradable` en el inventario del vendedor (`fresh: true`) y `amount ≥ CS2_MIN_AMOUNT`. Guarda `cs2_item`.
  - `listing_hash` v2 exacto de 06 §5.3. Producto físico sigue en `v: 1`, byte por byte igual (hay tests que lo fijan).
  - La respuesta incluye los plazos que el cliente pasa a `create_order`: `CS2_DEADLINES`.
  - Forma exacta que lee W-12: el body manda `amount` como string decimal en unidades mínimas (`"45000000"`) y la respuesta (201) es `{ id, orderId: "<u64>", orderPda, listingHash: "<hex>", uploads: [], deadlines: { shipDeadlineSecs: "172800", claimWindowSecs: "864000", deliveryWindowSecs: "691200" } }`, con los plazos en segundos como strings decimales.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(api): create cs2 listings from the seller inventory`

## Lo que te piden los demás

| Quién | Qué | Cuándo |
| --- | --- | --- |
| Dev 3 | `readInventory`, `matchItem`, tabla `inventory_snapshots` | Para B-17 (puede arrancar con fixtures) |
| Dev 4 | `/api/steam/login`, `/api/me` con `steamId64`, `/api/steam/inventory`, `POST /api/listings` CS2 | Para W-12 |
| Dev 4 | `parseTradeUrl`, rutas de trade URL, oferta y `/cs2` | Para W-13 y W-14 |
