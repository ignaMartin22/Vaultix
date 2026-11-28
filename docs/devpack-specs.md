# Devpack — Categoría CS2 y plazos desde la entrega

Reparto del trabajo de [`specs/06-cs2.md`](../specs/06-cs2.md) (skins de CS2) y [`specs/07-entrega.md`](../specs/07-entrega.md) (oráculo de entrega) entre **dos personas**. Las specs son la fuente de verdad: este documento solo dice **quién hace qué, en qué orden y dónde se cruzan**. Si algo acá contradice a una spec, gana la spec.

Todo se construye y se prueba **en devnet**. Mainnet es el último paso ([`mainnet-checklist.md`](mainnet-checklist.md)).

---

## 1. Resumen en una línea

Vaultix suma una segunda categoría, **"Skin de CS2"**: el vendedor elige un ítem de su inventario público de Steam, el comprador paga en USDC al escrow, el vendedor manda la trade offer, el backend sigue los inventarios con snapshots y anota on-chain la fecha de entrega. La ventana de reclamo corre desde esa entrega (8 días: 7 de Trade Protection de Valve + 1), con respaldo de 10 días desde el despacho.

El escrow, los pagos, las disputas y la comisión no cambian. El contrato no conoce categorías: solo recibe plazos por orden dentro de límites.

## 2. Reparto

| | **Dev A — Contrato, plazos y oráculo** | **Dev B — Steam y flujo CS2** |
| --- | --- | --- |
| Foco | Programa Anchor, contrato TS, llave del oráculo, UI de plazos, migración devnet | Supabase, Steam (OpenID, inventario, trade URL), API de listings/órdenes CS2, pantallas CS2 |
| Stack | Rust/Anchor (build en CI), TypeScript | TypeScript / Next.js, Supabase |
| Tareas | P-12, P-11, P-13, C-03, B-21, W-11, W-15, W-17, X-06, B-22 (opcional) | B-12, B-14, B-13, B-16, B-15, B-17, B-19, B-18, W-12, W-13, W-14 |
| En conjunto | X-05 (prueba de punta a punta) | X-05 |

Por qué así: A tiene el trabajo on-chain (el más delicado y lento, cada build va por CI) y no depende de nada de B. B tiene todo lo que es Steam y app, y depende de A en solo **tres puntos** (§4). Para que B no se quede esperando, A arranca por el contrato y B por la base de datos y Steam, que no dependen de nadie.

## 3. Orden de trabajo

### Dev A — Contrato, plazos y oráculo

| # | Tarea | Depende de | Qué entrega | Spec |
| --- | --- | --- | --- | --- |
| A1 | **P-12** · Config v2: oráculo y ventana de entrega | — | `delivery_oracle`, `delivery_window_secs` en Config + `migrate_config` | 07 §3.5, §3.6, §7 |
| A2 | **P-11** · Plazos por orden en `create_order` | P-12 | 3 args opcionales con límites; `Order` + `delivery_window_secs`, `delivered_at` | 07 §3.4, §7 |
| A3 | **P-13** · `mark_delivered` + `claim_deadline` | P-11, P-12 | Instrucción del oráculo; `release`/`open_dispute` con la misma fecha límite | 07 §3.2, §3.3, §7 |
| A4 | **C-03** · Contrato TS con plazos por orden (ampliada) | P-13 | `buildCreateOrderTx` con plazos, mock, `sponsor-validate`, IDL, `web/lib/deadlines.ts` | 06 §6, 07 §7 |
| A5 | **B-21** · Firmante del oráculo | C-03 | `markDelivered(orderPda)` en `web/lib/server/delivery-oracle.ts` | 07 §4.3, §7 |
| A6 | **W-11** · Elegir categoría al crear un link | — | Paso "Producto" / "Skin de CS2" en `/sell` | 06 §6 |
| A7 | **W-17** · Plazos desde la entrega en la UI | C-03 | Textos de 07 §5 + mail "se registró la entrega" | 07 §5, §7 |
| A8 | **W-15** · Guía de carga para quien ya tiene cripto | — | Camino "Ya tengo cripto" en landing y `TopUpSheet` | 06 §6 |
| A9 | **X-06** · Migración en devnet | P-11..P-13, C-03, B-21 | Órdenes viejas cerradas, upgrade, `migrate_config`, orden de prueba | 07 §3.6, §7 |
| A10 | **B-22** · Seguimiento de correos (opcional) | B-21 | Informe de APIs de Andreani/OCA/Correo Argentino; adaptadores si hay | 07 §4.2, §9 |

W-11 y W-15 no dependen de nada: sirven para avanzar mientras CI compila el programa.

### Dev B — Steam y flujo CS2

| # | Tarea | Depende de | Qué entrega | Spec |
| --- | --- | --- | --- | --- |
| B0 | **Probar Steam desde Vercel** (pregunta abierta 06 §8.3) | — | Confirmar que `steamcommunity.com/inventory/...` responde desde Vercel; si no, avisar antes de seguir | 06 §8 |
| B1 | **B-12** · Migración CS2 (`0002_cs2.sql`) | — | Columnas, `inventory_snapshots`, RLS | 06 §5.2 |
| B2 | **B-14** · Lector de inventario y trade URL | — | `steam-inventory.ts`, `steam-trade-url.ts`, `matchItem` | 06 §5.4 |
| B3 | **B-13** · Login con Steam (OpenID) | B-12 | `/api/steam/login`, `/api/steam/callback`, `steam_id64` en el perfil | 06 §5.4 |
| B4 | **B-16** · Trade URL del comprador y oferta del vendedor | B-12, B-14 | Rutas `trade-url` y `trade-offer`; snapshot `seller` al enviar | 06 §3, §6 |
| B5 | **B-15** · Alta de listing CS2 | B-12, B-13, B-14, **C-03 (A)** | `category: 'cs2'`, `listing_hash` v2, plazos 48 h / 10 días / 8 días | 06 §5.3, §6 |
| B6 | **B-17** · Seguimiento de entrega (ampliada) | B-16, **B-21 (A)** | Snapshots diarios en el cron, mails, llamada a `markDelivered` | 06 §5.5, 07 §4.1 |
| B7 | **B-19** · Aviso "Tu oferta está lista" | B-16 | Mail al comprador + recordatorio a las 24 h | 06 §6 |
| B8 | **B-18** · Evidencia en el panel del árbitro | B-17 | Ítem, SteamIDs y línea de tiempo de snapshots en la disputa | 06 §5.5, §6 |
| B9 | **W-12** · Formulario de venta CS2 | **W-11 (A)**, B-13, B-15 | Vincular Steam, grilla del inventario, precio ≥ 10 USDC, plazos | 06 §6 |
| B10 | **W-13** · Link de pago CS2 | B-13, B-16 | Ítem, perfil del vendedor, reglas, trade URL validado antes de pagar | 06 §6, 07 §3.4 |
| B11 | **W-14** · Seguimiento de una orden CS2 | W-13, B-17 | Oferta lista, cuenta regresiva de 48 h, "En protección" | 06 §6 |

Mientras espera C-03, B puede escribir B-15 contra el **mock** de `web/lib/vaultix/mock.ts` y cambiar al cliente real cuando A lo mergee.

### En conjunto

**X-05** · Upgrade en devnet y prueba de punta a punta (06 §6). Depende de X-06 y de todo lo de B. Hace falta **dos cuentas de Steam** con Mobile Authenticator y un ítem barato. La segunda venta (reversión de trade) deja una cuenta 30 días sin tradear: usar una cuenta descartable.

## 4. Puntos de contacto entre A y B

Son los únicos lugares donde uno espera al otro. Conviene acordar la firma **antes** de escribir el código.

| Qué | Lo hace | Lo usa | Acuerdo mínimo |
| --- | --- | --- | --- |
| `buildCreateOrderTx(..., { shipDeadlineSecs?, claimWindowSecs?, deliveryWindowSecs? })` | A (C-03) | B (B-15) | Nombres de los 3 campos opcionales y que `undefined` = valor de Config |
| `markDelivered(orderPda): Promise<...>` | A (B-21) | B (B-17) | Que sea idempotente (no hace nada si `delivered_at > 0`) y qué devuelve |
| Paso de categoría en `/sell` | A (W-11) | B (W-12) | Cómo se pasa la categoría elegida al formulario (ruta o estado) |
| `claimDeadline(order)` en `web/lib/deadlines.ts` | A (C-03) | B (W-14) | Todas las fechas de la UI salen de acá, nunca del listing |

## 5. Constantes CS2

Para que los dos usen los mismos números (detalle en 06 §4 y 07 §3.1):

| Parámetro | Producto físico | Skin de CS2 |
| --- | --- | --- |
| `ship_deadline_secs` | 5 días | 48 h (`172_800`) |
| `claim_window_secs` (respaldo desde el despacho) | 7 días | 10 días (`864_000`) |
| `delivery_window_secs` (desde la entrega) | 3 días | 8 días (`691_200`) |
| Plazo para aceptar la oferta (app) | — | 48 h desde "Enviado" |
| Monto mínimo (app) | — | 10 USDC |
| `listing_hash` | `v: 1` | `v: 2` (06 §5.3) |

## 6. Reglas para los dos

- Mismas reglas que [`specs/04-tareas.md`](../specs/04-tareas.md): **una rama y un PR por tarea**, el commit que dice la tarea, la verificación de la tarea en verde antes de pedir revisión.
- **Builds del programa en CI** (`.github/workflows/program.yml`), no en la máquina local. La web: `cd web && pnpm lint && pnpm typecheck && pnpm test` (CI `web.yml`).
- **Pantallas:** leer [`design.md`](../design.md) antes de tocar UI; desktop y mobile; accesible por teclado.
- **Steam, solo lectura:** nunca pedir la Steam Web API key ni la sesión del usuario. Solo SteamID por OpenID, trade URL e inventario público (06 §2).
- **El oráculo solo anota una fecha.** Ninguna ruta pública lo expone y nunca firma transferencias (07 §2, §6).
- **No inventar estados.** "Ofertado en Steam" y "En protección" son `Shipped` con otro texto (06 §2.4).
- **Secretos** (`DELIVERY_ORACLE_SECRET` y cualquier otro): los carga el dueño del proyecto en Vercel. No se comparten por chat ni se commitean.
- Lo que no se pudo verificar se dice en el PR.

## 7. Preguntas abiertas y quién las mira

Hay que cerrarlas antes de la tarea que bloquean.

| Pregunta | Bloquea | Quién |
| --- | --- | --- |
| ¿Steam responde desde las IPs de Vercel? (06 §8.3) | B-14 | B (paso B0) |
| ¿Float y pattern vienen en el inventario? (06 §8.2) | Nada: quedan fuera por ahora | B, si sobra tiempo |
| ¿Se sube `max_order_amount`? (06 §8.1) | X-05 con ítems caros | Dueño del proyecto |
| ¿Quién paga la comisión en CS2? (06 §8.4) | Nada: sigue el vendedor | Dueño del proyecto |
| Dominio para Resend (06 §8.7) | Que los mails de B-17/B-19 lleguen a compradores reales | Dueño del proyecto |
| APIs de correos argentinos (07 §9.1) | B-22 | A |
| Llave del oráculo en mainnet (07 §9.4) | Solo mainnet | Dueño del proyecto |

## 8. Fuera de esta etapa

- **B-20** (cotización con otros tokens) y **W-16** (pagar con USDT/SOL): Jupiter es solo mainnet. Quedan como futura mejora (06 §5.6).
- Liberación o reembolso automático según Steam, extensión de navegador, otros juegos (06 §7).
