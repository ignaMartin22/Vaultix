# Dev 3 — Seguimiento, evidencia y avisos

El trabajo que corre **después del pago**: el cron que sigue los inventarios, la llamada al oráculo cuando se detecta la entrega, los mails al comprador y la evidencia que ve el árbitro en una disputa. También la investigación de APIs de correos para producto físico.

Specs: [`06-cs2.md`](../../specs/06-cs2.md) §3, §5.5, B-17, B-18 y B-19. [`07-entrega.md`](../../specs/07-entrega.md) §4 y B-22. Índice: [`devpack-specs.md`](../devpack-specs.md).

## Orden

1. **B-22** · Informe de correos (día 1, sin dependencias)
2. **B-17** · Seguimiento de entrega CS2, primero contra fixtures y el mock
3. **B-19** · Aviso "Tu oferta está lista"
4. **B-18** · Evidencia en el panel del árbitro

Usás `readInventory` y `matchItem` de Dev 2 (B-14), `markDelivered` de Dev 1 (B-21) y los tipos de `web/lib/cs2.ts` (T-00). Hasta que lleguen, escribí la lógica como funciones puras con dependencias inyectadas, como `createCrank` en `web/lib/server/crank.ts`.

## Reglas que no se negocian

- **No firmás transacciones que muevan plata.** Lo único on-chain es `markDelivered`, que solo anota una fecha (07 §2.1).
- Un snapshot `error` (Steam caído, 429) **no cuenta como evidencia**: se reintenta (06 §5.5).
- Los mails no prometen nada que el contrato no haga. Revisá `FORBIDDEN_WORDS` en `mail-templates.ts`.

---

## B-22 · Seguimiento de correos (investigación + adaptadores)

- **Depende de:** B-21 solo para los adaptadores. El informe no depende de nada.
- **Archivos:** `web/lib/server/carriers/` (+ tests con fixtures), `web/app/api/cron/crank/route.ts`.
- **Primero, el informe en el PR:** qué correos tienen API de seguimiento usable (Andreani, OCA, Correo Argentino) o un agregador que los cubra, qué piden (cuenta comercial, contrato, costo) y qué devuelven para "entregado".
- **Después**, un adaptador por cada correo usable: en el cron diario, para órdenes físicas en `Shipped`, detecta "entregado" y llama a `markDelivered`. El correo `otro` o uno sin API nunca informa, así que rige el respaldo de 7 días.
- **Aceptación:** sin API usable, la tarea cierra solo con el informe.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(server): detect deliveries from carrier tracking`

## B-17 · Seguimiento de entrega CS2

- **Depende de:** B-16 (Dev 2), B-21 (Dev 1)
- **Archivos:** `web/lib/server/cs2-delivery.ts` (+ test), `web/app/api/cron/crank/route.ts`, `web/lib/server/mail-templates.ts`, `web/lib/server/cs2-orders.ts` (completar `lastSnapshot`).
- **Interfaz:**

```ts
export interface Cs2DeliveryDeps {
  listShippedCs2Orders(): Promise<{ orderPda: string; item: Cs2Item; buyerSteamId64: string; sellerSteamId64: string; order: OrderAccount }[]>;
  readInventory(steamId64: string, opts?: { fresh?: boolean }): Promise<InventoryResult>;
  matchItem: typeof import("./steam-inventory").matchItem;
  saveSnapshot(s: InventorySnapshot): Promise<void>;
  lastSnapshots(orderPda: string): Promise<InventorySnapshot[]>;
  markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult>;
  sendMail(m: Mail): Promise<void>;
  now(): bigint;
}
export function createCs2Tracker(deps: Cs2DeliveryDeps): { run(): Promise<Cs2TrackerResult> };
```

- **Aceptación:**
  - En el cron diario, para cada orden CS2 en `Shipped`, guarda un snapshot `buyer` y uno `seller` (06 §5.5).
  - **La primera vez** que da `buyer: present` y `seller: absent`, llama a `markDelivered` (07 §4.1). `already` y `skipped` no son errores.
  - Mails: al comprador si su inventario está `private` ("hacelo público o pierde la evidencia a su favor"); a las dos partes si el ítem volvió al vendedor después de estar en el comprador (posible reversión).
  - Mail "Se registró la entrega: tenés hasta {deadline} para reclamar" cuando `markDelivered` da `marked` (07 W-17). La fecha sale de `claimDeadline`.
  - Respeta el límite de Steam: una lectura por SteamID por corrida, con espera entre pedidos.
  - `GET /api/orders/[pda]/cs2` devuelve `lastSnapshot`.
- **Verificación:** `pnpm test`. Casos: entrega detectada, inventario privado, ítem que vuelve al vendedor, Steam con 429, orden ya marcada.
- **Commit:** `feat(server): track cs2 deliveries through inventory snapshots`

## B-19 · Aviso "Tu oferta está lista"

- **Depende de:** B-16
- **Archivos:** `web/lib/server/mail-templates.ts` (+ test), `web/lib/server/cs2-delivery.ts`.
- **Aceptación:**
  - En una orden CS2, `OrderShipped` le manda al comprador "El vendedor te mandó la oferta en Steam: aceptala" en lugar de "despachó". Incluye el link a `https://steamcommunity.com/my/tradeoffers/`, el nombre y SteamID del vendedor a verificar, la advertencia sobre bots impostores ("aceptá solo si viene de este perfil") y el plazo de 48 h.
  - Recordatorio a las 24 h si el snapshot muestra el ítem todavía en el vendedor.
  - `MailContext` suma lo que haga falta (`category`, `sellerSteamId64`, `acceptBy`) sin romper los mails de producto físico.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(server): tell the buyer their steam offer is waiting`
- **Nota:** sin dominio verificado en Resend, los mails solo llegan al inbox del dueño. El aviso que vale para la demo es el de la página de la orden (W-14 de Dev 4).

## B-18 · Evidencia en el panel del árbitro

- **Depende de:** B-17
- **Archivos:** `web/lib/server/disputes.ts` (+ test), `web/app/api/admin/disputes/`.
- **Aceptación:** la disputa de una orden CS2 trae:
  - el ítem del listing (`Cs2Item`) y el `tradeOfferId`;
  - los dos SteamID con link al perfil (`https://steamcommunity.com/profiles/{id}`) y al inventario;
  - la línea de tiempo de snapshots, ordenada, con la lectura de cada uno según las reglas de 06 §5.5 ("a favor del vendedor", "a favor del comprador", "no cuenta").
  
  Las órdenes físicas no cambian.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(api): include inventory evidence in cs2 disputes`

La lectura de los snapshots es una **ayuda** para el árbitro, no una decisión automática (06 §7).
