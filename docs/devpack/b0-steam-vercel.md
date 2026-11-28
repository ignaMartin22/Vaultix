# B0 · Inventario público de Steam desde Vercel

Fecha: 28 de noviembre de 2026 (Argentina). Proyecto `vaultixpay`, preview de devnet, región `iad1`.

## Resultado

Igna abrió la ruta de diagnóstico con una sesión autenticada en Vercel. Steam devolvió HTTP 429 en las cinco solicitudes, desde la primera. Ninguna respuesta incluyó `Retry-After`. [Resultado de Igna](https://github.com/ignaMartin22/Vaultix/pull/9#issuecomment-7241562814)

| Solicitud a Steam desde el preview | HTTP | Latencia |
| --- | --- | --- |
| 1 | 429 | 154 ms |
| 2 | 429 | 91 ms |
| 3 | 429 | 117 ms |
| 4 | 429 | 88 ms |
| 5 | 429 | 102 ms |

Las respuestas del preview no permitieron inspeccionar `descriptions` para buscar float o pattern. Una consulta desde el equipo local devolvió HTTP 200, `success: 1` y 286 descripciones para el mismo inventario. La diferencia sugiere una restricción en la salida a Steam desde ese preview, aunque la prueba no determina su causa ni su alcance.

**B-14 queda en pausa** hasta que Dev 1 decida cómo acceder al inventario, según la sección 8.3 de la spec. [Spec CS2](../../specs/06-cs2.md#8-preguntas-abiertas)

## Prueba local con la Steam Web API

Se compararon ambos métodos con el mismo inventario público. Los dos devolvieron JSON y ninguna de las respuestas incluyó `Retry-After`.

| Fuente | HTTP | Latencia | Campos observados |
| --- | --- | --- | --- |
| Steam Web API (`IEconService/GetInventoryItemsWithDescriptions`) | 200 | 566 ms | El resumen no detectó campos de inventario. |
| Steam Community (`/inventory`) | 200 | 1016 ms | `assets`, `descriptions`, `market_hash_name`, `tradable`, `success`, `float_value` y etiqueta de sticker. |

Una segunda consulta a la Web API volvió a dar HTTP 200 (541 ms), con un cuerpo de 15 caracteres y un objeto `response` sin propiedades. Steam Community volvió a entregar `assets` y `descriptions` para el mismo perfil (HTTP 200, 912 ms). La Web API no entregó inventario con la clave probada. La ronda de diez consultas desde Vercel queda descartada para esta combinación de método y acceso. La observación de `float_value` corresponde solo a la respuesta local de Community y no verifica disponibilidad por ítem. [Plan de Dev 1](https://github.com/ignaMartin22/Vaultix/pull/9#issuecomment-7242087699)

## Reproducción

1. Abrir el [deployment de prueba](https://vercel.com/igm22/vaultixpay/c8Vxx4c4KRA9XinhFEuSqZVHcLXs) con acceso al preview.
2. Abrir `/api/steam-preview-check` una vez en ese deployment. La ruta hace cinco consultas secuenciales sin caché y devuelve estados, latencias, `Retry-After` y los nombres de los campos de diagnóstico observados.

La ruta vive en la [rama temporal](https://github.com/ignaMartin22/Vaultix/tree/codex/b0-steam-preview). El PR incorpora únicamente este informe.
