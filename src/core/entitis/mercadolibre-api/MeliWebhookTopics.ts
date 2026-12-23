/**
 * Topics que representan un cambio real sobre la publicacion y obligan a
 * releer el producto. `items_prices` y `public_offers` son los que llegan
 * cuando cambia el precio de lista o entra/sale una promocion.
 * `price_suggestion` y `public_candidates` quedan afuera a proposito: son
 * sugerencias e invitaciones, no cambios efectivos.
 *
 * El filtro se aplica al encolar (`MeliWebhookService`) y se vuelve a
 * chequear en el worker, que puede recibir jobs encolados antes del filtro.
 * Antes solo estaba en el worker: un job que se iba a descartar igual
 * ocupaba memoria en Redis y un turno de la cola. En el incidente del
 * 5/12/2026 estos topics eran el 32% de 4,09 millones de jobs en espera,
 * con el Redis al 100% y la ingesta parada.
 *
 * Vive en su propio modulo, sin dependencias: importarlo desde el servicio
 * no tiene que arrastrar las colas de BullMQ ni su conexion a Redis.
 */
export const MELI_REFETCH_TOPICS: ReadonlySet<string> = new Set([
  'items',
  'items_prices',
  'public_offers',
]);

/**
 * Topics que ademas obligan a pedir el precio que paga el comprador
 * (/meli/products/sale-prices). /items trae el precio de lista aunque la
 * publicacion este en una campania de la Central de Promociones: el
 * 23/12/2026, de 25 publicaciones participando, ninguna traia la promo.
 *
 * Solo estos dos y no `items`: son el 6% de los avisos, y pedirlo en todos
 * duplicaba las llamadas a Mercado Libre.
 */
export const MELI_PRICE_TOPICS: ReadonlySet<string> = new Set([
  'items_prices',
  'public_offers',
]);
