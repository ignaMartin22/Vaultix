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

## Pendientes (28/11/2026)

### Qué cambió en `main` desde que empezaste

- **B-21 está mergeado (#14).** `markDelivered` en `web/lib/server/delivery-oracle.ts` ya es la implementación real, no el stub. Puede devolver:
  - `{ status: "marked", signature }`
  - `{ status: "already" }`
  - `{ status: "skipped", reason: "not_shipped" | "past_fallback" | "mock" | "not_configured" }`

  `not_configured` es nuevo. Lo devuelve cuando falta `DELIVERY_ORACLE_SECRET` o cuando la Config on-chain no tiene oráculo. Nunca tira error por eso.
- **`CLOCK_MARGIN_SECS` se mudó a `web/lib/deadlines.ts`.** `crank.ts` la sigue reexportando, pero importala desde `deadlines.ts`. Así el crank puede llamar al oráculo sin que los archivos se importen en círculo.
- **Devnet no se migra para el hackatón.** El programa desplegado es el viejo: no tiene `mark_delivered` y la Config no tiene oráculo. En devnet, `markDelivered` siempre devuelve `skipped / not_configured`. Todo lo tuyo tiene que funcionar igual en ese estado, sin fallar y sin gastar cuotas.

### B-22 · PR #15: para mergear

1. **Rebase sobre `main` (bloqueante).** Agregá `"not_configured"` al union `reason` de `CarrierOrderOutcome`. Sin eso, `reason: marked.reason` no compila con B-21. Sumá un test.
2. **No consultar 17TRACK si el oráculo no puede firmar.** Al principio de `runCarrierTracking`, si falta `DELIVERY_ORACLE_SECRET` o si `readConfig()` da `deliveryOracle` igual a `PublicKey.default`, devolvé `{ skipped: true, reason: "oracle_not_configured" }` sin llamar a 17TRACK. Cada número nuevo registrado consume 1 de los 100 gratis del mes.
3. **Timeout en las llamadas a 17TRACK.** En `post()` de `track17.ts`, `fetch` con `signal: AbortSignal.timeout(10_000)`, y un test de timeout que termine como `error` de esa orden. Si 17TRACK se cuelga, el cron entero llega al límite de 300 s de Vercel y no corren los releases ni los refunds.
4. **Menor:** preferí `time_utc` sobre `time_iso`, porque `time_iso` sin zona se toma como UTC. Dejá un comentario.

Verificación: `pnpm typecheck` y `pnpm test` en verde **después del rebase**. El CI actual del PR está en verde porque corre contra un `main` viejo.

### B-17, B-19 y B-18: qué los bloquea

| Tarea | Bloqueada por | Podés avanzar con |
| --- | --- | --- |
| B-17 · Seguimiento de entrega CS2 | B-16 (Dev 2) y el acceso a inventarios de Steam (B-14). Steam le devuelve 429 a Vercel; Dev 2 está probando la Steam Web API con key en el #9 | `createCs2Tracker` con deps inyectadas y fixtures; `markDelivered` real devolviendo `not_configured` |
| B-19 · Aviso "Tu oferta está lista" | B-16 (Dev 2) | Los templates de mail en `mail-templates.ts` y sus tests. Resend solo entrega al inbox del dueño: para la demo vale el aviso en la página de la orden (W-14) |
| B-18 · Evidencia en el panel del árbitro | B-17 | Nada hasta que haya snapshots |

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
