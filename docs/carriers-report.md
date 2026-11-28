# Informe B-22 — APIs de seguimiento de correos argentinos

Relevamiento para **B-22** ([`specs/07-entrega.md`](../specs/07-entrega.md) §4.2, [`docs/devpack/dev-3-seguimiento-y-avisos.md`](devpack/dev-3-seguimiento-y-avisos.md)): qué correos argentinos soportados por Vaultix (`andreani`, `oca`, `correo_argentino`) o qué agregadores tienen API de seguimiento usable, qué requisitos piden y qué devuelven para el estado **"entregado"**.

---

## 1. Resumen ejecutivo

- **Andreani** y **Correo Argentino** no tienen API oficial usable sin cuenta comercial / CUIT / contrato, y sus APIs corporativas están pensadas para envíos propios del titular de la cuenta (no envíos P2P despachados por terceros).
- **OCA** sí tiene un endpoint oficial público y sin autenticación (`Tracking_Pieza` / `Tracking_Pieza_ConIdEstado` sobre HTTPS), verificado en vivo (`HTTP 200`).
- **17TRACK (API v2.2 / v2.4)** cubre **los 3 correos** (`andreani`, `oca`, `correo_argentino`) sin contrato comercial, ofrece **100 envíos gratis por mes** y unifica la respuesta en JSON (`latest_status.status === "Delivered"`).

---

## 2. APIs directas de los correos

| Correo | Endpoint / Protocolo | Requisitos y costo | Estado para "Entregado" | ¿Usable para Vaultix P2P? |
| --- | --- | --- | --- | --- |
| **OCA** | `https://webservice.oca.com.ar/ePak_tracking/Oep_TrackEPak.asmx/Tracking_Pieza` (y `Tracking_Pieza_ConIdEstado`). HTTP POST `application/x-www-form-urlencoded` o SOAP/XML. | **Sin credenciales para tracking.** La cuenta corriente corporativa solo se exige para crear envíos o cotizar con operativa. Para trackear alcanza con `Pieza=<tracking>&NroDocumentoCliente=&CUIT=`. Verificado en vivo (`HTTPS 200`). | XML (DataSet) con `Estado` / `EstadoWebOCA` = `"Entregado"` (`CodigoEstadoWebOCA: 9`, `CodigoEstadoMotivoUnificadoOCA: 99`). | **Sí**, directo y sin costo, aunque en XML/SOAP legacy. |
| **Andreani** | `https://apis.andreani.com` (REST/JSON, OpenAPI en `developers.andreani.com`). | **Cuenta comercial / PyME con CUIT** y aprobación por ejecutivo de cuentas. Login vía `GET /login` (Basic Auth) → header `x-authorization-token` (vigencia 24 h). Sin endpoint público sin auth (la web tiene CAPTCHA). | En `eventos[]`: `Estado: "Entregado"`, `EstadoId: 4`, `Traduccion: "ENVIO ENTREGADO"`. | **No sin contrato.** Pensada para envíos de la propia cuenta comercial. |
| **Correo Argentino** | `https://api.correoargentino.com.ar/micorreo/v1` (`GET /shipping/tracking`, MiCorreo / Paq.ar, REST/JSON). | **Cuenta MiCorreo / Paq.ar** con CUIT validado ante ARCA/AFIP y credenciales API solicitadas a soporte comercial/técnico. JWT vía `POST /token`. Orientada a **envíos propios** de esa cuenta. | En `events[]`: `event: "ENTREGADO"`, `status: "ENTREGADO"`, `date`, `sign`. | **No de forma oficial para P2P.** *(Nota: existe un endpoint interno no documentado que consume su web, `backendappcorreo`, pero no conviene depender de él para un oráculo on-chain).* |

---

## 3. Agregadores multi-carrier

| Agregador | Cobertura AR | Plan gratis / Entrada API | Costo aproximado | Estado "Entregado" |
| --- | --- | --- | --- | --- |
| **17TRACK (API v2.2 / v2.4)** | **Andreani** (`100497`), **OCA** (`100199`), **Correo Argentino** (`1121`) | **100 trackings gratis/mes** (se reinicia el 1° de cada mes). 1 cuota = 1 registro; consultar actualizaciones no consume cuota extra. | Desde ~USD 9/mes (~USD 0,018–0,023 por envío). | `data.accepted[].track_info.latest_status.status === "Delivered"` |
| **TrackingMore** | Cobertura global (1.200+ carriers) | **Sin acceso API** en plan gratis. | Desde ~USD 9–11/mes (por créditos). | `"delivered"` |
| **Ship24** | Correo Argentino y regionales (1.500+ carriers) | Plan gratis muy acotado (10–50 requests de prueba). | Desde ~USD 39/mes. | `"delivered"` |
| **AfterShip** | Andreani y Correo Argentino (OCA variable) | **API bloqueada** hasta plan Premium. | Desde ~USD 70–99/mes. | `"Delivered"` |

---

## 4. Cómo funcionaría la integración con 17TRACK (cubre los 3 correos)

- **Mapeo (verificado en [apicarrier.all.json](https://res.17track.net/asset/carrier/info/apicarrier.all.json)):** `andreani → 100497`, `oca → 100199`, `correo_argentino → 1121`. El correo `otro` nunca se consulta (rige el respaldo de 7 días).
- **Auth:** una sola variable de entorno opcional `TRACK17_API_KEY` (header `17token`). Si no está configurada, el cron omite el chequeo sin fallar.
- **Privacidad:** a 17TRACK se le envía **únicamente el número de seguimiento** (y el código de correo). Nunca se envían nombres, teléfonos, direcciones ni ningún campo de `shipping_info`.
- **Validaciones antes de marcar la entrega:**
  - Comprobar que `trackingHash(carrier, tracking_number)` coincida con `order.trackingHash` on-chain.
  - Aceptar `"Delivered"` solo si la fecha del evento de entrega es **posterior a `order.shippedAt`** (descarta números de paquetes viejos ya entregados).
- **Flujo en el cron diario (`web/app/api/cron/crank/route.ts`):**
  1. Toma órdenes físicas en `Shipped` con `deliveredAt === 0` y `carrier !== "otro"`.
  2. Consulta en batch (hasta 40 envíos por request) a `POST https://api.17track.net/track/v2.2/gettrackinfo`.
  3. Si algún número figura como no registrado en `data.rejected` (`code: -18019902`), lo da de alta con `POST https://api.17track.net/track/v2.2/register` (consume 1 cuota única; en la siguiente corrida `gettrackinfo` ya devuelve el estado sin gastar más cuota).
  4. Para cada envío con `latest_status.status === "Delivered"` que pase las validaciones de hash y fecha, invoca `markDelivered(orderPda)` (`B-21`).
  5. Ante errores de red o 429, no falla el cron: se reintenta al día siguiente y, si nunca se detecta, rige el respaldo de 7 días.

---

## 5. Decisión sugerida antes de escribir el adaptador

Para confirmar con Dev 1 (antes de enganchar con `B-21`):

1. **Opción recomendada — Adaptador único de 17TRACK:** cubre Andreani, OCA y Correo Argentino con 100 envíos/mes gratis; solo requiere cargar `TRACK17_API_KEY` en Vercel.
2. **Alternativa sin terceros — Solo OCA directo:** implementar únicamente `Tracking_Pieza` (HTTPS POST + XML) y dejar Andreani y Correo Argentino con el respaldo de 7 días.
3. **Diferir adaptadores:** cerrar `B-22` con este informe por ahora, mantener el respaldo de 7 días para físico y priorizar CS2 (`B-17`, `B-19`, `B-18`).
