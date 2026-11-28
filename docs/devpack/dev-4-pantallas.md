# Dev 4 — Pantallas

Todo lo que ven el vendedor y el comprador: elegir la categoría, vender un skin desde el inventario, pagar con un trade URL verificado, seguir la orden durante la Trade Protection y los textos nuevos de plazos. También la guía de carga para quien ya tiene cripto.

Specs: [`06-cs2.md`](../../specs/06-cs2.md) §3, §4 y W-11..W-15. [`07-entrega.md`](../../specs/07-entrega.md) §5 y W-17. Índice: [`devpack-specs.md`](../devpack-specs.md).

**Antes de tocar cualquier pantalla, leé [`design.md`](../../design.md).** Paleta y tipografía de Vaultix, nada de patrones SaaS genéricos. Desktop y mobile, accesible por teclado, revisión visual en cada PR.

## Orden

1. **W-11** · Elegir categoría (día 1, sin dependencias)
2. **W-15** · Guía de carga para quien ya tiene cripto (sin dependencias)
3. **W-12** · Formulario de venta CS2 (contra el mock hasta B-13/B-15)
4. **W-13** · Link de pago CS2
5. **W-14** · Seguimiento de una orden CS2
6. **W-17** · Plazos desde la entrega en la UI

Trabajá con `NEXT_PUBLIC_USE_MOCK` y los tipos de T-00 (Dev 1). Las APIs de Steam las hace Dev 2: si una no está, mockeá la respuesta con la forma de su documento ([Dev 2](dev-2-steam-y-listings.md)) en vez de inventar otra.

## Reglas que no se negocian

- **Todas las fechas salen de `claimDeadline()` / `activeDeadline()`** en `web/lib/deadlines.ts`, leídas de la orden on-chain. Nunca del listing ni de constantes.
- "Ofertado en Steam" y "En protección" son `Shipped` con otro texto. No hay estados nuevos (06 §2.4).
- No prometer lo que el contrato no hace. Vaultix no ve el trade: lo comprueba con el inventario público.

## Demo del hackatón: devnet sigue con el programa viejo

Para el hackatón **no se migra devnet** (X-06 queda para después). El código de los plazos por orden y de `mark_delivered` está en `main` y testeado, pero el programa desplegado en devnet es el anterior. Para las pantallas eso significa:

- **On-chain no hay plazos de CS2.** Toda orden en devnet usa los plazos de la Config: 5 días para enviar y 7 de reclamo desde el despacho. Los de CS2 (48 h, 10 días, 8 días desde la entrega) no se aplican.
- **La entrega nunca se anota.** `deliveredAt` siempre es `0n` y `deliveryWindowSecs` también, porque el decode lee el layout viejo. La ventana corre siempre desde el despacho.
- **Los plazos que se muestran salen de la orden**, con `activeDeadline()` / `claimDeadline()`. Nunca de `CS2_DEADLINES` ni de textos fijos. Así la demo muestra lo que el contrato hace de verdad: 7 días, no 10.
- **Las reglas antes de pagar (W-13) y "En protección" (W-14)** se arman con esos mismos valores. Si `deliveryWindowSecs` es `0n`, no muestres "8 días desde la entrega" ni la cuenta regresiva desde la entrega. Mostrá solo el plazo desde el despacho.
- **La validación de W-13** ("no dejar pagar un link CS2 con `deliveryWindowSecs < 691_200n`", 07 §3.4) bloquearía todos los pagos en devnet. Aplicala solo cuando la Config tenga oráculo (`config.deliveryOracle` distinto de `PublicKey.default`). En devnet, mostrá en su lugar un aviso: "La cobertura de 7 días corre desde el envío. Aceptá la oferta apenas llegue: la Trade Protection de Steam dura 7 días desde que la aceptás".
- **En el mock** (`NEXT_PUBLIC_USE_MOCK`) sí podés probar el flujo completo: plazos de CS2, `mockMarkDelivered` y "En protección". Diseñá para los dos casos.

---

## W-11 · Elegir categoría al crear un link

- **Depende de:** —
- **Archivos:** `web/app/sell/`, `web/components/sell/` (`SellFlow.tsx` + componente nuevo).
- **Aceptación:**
  - Primer paso con dos opciones grandes, "Producto" y "Skin de CS2", accesibles por teclado (radio group).
  - La categoría viaja como `?category=cs2` en `/sell`, así un link directo abre el formulario correcto.
  - "Producto" sigue el flujo actual **sin cambios**. "Skin de CS2" abre el formulario de W-12 (un placeholder hasta entonces).
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): choose the sale category before creating a link`

## W-15 · Guía de carga para quien ya tiene cripto

- **Depende de:** —
- **Archivos:** `web/app/page.tsx`, `web/components/order/TopUpSheet.tsx`.
- **Aceptación:**
  - La sección "Cargá tu cuenta" de la landing tiene dos caminos: "No tengo cripto" (los 4 pasos actuales) y "Ya tengo cripto".
  - "Ya tengo cripto" explica cómo retirar USDC desde un exchange o wallet eligiendo la red Solana, advierte que otra red puede perder los fondos y dice cuánto tarda.
  - El `TopUpSheet` del pago enlaza al camino que corresponde.
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): add a top-up path for people who already hold crypto`

## W-12 · Formulario de venta CS2

- **Depende de:** W-11, B-13 y B-15 (Dev 2)
- **Archivos:** `web/app/sell/`, `web/components/sell/`.
- **Usa:** `GET /api/me` (`steamId64`), `GET /api/steam/login?returnTo=/sell?category=cs2`, `GET /api/steam/inventory`, `POST /api/listings` con `category: "cs2"`, y `buildCreateOrderTx` con los plazos que devuelve la API.
- **Aceptación:**
  - Sin Steam vinculado, un paso claro para vincularlo. `?steam=taken` explica que esa cuenta ya está en otro perfil.
  - Grilla del inventario (imagen, nombre, stickers) con búsqueda. Estados de inventario privado ("hacelo público") y de Steam no disponible ("probá en unos minutos").
  - Precio con mínimo 10 USDC (`CS2_MIN_AMOUNT`).
  - Avisos de inventario público y Mobile Authenticator.
  - Muestra los plazos antes de crear: 48 h para enviar y 10 días de cobertura.
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): sell a cs2 item from the steam inventory`

## W-13 · Link de pago CS2

- **Depende de:** B-13 y B-16 (Dev 2)
- **Archivos:** `web/app/p/[orderId]/`, `web/components/order/` (`PayFlow.tsx`, `Rules.tsx`, componente nuevo para el ítem).
- **Usa:** `GET /api/orders/[pda]/cs2`, `parseTradeUrl` (validación en vivo en el cliente), `PUT /api/orders/[pda]/trade-url`.
- **Aceptación:**
  - Antes de pagar, muestra el ítem, el perfil Steam del vendedor y las reglas: 48 h para enviar, 48 h para aceptar, 10 días de cobertura, inventario público obligatorio y aceptar solo ofertas de ese perfil.
  - Pide vincular Steam y el trade URL, con un link a dónde encontrarlo (`https://steamcommunity.com/my/tradeoffers/privacy`).
  - Valida el trade URL antes de habilitar "Pagar". Muestra `trade_url_mismatch` como "Este trade URL es de otra cuenta de Steam".
  - **No deja pagar** si la orden on-chain tiene `deliveryWindowSecs < 691_200n` (07 §3.4).
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): pay for a cs2 item with a verified trade url`

## W-14 · Seguimiento de una orden CS2

- **Depende de:** W-13, B-17 (Dev 3)
- **Archivos:** `web/lib/order-status.ts`, `web/lib/next-step.ts` (+ tests), `web/app/p/[orderId]/`, `web/app/orders/`, `web/components/order/SellerActions.tsx`, `ShipForm.tsx`.
- **Aceptación:**
  - **Vendedor:** el trade URL del comprador con botón copiar y un campo para el ID de la oferta. Al marcar "Enviado", llama a `PUT .../trade-offer` y usa el `trackingHash` en `mark_shipped`.
  - **Comprador:** con el polling en vivo que ya existe, un aviso destacado "Tu oferta está lista: aceptala en Steam", un botón a sus ofertas de Steam, el perfil del vendedor a verificar y una cuenta regresiva de 48 h para aceptar. Después, "En protección" con cuenta regresiva y el último snapshot.
  - Confirmar la recepción antes de tiempo pide una confirmación que explica el riesgo de reversión.
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): track cs2 orders through steam trade protection`

## W-17 · Plazos desde la entrega en la UI

- **Depende de:** C-03 (Dev 1; con T-00 alcanza para arrancar)
- **Archivos:** `web/lib/order-status.ts`, `web/lib/next-step.ts`, `web/components/order/` (`Deadline.tsx`, `Rules.tsx`), `web/app/orders/`.
- **Aceptación:** los textos de 07 §5 para las dos categorías.

| Momento | Comprador | Vendedor |
| --- | --- | --- |
| Enviado, sin entrega informada | "Si el correo no informa la entrega, el plazo para reclamar vence el {fallback}. Si la informa, tenés {delivery_window} desde la entrega" | "Si el correo no informa la entrega, cobrás el {fallback}. Si la informa, cobrás a los {delivery_window} de la entrega, o antes si el comprador confirma" |
| Entrega informada | "Registramos la entrega el {fecha}. Tenés hasta el {deadline} para reclamar" | "Registramos la entrega el {fecha}. Cobrás el {deadline}, o antes si el comprador confirma" |
| CS2, aceptación detectada | "En protección hasta el {deadline}" | "Cobrás el {deadline}" |

  Las reglas antes de pagar explican el plazo de respaldo. El mail de la entrega lo hace Dev 3 (B-17).
- **Verificación:** `pnpm lint && pnpm typecheck && pnpm test` · revisión visual.
- **Commit:** `feat(web): show claim deadlines from the reported delivery`
