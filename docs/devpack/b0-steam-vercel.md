# B0 · Inventario público de Steam desde Vercel

Fecha: 28 de noviembre de 2026 (Argentina). Proyecto `vaultixpay`, preview de devnet.

## Resultado

El segundo deployment compiló correctamente. La solicitud a la ruta de diagnóstico respondió HTTP 302 y redirigió a `vercel.com/sso-api` antes de ejecutar la función. Esto dejó sin medir las solicitudes a Steam desde Vercel. B-14 queda pendiente de esa medición.

| Solicitud a Steam desde el preview | HTTP | Latencia |
| --- | --- | --- |
| 1 | Pendiente | Pendiente |
| 2 | Pendiente | Pendiente |
| 3 | Pendiente | Pendiente |
| 4 | Pendiente | Pendiente |
| 5 | Pendiente | Pendiente |

Quedan pendientes la observación de un posible HTTP 429 y la revisión de float y pattern en `descriptions`. Una consulta desde el equipo local confirmó HTTP 200, `success: 1` y 286 descripciones para el inventario de muestra. La prueba con respuestas simuladas confirmó las cinco lecturas, la medición de latencia, la detección de 429 y la detección de campos de descripción.

## Reproducción

1. Abrir el [deployment de prueba](https://vercel.com/igm22/vaultixpay/c8Vxx4c4KRA9XinhFEuSqZVHcLXs) con una cuenta habilitada para el proyecto o con un enlace autorizado de preview.
2. Abrir `/api/steam-preview-check` una vez en ese deployment. La ruta ejecuta secuencialmente las cinco consultas sin caché y devuelve los estados, las latencias, `Retry-After` si existe y los campos observados, sin devolver los ítems.
3. Registrar el JSON de resultados en el PR y confirmar si B-14 puede avanzar.

La ruta vive en la [rama temporal](https://github.com/ignaMartin22/Vaultix/tree/codex/b0-steam-preview). Este informe parte de `main` y el diff del PR contiene solo este documento.
