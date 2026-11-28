# 07 — Plazo de reclamo desde la entrega

Hoy la ventana de reclamo corre desde `mark_shipped`, porque el programa no sabe cuándo llegó lo comprado. Este spec agrega una **fecha de entrega on-chain**, la registra una llave del backend (el *oráculo de entrega*) y la ventana pasa a correr desde ahí. Sirve para las dos categorías: el paquete (correo) y el skin de CS2 (inventario de Steam, ver [`06-cs2.md`](06-cs2.md)).

Estado: **propuesta**, a implementar junto con `06-cs2.md` **en devnet**. Mainnet es el último paso de todo ([`docs/mainnet-checklist.md`](../docs/mainnet-checklist.md)). Antes de empezar hay que cerrar las [preguntas abiertas](#9-preguntas-abiertas).

---

## 1. Problema

| Categoría | Qué pasa hoy | Consecuencia |
| --- | --- | --- |
| Producto físico | Ventana de 7 días desde el despacho | Un envío rápido hace esperar de más al vendedor; uno lento deja al comprador sin tiempo para revisar |
| Skin de CS2 | Ventana de 10 días desde la oferta | Si el comprador acepta tarde, el vendedor puede revertir el trade después de que se liberó el pago |

## 2. Principios

1. **El oráculo solo anota una fecha.** No mueve plata, no elige destinos y no resuelve disputas. Los destinos siguen atados a buyer, seller y tesorería como hoy.
2. **El comprador siempre tiene la ventana completa después de la entrega.** La entrega nunca acorta lo que le queda para revisar.
3. **Si nadie informa la entrega, rige un plazo de respaldo** desde el despacho, igual que hoy.
4. **El daño de una llave comprometida está acotado** (§6).
5. **El contrato sigue sin conocer categorías.** Los plazos llegan por orden, dentro de límites.

## 3. Reglas del programa

### 3.1 Plazos por orden

| Campo (`Order`) | Qué es | Producto físico | Skin de CS2 |
| --- | --- | --- | --- |
| `ship_deadline_secs` | Plazo para marcar "Enviado" desde el pago | 5 días | 48 h |
| `claim_window_secs` | **Respaldo:** ventana desde el despacho si no se informa la entrega | 7 días | 10 días |
| `delivery_window_secs` (nuevo) | Ventana desde la entrega informada | 3 días | 8 días (7 de Steam + 1 de margen) |
| `delivered_at` (nuevo) | Fecha de entrega; `0` = no informada | — | — |

### 3.2 Fecha límite de reclamo

```
fallback = shipped_at + claim_window_secs
deadline = delivered_at > 0 ? delivered_at + delivery_window_secs : fallback
```

- `release` exige `now > deadline`; `open_dispute` exige `now <= deadline`. Una sola función compartida (`claim_deadline(order)`) para que nunca valgan las dos en el mismo segundo.
- `delivered_at` solo se puede anotar mientras `now <= fallback`. Así la fecha límite nunca pasa de `fallback + delivery_window_secs`.

Ejemplos (producto físico):

| Llegada | Fecha límite | Antes (7 días fijos) |
| --- | --- | --- |
| Día 1 | Día 4: el vendedor cobra 3 días antes | Día 7 |
| Día 6 | Día 9: el comprador tiene 3 días para revisar | Día 7 (le quedaba 1) |
| Nunca informada | Día 7 | Día 7 |

Ejemplos (CS2; la detección diaria llega hasta 24 h después de la aceptación):

| Aceptación | Detección | Fecha límite | Fin de la Trade Protection |
| --- | --- | --- | --- |
| Día 1 | Día 2 | Día 10 | Día 8 |
| Día 4 (tarde) | Día 5 | Día 13 | Día 11: **ahora queda cubierto** |
| Nunca detectada | — | Día 10 | — |

### 3.3 `mark_delivered()` (instrucción nueva)

- **Firmante:** `config.delivery_oracle`. Paga el fee payer, como las demás.
- **Estado:** `Shipped`. No cambia el estado.
- **Condiciones:** `delivered_at == 0` (se anota una sola vez) y `now <= shipped_at + claim_window_secs`.
- **Efecto:** `delivered_at = now`, con el reloj del programa. No recibe la fecha por argumento, así no se puede antedatar.
- **Evento:** `OrderDelivered { order, delivered_at }`.

Usar `now` y no la hora real de entrega favorece al comprador: la detección siempre llega después, así que su ventana empieza un poco más tarde.

### 3.4 `create_order`

Recibe tres argumentos opcionales; `None` = el valor de Config:

- `MIN_SHIP_DEADLINE_SECS (86_400) ≤ ship_deadline_secs ≤ config.ship_deadline_secs`.
- `config.claim_window_secs ≤ claim_window_secs ≤ MAX_CLAIM_WINDOW_SECS (2_592_000)`.
- `config.delivery_window_secs ≤ delivery_window_secs ≤ MAX_CLAIM_WINDOW_SECS`.

Un vendedor puede alargar las ventanas del comprador, nunca acortarlas por debajo de Config. La página de pago muestra los plazos **leídos de la orden on-chain**, no del listing, y no deja pagar un link CS2 con `delivery_window_secs` menor a 8 días.

### 3.5 Config

Campos nuevos: `delivery_oracle: Pubkey` y `delivery_window_secs: i64` (default 3 días). `update_config` los puede cambiar; `admin` y `allowed_mint` siguen fijos.

### 3.6 Migración de cuentas

- **Config:** instrucción `migrate_config` (solo admin) que hace `realloc` de la cuenta al tamaño nuevo y carga los dos campos. Se ejecuta una vez.
- **Order:** crece 16 bytes. Las órdenes viejas no se pueden leer con el layout nuevo, ni siquiera para cerrarlas. En devnet: **antes del upgrade**, llevar todas las órdenes abiertas a un estado final (`release`, `refund_unshipped` o disputa resuelta) y cerrarlas con `close_order`. Para mainnet no aplica: se lanza con el layout nuevo.

## 4. Detección de la entrega (backend)

### 4.1 Skin de CS2

En el seguimiento de `06-cs2.md` (B-17): la primera vez que el snapshot del comprador da `present` y el del vendedor `absent`, el backend firma `mark_delivered`. Si el inventario del comprador está privado o Steam falla, no se anota y rige el respaldo de 10 días.

### 4.2 Producto físico

Un adaptador por correo consulta el seguimiento de las órdenes `Shipped` en el cron diario. Con el estado "entregado", el backend firma `mark_delivered`. El correo `otro`, o uno sin API, nunca informa: rige el respaldo de 7 días, como hoy.

La disponibilidad de las APIs de Andreani, OCA y Correo Argentino **no está verificada** (§9). Si ninguna es usable, esta parte espera y el programa queda listo igual.

### 4.3 El oráculo

- Llave nueva, solo para esto: no es el fee payer ni el árbitro. Vive como variable de entorno del backend (`DELIVERY_ORACLE_SECRET`).
- Se carga en Vercel como los demás secretos: lo corre el dueño con `!`.
- `web/lib/server/delivery-oracle.ts` es el único módulo que la usa, y solo arma `mark_delivered`.
- Para mainnet: evaluar guardarla en un servicio de firma (KMS) en lugar de una variable de entorno.

## 5. UI

| Momento | Comprador ve | Vendedor ve |
| --- | --- | --- |
| Enviado, sin entrega informada | "Si el correo no informa la entrega, el plazo para reclamar vence el {fallback}. Si la informa, tenés {delivery_window} desde la entrega" | "Si el correo no informa la entrega, cobrás el {fallback}. Si la informa, cobrás a los {delivery_window} de la entrega, o antes si el comprador confirma" |
| Entrega informada | "Registramos la entrega el {fecha}. Tenés hasta el {deadline} para reclamar" | "Registramos la entrega el {fecha}. Cobrás el {deadline}, o antes si el comprador confirma" |
| CS2, aceptación detectada | "En protección hasta el {deadline}" | "Cobrás el {deadline}" |

No se le promete al vendedor que cobra antes si se informa la entrega: una entrega informada tarde en la ventana de respaldo corre la fecha más allá de `fallback` (§3.2). `{fecha}` es cuando el backend registró la entrega (`delivered_at`), que puede llegar hasta un día después de la real: por eso "Registramos" y no "Entregado".

Las fechas salen siempre de `claim_deadline(order)` replicada en `web/lib/deadlines.ts` con los mismos tests que el programa.

## 6. Qué puede hacer alguien con la llave del oráculo

| Ataque | Efecto | Límite |
| --- | --- | --- |
| Marcar entregado apenas se despacha | Acorta la ventana del comprador | Le quedan igual `delivery_window_secs` desde ese momento (3 días físico, 8 CS2) y puede reclamar |
| Marcar entregado justo antes del respaldo | Demora el cobro del vendedor | Como máximo `delivery_window_secs` más que hoy |
| Robar o desviar fondos | No puede | El oráculo no firma ninguna transferencia |

Se rota con `update_config` (cambiar `delivery_oracle`) si se sospecha una filtración.

## 7. Tareas

Mismas reglas que [`04-tareas.md`](04-tareas.md). Estas tareas **reemplazan a P-11 de `06-cs2.md`** y amplían C-03 y B-17.

### P-11 · Plazos por orden en `create_order`
- **Depende de:** P-12
- **Archivos:** `programs/vaultix_escrow/src/{constants.rs,state.rs,instructions/create_order.rs,lib.rs}`, `programs/vaultix_escrow/tests/create_close.rs`, `specs/02-backend.md`.
- **Aceptación:** tres args opcionales según §3.4; `Order` gana `delivery_window_secs` y `delivered_at = 0`. Tests: `None` = Config; valores CS2 OK; cada límite violado falla con `InvalidDeadline`.
- **Verificación:** CI `program.yml`.
- **Commit:** `feat(program): accept per-order deadlines within config bounds`

### P-12 · Config v2: oráculo y ventana de entrega
- **Depende de:** —
- **Archivos:** `programs/vaultix_escrow/src/{state.rs,instructions/initialize_config.rs,instructions/update_config.rs,instructions/migrate_config.rs,instructions/mod.rs,lib.rs}`, `programs/vaultix_escrow/tests/config.rs`.
- **Aceptación:** `delivery_oracle` y `delivery_window_secs` en `Config` y `ConfigArgs`; `migrate_config` (solo admin, una vez) hace `realloc` y carga los campos. Tests: migrar una Config del tamaño viejo, segunda migración falla, no-admin falla, ventana ≤ 0 falla.
- **Verificación:** CI `program.yml`.
- **Commit:** `feat(program): add the delivery oracle to config with a migration`

### P-13 · `mark_delivered` y fecha límite desde la entrega
- **Depende de:** P-11, P-12
- **Archivos:** `programs/vaultix_escrow/src/instructions/{mark_delivered.rs,release.rs,open_dispute.rs,shared/}`, `events.rs`, `errors.rs`, `programs/vaultix_escrow/tests/delivery.rs`, `specs/02-backend.md`.
- **Aceptación:** §3.2 y §3.3. Tests: solo el oráculo; solo en `Shipped`; una sola vez; falla después del respaldo; `release` y `open_dispute` usan la misma fecha límite con y sin entrega; los ejemplos de §3.2 como tests; la tabla de transiciones inválidas suma `mark_delivered`.
- **Verificación:** CI `program.yml`.
- **Commit:** `feat(program): start the claim window from an oracle-reported delivery`

### C-03 · Contrato TS (ampliada)
- **Depende de:** P-13
- **Archivos:** los de `06-cs2.md` C-03 + `web/lib/deadlines.ts` (+ test).
- **Aceptación:** además de lo de 06: `OrderAccount` con los campos nuevos, `OrderDelivered` en eventos, `claim_deadline` replicada con los ejemplos de §3.2 como tests; `mark_delivered` **no** está en `SPONSORED_INSTRUCTIONS` para usuarios (lo firma solo el backend).
- **Verificación:** `cd web && pnpm typecheck && pnpm test`.
- **Commit:** `feat(web): mirror delivery-based claim deadlines`

### B-21 · Firmante del oráculo
- **Depende de:** C-03
- **Archivos:** `web/lib/server/delivery-oracle.ts` (+ test), `web/lib/server/env.ts`, `web/.env.example`.
- **Aceptación:** `markDelivered(orderPda)` arma y envía la transacción firmada por el oráculo con el fee payer; no hace nada si `delivered_at > 0`; registra el resultado. Ninguna ruta pública la expone.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(server): sign delivery marks with a dedicated oracle key`

### B-22 · Seguimiento de correos (investigación + adaptadores)
- **Depende de:** B-21
- **Archivos:** `web/lib/server/carriers/` (+ tests con fixtures), `web/app/api/cron/crank/route.ts`.
- **Aceptación:** primero, un informe corto en el PR: qué correos tienen API usable, qué piden (cuenta comercial, contrato) y qué devuelven. Después, un adaptador por cada correo usable que detecte "entregado" y llame a `markDelivered`. Sin API usable: la tarea cierra solo con el informe.
- **Verificación:** `pnpm test`.
- **Commit:** `feat(server): detect deliveries from carrier tracking`

### B-17 · Seguimiento de entrega CS2 (ampliada)
- **Depende de:** B-16, B-21
- **Aceptación:** además de lo de 06: llama a `markDelivered` según §4.1.

### W-17 · Plazos desde la entrega en la UI
- **Depende de:** C-03
- **Archivos:** `web/lib/order-status.ts`, `web/lib/next-step.ts`, `web/components/order/`, `web/app/orders/`, `web/lib/server/mail-templates.ts`.
- **Aceptación:** textos de §5 para las dos categorías; mail al comprador "Se registró la entrega: tenés hasta {deadline} para reclamar"; las reglas antes de pagar explican el plazo de respaldo. Desktop y mobile.
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): show claim deadlines from the reported delivery`

### X-06 · Migración en devnet
- **Depende de:** P-11, P-12, P-13, C-03, B-21
- **Archivos:** `scripts/` (cerrar órdenes, migrar Config, cargar el oráculo).
- **Aceptación:** todas las órdenes devnet en estado final y cerradas; upgrade desde el artefacto de CI; `migrate_config` con la llave nueva del oráculo; una orden de prueba con entrega anotada y `release` en la fecha nueva.
- **Verificación:** manual, con las transacciones anotadas.
- **Commit:** `chore: migrate devnet to delivery-based deadlines`

## 8. Fuera de alcance

- Que el comprador anote la entrega él mismo: ya puede confirmar la recepción, que libera el pago.
- Varios oráculos o firmas múltiples.
- Corregir una entrega ya anotada.

## 9. Preguntas abiertas

1. **APIs de correos:** ¿Andreani, OCA y Correo Argentino tienen API de seguimiento usable sin contrato comercial? Si no, ¿un agregador de seguimiento cubre los correos argentinos? Sin verificar.
2. **Frecuencia del cron:** Vercel Hobby corre crons una vez por día. Alcanza (la demora solo alarga la ventana del comprador), pero el vendedor cobra hasta un día más tarde. ¿Vale la pena otro scheduler?
3. **Respaldo físico de 7 días:** con la regla de §3.2 un envío lento puede llevar el cobro hasta el día 10. ¿Está bien, o se acorta la ventana de entrega?
4. **Llave del oráculo en mainnet:** ¿variable de entorno o servicio de firma?
