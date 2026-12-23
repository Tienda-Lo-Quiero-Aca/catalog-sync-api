# Operación

Dónde corre el servicio, cómo se despliega y qué hacer cuando algo no anda.

> Esta página no se publica en el sitio abierto: nombra el servidor y cómo se accede. Se publica solo cuando el sitio está detrás de usuario y clave.

## Dónde corre

| | |
|---|---|
| Servidor | Droplet de DigitalOcean, `104.131.117.64` |
| Carpeta | `/opt/catalog-sync-api` |
| Proceso | PM2, nombre `catalog-sync` |
| Rama de deploy | `main` |
| Puerto | 3001 |

La base es un **Postgres gestionado** de DigitalOcean y las colas van sobre un **Redis gestionado**, los dos fuera del droplet. Las credenciales están en `/opt/catalog-sync-api/.env`.

El proxy de Mercado Libre es otro droplet: `157.245.9.41`, que responde en `api.meli.loquieroaca.com`. Ahí corre `mercadolibre-api`, que es quien tiene el token de Mercado Libre.

La cuenta de DigitalOcean usa el mail `desarrollo@loquieroaca.com`: los reseteos de contraseña del droplet llegan ahí.

## Deploy

```bash
cd /opt/catalog-sync-api && git pull && npm ci && npm run build && pm2 restart catalog-sync
```

`npm ci` solo hace falta cuando cambiaron las dependencias, pero correrlo siempre es más seguro que olvidarlo cuando sí hacía falta.

Para publicar un cambio de **texto de la documentación** alcanza con `git pull`: el sitio lee los markdown en cada pedido.

### Aviso a update-catalog-meli

Cuando se guarda una clásica (`gold_special`) cuyo precio, precio de lista, estado o stock cambió, se le avisa a update-catalog-meli para que actualice la premium del mismo SKU. Pasa tanto en el webhook como en los backfills.

También se avisa la clásica, aunque no haya cambiado, cuando su premium (`gold_pro`) vuelve a estar activa o pausada (salió de revisión, se reabrió) o es nueva: mientras no estaba disponible no se pudo actualizar y puede tener precio y stock viejos. Va una clásica por SKU, con preferencia por una activa o pausada. Pasar de activa a pausada, o al revés, no cuenta.

El aviso queda apagado si falta cualquiera de estas variables:

| Variable | Detalle |
|---|---|
| `UPDATE_CATALOG_MELI_BASE_URL` | URL de update-catalog-meli. |
| `UPDATE_CATALOG_MELI_API_KEY` | Su `API_KEY`. |
| `UPDATE_CATALOG_MELI_SELLER_ID` | Vendedor cuyas clásicas se avisan. update-catalog-meli trabaja con uno solo. |

### Cambios de esquema pendientes (variables de update-catalog-meli)

El esquema se maneja a mano. Correr esto antes de desplegar la versión con `/update-catalog/variables`; sin la tabla, esos endpoints devuelven 500 (el resto del servicio no se ve afectado).

```sql
-- Variables de update-catalog-meli (GET/PUT/DELETE /update-catalog/variables).
-- Hoy: porcentajes que se suman a la clasica para el precio de la premium.
CREATE TABLE IF NOT EXISTS update_catalog_variables (
  name text PRIMARY KEY,
  value numeric(12,4) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Carga inicial: mismo resultado que el default de update-catalog-meli (18 %)
INSERT INTO update_catalog_variables (name, value)
VALUES ('comision', 18)
ON CONFLICT (name) DO NOTHING;
```

### Después de desplegar

```bash
pm2 list                       # catalog-sync en online
curl -s "http://104.131.117.64:3001/internal/catalog-backfill/visits/health"
pm2 logs catalog-sync --lines 50 --nostream | grep -E "CatalogRefreshCron|visits-chunk"
```

## Verificar que está sano

### El webhook está escribiendo

La señal más directa es que la última sincronización sea de hace segundos:

```sql
SELECT max(last_synced_at), now() - max(last_synced_at) AS hace FROM meli_items;
```

Si `hace` está en minutos y creciendo, el webhook no está procesando.

### La recolección de visitas

```bash
curl -s "http://104.131.117.64:3001/internal/catalog-backfill/visits/health"
```

| Qué ves | Qué significa |
|---|---|
| `stale: false` | Está midiendo. |
| `stale: true`, `interrupted: true` | **La pasada se cortó a mitad de camino.** Quedan lotes en la cola y nadie los procesa. |
| `stale: true`, `interrupted: false` | La pasada terminó. Normal entre pasadas. |

### Las colas

Bull Board está en `/admin/queues`. Lo que conviene mirar:

- **`meli-webhooks` con cientos de miles esperando**: la ingesta está atrasada. Drena a unos 600 por minuto.
- **`catalog-backfill` con fallidos**: mirar el motivo en el job; los de visitas suelen ser `429` o lotes descartados por la red del 90%.

### El espacio en disco

```bash
df -h /
du -sh /root/.pm2/logs/*
```

Ya pasó una vez que los logs llenaron el disco: 44 GB en un solo archivo, y eso dejó el droplet inaccesible incluso por la consola web de DigitalOcean. Está configurado `pm2-logrotate` con 1 GB por archivo, 10 archivos y compresión diaria, pero conviene mirarlo de vez en cuando.

## Problemas frecuentes

### No se juntan visitas y no hay errores

Es el síntoma más engañoso que tuvo el servicio: no aparece nada en los logs porque no falla nada, simplemente no se dispara.

1. Confirmar con el endpoint de salud y con `max(captured_at)` en la base.
2. Revisar que `VISITS_REFRESH_ENABLED` **no** esté en `false` en el `.env`.
3. Revisar que el proceso esté arriba: `pm2 list`.
4. Si el proceso está arriba y la cola vacía, disparar una pasada a mano:

```bash
curl -s -X POST "http://104.131.117.64:3001/internal/catalog-backfill/visits/refresh" \
  -H "x-internal-api-key: $(grep ^INTERNAL_API_KEY= /opt/catalog-sync-api/.env | cut -d= -f2)" \
  -H "Content-Type: application/json" -d '{"limit":200}'
```

El historial es solo de altas, así que los días sin medir quedan como un hueco y **no se recuperan**: Mercado Libre no da visitas con fecha retroactiva.

### Faltan publicaciones actualizadas, u órdenes, y no hay errores

El webhook pide las publicaciones al proxy de a 20. Cuando el proxy devuelve vacío, esos 20 quedan sin actualizar y sus órdenes sin encolar. Eso se mide:

```bash
grep -ho "synced batch items=[0-9]* products=[0-9]*" /root/.pm2/logs/catalog-sync-out*.log | awk -F'[= ]' '{n++; i+=$4; p+=$6; if($6<$4) bad++} END {printf "lotes=%d con_perdida=%d (%.1f%%)\nids_pedidos=%d devueltos=%d PERDIDOS=%d (%.1f%%)\n", n, bad, 100*bad/n, i, p, i-p, 100*(i-p)/i}'
```

Antes del arreglo eso daba 14,7% de ids perdidos. Ahora esos lotes se reintentan, así que lo que hay que mirar es si el porcentaje perdido bajó y si subieron los fallidos de `meli-webhooks`, que es lo esperable: son los que agotaron los 8 intentos.

Si el reintento genera demasiada carga sobre el proxy, se vuelve atrás sin deploy:

```bash
echo "MELI_EMPTY_BULK_IS_FAILURE=false" >> /opt/catalog-sync-api/.env && pm2 restart catalog-sync
```

### Hay que frenar las visitas ya

Sin parar el webhook de precios:

```bash
echo "VISITS_REFRESH_ENABLED=false" >> /opt/catalog-sync-api/.env && pm2 restart catalog-sync
```

Si hace falta frenar todo:

```bash
pm2 stop all && pm2 list
```

`pm2 stop catalog-sync` puede no alcanzar si el nombre no coincide o PM2 lo relevanta; `pm2 stop all` no depende del nombre. Verificar siempre con `pm2 list` que quedó en `stopped`, y después confirmar en la base que dejó de escribir.

### Se escribieron datos malos de visitas

El historial es append-only, así que las mediciones viejas siguen ahí y se puede reconstruir. El procedimiento, que ya se usó una vez:

1. Identificar la ventana exacta en que se escribió mal.
2. Borrar esas filas del historial.
3. Reconstruir el último valor de cada publicación afectada desde su última medición buena.

Correrlo siempre dentro de una transacción con `ROLLBACK` primero, mirar la muestra, y recién después con `COMMIT`.

### El webhook tiene cientos de miles de jobs esperando

Drena solo a unos 600 por minuto, así que un backlog grande tarda horas. Lo que hay que mirar es si **crece o baja**: tomar el conteo dos veces separadas por un minuto. Si crece sostenidamente, la ingesta no da y hay que revisar el proxy.

Ojo con una trampa: los jobs completados se borran al terminar, así que el contador de "completados" no sube. Que `waiting` baje sin que `completed` suba es lo normal, no pérdida de jobs.

### Redis se llena

Es la causa raíz de tres incidentes. La política **ya es `noeviction`**: Redis no borra llaves por su cuenta, así que al llegar al límite **rechaza toda escritura** en lugar de perder datos en silencio.

```bash
# desde el droplet, con las credenciales del .env
redis-cli --tls -h <host> -p <port> --user default -a <password> INFO memory
```

Lo que hay que mirar: `used_memory` contra `maxmemory`, y `evicted_keys` en `INFO stats`. Con `noeviction`, `evicted_keys` siempre es 0: no sirve como señal. La señal es `used_memory` pegado a `maxmemory`.

`CONFIG` está deshabilitado en el Redis gestionado de DigitalOcean (`ERR unknown command 'config'`), así que ni la política ni `maxmemory` se pueden ver o cambiar desde el cliente. Van por el panel, en Databases → el Redis → Settings.

### Redis al 100% y la cola congelada

El modo de falla de `noeviction`, y no se destraba solo. Pasó el 5/12/2026.

Síntoma: el conteo de `waiting` es **idéntico** tomado dos veces separadas por un minuto, la memoria no se mueve, y hay jobs clavados en `active`.

Por qué se tranca: BullMQ necesita **escribir** para terminar un job (sacarlo de `active`, borrar su hash). Si toda escritura se rechaza, los workers no pueden completar nada, la memoria nunca se libera y las escrituras siguen fallando. Ninguna llave de BullMQ tiene TTL, así que tampoco vence nada por su cuenta.

Para confirmarlo rápido, de más barato a más caro:

```bash
# ¿Está al límite? used_memory vs maxmemory
redis-cli ... INFO memory
# ¿Está congelada? El mismo número dos veces = trancada
redis-cli ... LLEN bull:meli-webhooks:wait
# ¿Desde cuándo no entra nada? El frente de la lista es lo más nuevo
redis-cli ... LRANGE bull:meli-webhooks:wait 0 0
```

Dos salidas:

1. **Agrandar el plan** desde el panel de DigitalOcean. No borra nada, pero drenar lleva su tiempo: a unos 600 jobs por minuto, un millón de jobs es más de un día.
2. **Borrar el backlog.** `DEL` y `UNLINK` **sí** se permiten con el Redis lleno, porque liberan memoria: es lo que hace posible recuperarse sin agrandar. Hay que borrar la lista **y** los hashes de los jobs (`bull:<cola>:<id>`), que es donde está la memoria de verdad; borrar solo la lista los deja huérfanos. Las notificaciones perdidas se recuperan con un backfill del catálogo, no replicándolas: su contenido es "el item X cambió" y el estado real está en la API de Meli.

Mientras está trancado **no entra ninguna notificación nueva**, así que al destrabar hace falta un backfill que cubra la ventana caída.

### Mercado Libre devuelve 429

Es esperable y el servicio lo maneja: espera lo que indica `Retry-After`. Si aparece mucho en los logs, hay dos palancas, las dos por `.env` y sin deploy:

```bash
# menos publicaciones por lote
VISITS_REFRESH_CHUNK_SIZE=50
# menos jobs en paralelo
CATALOG_BACKFILL_CONCURRENCY=1
```

Subir la concurrencia **no** mejora el rendimiento: está medido en [Visitas](visitas.md).

### No entro al droplet por SSH

Ya pasó, y la causa fue el disco lleno: con el disco al 100% ni la consola web de DigitalOcean deja entrar. La salida fue montar la **Recovery ISO** desde el panel, entrar por la consola de recuperación, truncar el log gigante y reiniciar.

Los reseteos de contraseña de root llegan al mail `desarrollo@loquieroaca.com`.

## Las credenciales del sitio de documentación

El sitio queda abierto si no están configuradas, y en ese caso no publica esta página. Para que pida usuario y clave:

```bash
echo "DOCS_SITE_USER=tlq" >> /opt/catalog-sync-api/.env
echo "DOCS_SITE_PASSWORD=<una clave>" >> /opt/catalog-sync-api/.env
pm2 restart catalog-sync
```

Para rotarlas, cambiar los valores en el `.env` y reiniciar. No hay sesión ni cookie: es HTTP Basic, así que el cambio tiene efecto en el siguiente pedido.
