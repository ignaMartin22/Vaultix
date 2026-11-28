# Devpack — Categoría CS2 y plazos desde la entrega

Reparto del trabajo de [`specs/06-cs2.md`](../specs/06-cs2.md) (skins de CS2) y [`specs/07-entrega.md`](../specs/07-entrega.md) (oráculo de entrega) entre **cuatro devs**. Las specs son la fuente de verdad: el devpack dice **quién hace qué, en qué orden y qué interfaces se pasan entre sí**. Si algo acá contradice a una spec, gana la spec.

Todo se construye y se prueba **en devnet**. Mainnet es el último paso ([`mainnet-checklist.md`](mainnet-checklist.md)).

## Qué estamos construyendo

Vaultix suma una segunda categoría, **"Skin de CS2"**. El vendedor elige un ítem de su inventario público de Steam. El comprador paga en USDC al escrow y el vendedor manda la trade offer. El backend sigue los inventarios con snapshots y anota on-chain la fecha de entrega. La ventana de reclamo corre desde esa entrega: 8 días, o sea los 7 de la Trade Protection de Valve más 1. Si la entrega no se detecta, hay un respaldo de 10 días desde el despacho.

El escrow, los pagos, las disputas y la comisión no cambian. El contrato no conoce categorías: solo recibe plazos por orden, dentro de límites.

## Documento de cada dev

| Dev | Documento | Foco | Tareas |
| --- | --- | --- | --- |
| **Dev 1** · líder (parte crítica) | [Contrato, plazos y oráculo](devpack/dev-1-contrato-y-oraculo.md) | Programa Anchor, contrato TS, llave del oráculo, migración devnet | T-00, P-12, P-11, P-13, C-03, B-21, X-06 |
| **Dev 2** | [Steam y listings CS2](devpack/dev-2-steam-y-listings.md) | Supabase, OpenID, inventario, trade URL, APIs de alta y de orden | B0, B-12, B-14, B-13, B-16, B-15 |
| **Dev 3** | [Seguimiento, evidencia y avisos](devpack/dev-3-seguimiento-y-avisos.md) | Cron de snapshots, `markDelivered`, mails, panel del árbitro, correos | B-22, B-17, B-19, B-18 |
| **Dev 4** | [Pantallas](devpack/dev-4-pantallas.md) | `/sell`, link de pago, seguimiento de la orden, plazos, guía de carga | W-11, W-15, W-12, W-13, W-14, W-17 |
| **Todos** | — | Prueba real de punta a punta | X-05 |

**Por qué este reparto:** Dev 1 tiene lo que puede romper plata o bloquear a todos: el programa, la migración de cuentas y la llave del oráculo. Los demás trabajan en TypeScript y no tocan el programa. Cada uno puede arrancar el día 1 sin esperar a nadie (ver la Fase 0).

## Fases

| Fase | Dev 1 | Dev 2 | Dev 3 | Dev 4 |
| --- | --- | --- | --- | --- |
| **0 · Día 1** | **T-00** interfaces compartidas | **B0** probar Steam desde Vercel | **B-22** informe de correos | **W-11** categoría, **W-15** guía de carga |
| **1** | P-12 → P-11 → P-13 (CI) | B-12 → B-14 → B-13 | B-17 contra fixtures y mock | W-12 / W-13 contra el mock |
| **2** | C-03 → B-21 | B-16 → B-15 | B-17 real → B-19 → B-18 | W-14 → W-17 |
| **3** | X-06 migración devnet | soporte a X-05 | soporte a X-05 | revisión visual |
| **4** | **X-05 todos juntos** | | | |

## T-00 · Interfaces compartidas (lo primero que se mergea)

Dev 1 abre un PR el día 1 **solo con tipos, constantes y mocks**, sin lógica on-chain. Lo revisan los otros tres. Con eso mergeado, nadie espera el programa para escribir código: todos trabajan contra el mock (`NEXT_PUBLIC_USE_MOCK`) y cambian al cliente real cuando llega C-03. El detalle está en el [documento de Dev 1](devpack/dev-1-contrato-y-oraculo.md#t-00--interfaces-compartidas).

## Mapa de interfaces

Lo que cada uno provee y quién lo usa. Las firmas exactas están en el documento de quien lo provee.

| Interfaz | Provee | Usa |
| --- | --- | --- |
| `CreateOrderArgs` con los 3 plazos opcionales, `OrderAccount.deliveredAt` / `deliveryWindowSecs`, `OrderDeliveredEvent` | Dev 1 (T-00, C-03) | Dev 2 (B-15), Dev 3 (B-17), Dev 4 (W-13, W-14, W-17) |
| `claimDeadline()` / `claimFallback()` en `web/lib/deadlines.ts` | Dev 1 (T-00, C-03) | Dev 3, Dev 4: **todas** las fechas salen de acá |
| `CS2_DEADLINES`, `CS2_MIN_AMOUNT`, tipos `Cs2Item`, `SnapshotStatus` en `web/lib/cs2.ts` | Dev 1 (T-00) | Dev 2, 3 y 4 |
| `markDelivered(orderPda)` | Dev 1 (B-21) | Dev 3 (B-17) |
| `readInventory()`, `matchItem()`, `parseTradeUrl()` | Dev 2 (B-14) | Dev 3 (B-17), Dev 4 (W-13, validación en el cliente) |
| `GET /api/steam/login`, `GET /api/me` con `steamId64` | Dev 2 (B-13) | Dev 4 (W-12, W-13) |
| `GET /api/steam/inventory` | Dev 2 (B-14) | Dev 4 (W-12) |
| `POST /api/listings` con `category: "cs2"` | Dev 2 (B-15) | Dev 4 (W-12) |
| `PUT /api/orders/[pda]/trade-url`, `PUT /api/orders/[pda]/trade-offer`, `GET /api/orders/[pda]/cs2` | Dev 2 (B-16) | Dev 4 (W-13, W-14), Dev 3 (suma `lastSnapshot`) |
| Tabla `inventory_snapshots` | Dev 2 (B-12) | Dev 3 (escribe), Dev 3 (B-18 lee) |
| Mails CS2 y "se registró la entrega" | Dev 3 (B-17, B-19) | Dev 4 (W-17 solo pone los textos de la UI) |

## Constantes CS2

| Parámetro | Producto físico | Skin de CS2 |
| --- | --- | --- |
| `ship_deadline_secs` | 5 días | 48 h (`172_800`) |
| `claim_window_secs` (respaldo desde el despacho) | 7 días | 10 días (`864_000`) |
| `delivery_window_secs` (desde la entrega) | 3 días | 8 días (`691_200`) |
| Plazo para aceptar la oferta (regla de la app) | — | 48 h desde "Enviado" |
| Monto mínimo (app) | — | 10 USDC (`10_000_000` unidades) |
| `listing_hash` | `v: 1` sin cambios | `v: 2` (06 §5.3) |

## Reglas para todos

- Mismas reglas que [`specs/04-tareas.md`](../specs/04-tareas.md): **una rama y un PR por tarea**, desde `docs/cs2-delivery-specs` mientras las specs no estén en `main`. El commit es el que dice la tarea. La verificación tiene que estar en verde antes de pedir revisión.
- **Builds del programa solo en CI** (`.github/workflows/program.yml`). La web: `cd web && pnpm lint && pnpm typecheck && pnpm test` (CI `web.yml`).
- **Pantallas:** leer [`design.md`](../design.md) antes de tocar UI. Desktop y mobile, accesible por teclado.
- **Steam, solo lectura:** nunca pedir la Steam Web API key ni la sesión del usuario. Solo SteamID por OpenID, trade URL e inventario público (06 §2).
- **El oráculo solo anota una fecha.** Ninguna ruta pública lo expone y nunca firma transferencias (07 §2, §6).
- **No inventar estados.** "Ofertado en Steam" y "En protección" son `Shipped` con otro texto (06 §2.4).
- **Secretos** (`DELIVERY_ORACLE_SECRET` y cualquier otro): los carga Dev 1 en Vercel. No se comparten por chat ni se commitean.
- Toda interfaz del mapa que cambie se avisa **antes** de mergear y se actualiza el documento de quien la provee.
- Lo que no se pudo verificar se dice en el PR.

## Decisiones tomadas para esta etapa

Para no frenar el trabajo, las preguntas abiertas de las specs quedan así hasta que Dev 1 diga otra cosa:

| Pregunta | Decisión para esta etapa |
| --- | --- |
| Tope por orden (06 §8.1) | `max_order_amount` sigue en 500 USDC. X-05 usa un ítem barato |
| Float y pattern (06 §8.2) | Fuera. La coincidencia es `market_hash_name` + stickers + name tag |
| Steam desde Vercel (06 §8.3) | Lo prueba Dev 2 en B0. Si falla, se frena B-14 y decide Dev 1 |
| Quién paga la comisión (06 §8.4) | El vendedor, como hoy. El contrato no cambia |
| Términos de Valve (06 §8.5) | Solo compraventa P2P. Nada de apuestas ni sorteos |
| Dominio para Resend (06 §8.7) | Sin dominio, los mails solo llegan al inbox del dueño. El aviso que vale es el de la página de la orden (W-14) |
| Swap con Jupiter (06 §8.8) | Fuera de esta etapa (B-20, W-16) |
| APIs de correos (07 §9.1) | Lo investiga Dev 3 en B-22. Sin API usable, la tarea cierra con el informe |
| Frecuencia del cron (07 §9.2) | Una vez por día (Vercel Hobby). Alcanza para devnet |
| Respaldo físico de 7 días (07 §9.3) | Se mantiene |
| Llave del oráculo en mainnet (07 §9.4) | Variable de entorno en devnet. KMS se evalúa antes de mainnet |

## Fuera de esta etapa

- **B-20** (cotización con otros tokens) y **W-16** (pagar con USDT o SOL): Jupiter funciona solo en mainnet (06 §5.6).
- Liberación o reembolso automático según Steam, extensión de navegador, otros juegos (06 §7). Varios oráculos o corregir una entrega ya anotada (07 §8).
