# Dev 1 — Contrato, plazos y oráculo

**Líder del proyecto. Es la parte crítica:** el programa on-chain, la migración de cuentas en devnet y la única llave nueva del backend. Un error acá puede bloquear cobros o reembolsos. Los otros tres devs dependen de tus interfaces, así que **T-00 va primero**.

Specs: [`07-entrega.md`](../../specs/07-entrega.md) completo y [`06-cs2.md`](../../specs/06-cs2.md) §4, §5.1 y C-03. Índice: [`devpack-specs.md`](../devpack-specs.md).

## Orden

1. **T-00** · Interfaces compartidas (día 1)
2. **P-12** · Config v2: oráculo y ventana de entrega
3. **P-11** · Plazos por orden en `create_order`
4. **P-13** · `mark_delivered` y fecha límite desde la entrega
5. **C-03** · Contrato TS con plazos por orden y entrega
6. **B-21** · Firmante del oráculo
7. **X-06** · Migración en devnet
8. **X-05** · Prueba de punta a punta (con todos)

Cada build del programa va por CI (`program.yml`). Mientras corre, revisá los PRs de los demás.

---

## T-00 · Interfaces compartidas

- **Depende de:** —
- **Archivos:** `web/lib/vaultix/contract.ts`, `web/lib/vaultix/mock.ts` (+ test), `web/lib/deadlines.ts` (+ test), `web/lib/cs2.ts` (nuevo), `web/lib/server/delivery-oracle.ts` (solo la firma, devuelve `skipped` en modo mock).
- **Aceptación:** los tipos de abajo compilan. El mock aplica los límites de 07 §3.4, guarda `deliveredAt` y deja simular la entrega para que Dev 3 y Dev 4 prueben sin cadena. `claimDeadline` pasa los ejemplos de 07 §3.2 como tests. **No** toca el programa ni el IDL.
- **Verificación:** `cd web && pnpm typecheck && pnpm test`.
- **Commit:** `feat(web): add shared types for cs2 and delivery deadlines`

### Tipos que se agregan a `contract.ts`

```ts
export interface ConfigAccount {
  // ...campos actuales
  deliveryOracle: PublicKey;
  deliveryWindowSecs: bigint;
}

export interface OrderAccount {
  // ...campos actuales
  deliveryWindowSecs: bigint;
  /** Unix seconds; 0n = entrega no informada. */
  deliveredAt: bigint;
}

export interface CreateOrderArgs {
  orderId: bigint;
  amount: bigint;
  listingHash: Uint8Array;
  /** undefined o null = valor de Config. Límites en 07 §3.4. */
  shipDeadlineSecs?: bigint | null;
  claimWindowSecs?: bigint | null;
  deliveryWindowSecs?: bigint | null;
}

export interface OrderDeliveredEvent extends OrderEventBase {
  type: "OrderDelivered";
  deliveredAt: bigint;
}
// y se suma a OrderEvent. "InvalidDeadline" se suma a VAULTIX_ERROR_NAMES.
```

### `web/lib/deadlines.ts`

```ts
/** shipped_at + claim_window_secs (07 §3.2). */
export function claimFallback(order: Pick<OrderAccount, "shippedAt" | "claimWindowSecs">): bigint;

/** delivered_at > 0 ? delivered_at + delivery_window_secs : fallback (07 §3.2). */
export function claimDeadline(
  order: Pick<OrderAccount, "shippedAt" | "claimWindowSecs" | "deliveredAt" | "deliveryWindowSecs">,
): bigint;
```

`activeDeadline` pasa a usar `claimDeadline` en `Shipped`. Así toda la UI actual muestra la fecha nueva sin que nadie la toque.

### `web/lib/cs2.ts`

```ts
export const CS2_DEADLINES = {
  shipDeadlineSecs: 172_800n,   // 48 h
  claimWindowSecs: 864_000n,    // 10 días (respaldo)
  deliveryWindowSecs: 691_200n, // 8 días desde la entrega
} as const;
export const CS2_ACCEPT_WINDOW_SECS = 172_800n; // regla de la app: 48 h para aceptar
export const CS2_MIN_AMOUNT = 10_000_000n;      // 10 USDC

export type ListingCategory = "physical" | "cs2";

/** Lo que se guarda en listings.cs2_item (06 §5.2). */
export interface Cs2Item {
  assetId: string;
  classId: string;
  instanceId: string;
  marketHashName: string;
  iconUrl: string;
  inspectLink: string | null;
  stickers: string[];
  nameTag: string | null;
  sellerSteamId64: string;
}

export type SnapshotSide = "seller" | "buyer";
export type SnapshotStatus = "present" | "absent" | "private" | "error";

export interface InventorySnapshot {
  orderPda: string;
  side: SnapshotSide;
  steamId64: string;
  takenAt: string; // ISO
  status: SnapshotStatus;
  matchedAsset: Record<string, unknown> | null;
  rawHash: string | null;
}
```

### `web/lib/server/delivery-oracle.ts` (firma)

```ts
export type MarkDeliveredResult =
  | { status: "marked"; signature: string }
  | { status: "already" }  // delivered_at > 0
  | { status: "skipped"; reason: "not_shipped" | "past_fallback" | "mock" };

export function markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult>;
```

---

## P-12 · Config v2: oráculo y ventana de entrega

- **Depende de:** —
- **Archivos:** `programs/vaultix_escrow/src/{state.rs,instructions/initialize_config.rs,instructions/update_config.rs,instructions/migrate_config.rs,instructions/mod.rs,lib.rs}`, `programs/vaultix_escrow/tests/config.rs`.
- **Aceptación:** `delivery_oracle` y `delivery_window_secs` en `Config` y `ConfigArgs`. `update_config` los puede cambiar; `admin` y `allowed_mint` siguen fijos. `migrate_config` (solo admin, una vez) hace `realloc` al tamaño nuevo y carga los dos campos.
- **Tests:** migrar una Config del tamaño viejo, la segunda migración falla, un no-admin falla, una ventana ≤ 0 falla.
- **Verificación:** CI `program.yml`.
- **Commit:** `feat(program): add the delivery oracle to config with a migration`

## P-11 · Plazos por orden en `create_order`

- **Depende de:** P-12
- **Archivos:** `programs/vaultix_escrow/src/{constants.rs,state.rs,instructions/create_order.rs,lib.rs}`, `programs/vaultix_escrow/tests/create_close.rs`, `specs/02-backend.md`.
- **Aceptación:** tres args opcionales; `None` = el valor de Config.
  - `MIN_SHIP_DEADLINE_SECS (86_400) ≤ ship_deadline_secs ≤ config.ship_deadline_secs`
  - `config.claim_window_secs ≤ claim_window_secs ≤ MAX_CLAIM_WINDOW_SECS (2_592_000)`
  - `config.delivery_window_secs ≤ delivery_window_secs ≤ MAX_CLAIM_WINDOW_SECS`
  - `Order` gana `delivery_window_secs` y `delivered_at = 0` (crece 16 bytes).
- **Tests:** `None` = Config; valores CS2 OK; cada límite violado falla con `InvalidDeadline`.
- **Verificación:** CI `program.yml`.
- **Commit:** `feat(program): accept per-order deadlines within config bounds`

## P-13 · `mark_delivered` y fecha límite desde la entrega

- **Depende de:** P-11, P-12
- **Archivos:** `programs/vaultix_escrow/src/instructions/{mark_delivered.rs,release.rs,open_dispute.rs,shared/}`, `events.rs`, `errors.rs`, `programs/vaultix_escrow/tests/delivery.rs`, `specs/02-backend.md`.
- **Aceptación:**
  - `claim_deadline(order)` compartida: `release` exige `now > deadline`; `open_dispute` exige `now <= deadline`.
  - `mark_delivered`: firma `config.delivery_oracle`, estado `Shipped` (no lo cambia), `delivered_at == 0`, `now <= shipped_at + claim_window_secs`. Escribe `delivered_at = now` con el reloj del programa, **sin argumento de fecha**. Emite `OrderDelivered { order, delivered_at }`.
- **Tests:** solo el oráculo; solo en `Shipped`; una sola vez; falla después del respaldo; `release` y `open_dispute` con y sin entrega usan la misma fecha; los ejemplos de 07 §3.2; la tabla de transiciones inválidas suma `mark_delivered`.
- **Verificación:** CI `program.yml`.
- **Commit:** `feat(program): start the claim window from an oracle-reported delivery`

**Revisá dos veces:** que no haya un segundo en el que valgan `release` y `open_dispute` a la vez, y que el oráculo no pueda tocar nada fuera de `delivered_at` (07 §6).

## C-03 · Contrato TS con plazos por orden y entrega

- **Depende de:** P-13, T-00
- **Archivos:** cliente real en `web/lib/vaultix/{client.ts,decode.ts}`, IDL sincronizado (`pnpm sync-idl`), `web/lib/server/sponsor-validate.ts` (+ tests).
- **Aceptación:** el cliente real cumple lo que T-00 definió: decodifica el layout nuevo de `Order` y `Config`, `buildCreateOrderTx` pasa los tres plazos y los eventos incluyen `OrderDelivered`. `sponsor-validate` acepta el nuevo layout de args de `create_order`. `mark_delivered` **no** entra en `SPONSORED_INSTRUCTIONS` para usuarios.
- **Verificación:** `cd web && pnpm typecheck && pnpm test`.
- **Commit:** `feat(web): pass per-order deadlines and mirror delivery deadlines`

## B-21 · Firmante del oráculo

- **Depende de:** C-03
- **Archivos:** `web/lib/server/delivery-oracle.ts` (+ test), `web/lib/server/env.ts`, `web/.env.example`.
- **Aceptación:** `markDelivered(orderPda)` lee la orden. Devuelve `already` si `deliveredAt > 0` y `skipped` si no está en `Shipped` o ya pasó el respaldo. Si no, arma `mark_delivered` firmada por el oráculo con el fee payer, la envía y devuelve la firma. Registra el resultado en el log. Es el **único** módulo que lee `DELIVERY_ORACLE_SECRET` y ninguna ruta pública lo expone.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(server): sign delivery marks with a dedicated oracle key`

Llave nueva solo para esto: no es el fee payer ni el árbitro. Cargala en Vercel con `! vercel env add DELIVERY_ORACLE_SECRET`.

## X-06 · Migración en devnet

- **Depende de:** P-11, P-12, P-13, C-03, B-21
- **Archivos:** `scripts/` (cerrar órdenes, migrar Config, cargar el oráculo).
- **Pasos:**
  1. **Antes del upgrade**, llevar todas las órdenes devnet a un estado final (`release`, `refund_unshipped` o disputa resuelta) y cerrarlas con `close_order`. Con el layout nuevo no se pueden leer ni para cerrarlas (07 §3.6).
  2. Upgrade desde el artefacto de CI.
  3. `migrate_config` con la pubkey del oráculo y `delivery_window_secs = 259_200` (3 días).
  4. Una orden de prueba: crear → pagar → enviar → `markDelivered` → `release` en la fecha nueva.
- **Aceptación:** las transacciones de cada paso anotadas en el PR.
- **Commit:** `chore: migrate devnet to delivery-based deadlines`

**Avisá a los tres devs antes de empezar el paso 1:** durante la migración, devnet no sirve para probar.

## X-05 · Prueba de punta a punta (con todos)

- **Depende de:** X-06 y todo lo de Dev 2, 3 y 4.
- **Aceptación:** una venta CS2 real entre dos cuentas de Steam con un ítem barato: crear → pagar → oferta → snapshots → `mark_delivered` → `release`. Una segunda venta prueba la disputa por reversión. Esa cuenta queda 30 días sin tradear, así que conviene una cuenta descartable.
- **Commit:** `chore: verify the cs2 flow on devnet`

## Qué revisás de los demás

- Dev 2, B-15: que `listing_hash` v2 sea exactamente el de 06 §5.3 y que el link CS2 pase `CS2_DEADLINES`.
- Dev 3, B-17: que `markDelivered` se llame solo con `buyer: present` y `seller: absent` (07 §4.1).
- Dev 4, W-13: que la página de pago lea los plazos **de la orden on-chain** y no deje pagar un link CS2 con `deliveryWindowSecs < 691_200n` (07 §3.4).
