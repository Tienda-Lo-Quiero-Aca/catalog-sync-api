/**
 * Aviso a update-catalog-meli de una publicacion clasica (gold_special) cuyo
 * price, original_price, status o stock cambio. update-catalog-meli busca la
 * premium del mismo SKU y le copia estado y stock y le recalcula el precio.
 *
 * Contrato: POST /classic-items/updates de update-catalog-meli, que rechaza el
 * lote entero (400) si un item no cumple: itemId tipo MLA123, price > 0,
 * originalPrice > 0 o null, status no vacio o null, stock entero
 * >= 0 o null, sku no vacio.
 */
export type ClassicPriceChange = {
  itemId: string;
  price: number;
  originalPrice: number | null;
  status: string | null;
  /** Columna stock de meli_items, la misma que devuelve by-sku */
  stock: number | null;
  sku: string;
};

/**
 * Una publicacion guardada: lo que devuelve el upsert de meli_items, mas
 * status_changed y stock_changed, que se calculan contra la fila leida antes
 * del upsert.
 */
export type UpsertedItemRow = {
  seller_id: string | number;
  item_id: string;
  listing_type_id: string | null;
  price: string | number | null;
  original_price: string | number | null;
  seller_sku: string | null;
  seller_custom_field: string | null;
  status: string | null;
  stock: number | null;
  price_changed: boolean;
  original_price_changed: boolean;
  status_changed: boolean;
  stock_changed: boolean;
};

/** Lo que devuelve el RETURNING del upsert de meli_items */
export type UpsertedItemReturning = Omit<
  UpsertedItemRow,
  'status_changed' | 'stock_changed'
>;

export const CLASSIC_LISTING_TYPE_ID = 'gold_special';
export const PREMIUM_LISTING_TYPE_ID = 'gold_pro';

/** Estados en los que update-catalog-meli puede actualizar una premium */
const SYNCABLE_STATUSES = ['active', 'paused'];

/** Maximo de items por request que acepta update-catalog-meli. */
export const MAX_CLASSIC_CHANGES_PER_REQUEST = 500;

const ITEM_ID_PATTERN = /^ML[A-Z]\d+$/;

export type ClassicPriceChangeSkipReason =
  | 'not-classic'
  | 'unchanged'
  | 'other-seller'
  | 'invalid-item-id'
  | 'invalid-price'
  | 'missing-sku';

/**
 * Decide si una fila guardada tiene que avisarse y arma el aviso. Solo se
 * avisan clasicas de `sellerId`: update-catalog-meli trabaja con un vendedor.
 */
export function toClassicPriceChange(
  row: UpsertedItemRow,
  sellerId: number,
): { change: ClassicPriceChange } | { skipped: ClassicPriceChangeSkipReason } {
  if (row.listing_type_id !== CLASSIC_LISTING_TYPE_ID) {
    return { skipped: 'not-classic' };
  }
  if (
    !row.price_changed &&
    !row.original_price_changed &&
    !row.status_changed &&
    !row.stock_changed
  ) {
    return { skipped: 'unchanged' };
  }
  if (Number(row.seller_id) !== sellerId) {
    return { skipped: 'other-seller' };
  }
  if (!ITEM_ID_PATTERN.test(row.item_id)) {
    return { skipped: 'invalid-item-id' };
  }

  const price = Number(row.price);
  if (row.price === null || !Number.isFinite(price) || price <= 0) {
    return { skipped: 'invalid-price' };
  }

  const sku = (row.seller_sku ?? row.seller_custom_field ?? '').trim();
  if (!sku) {
    return { skipped: 'missing-sku' };
  }

  // Un original_price en 0 o invalido no es un precio de lista: va como null
  // para no hacer rebotar el lote entero.
  const originalPrice = Number(row.original_price);
  // Un stock negativo o no entero haria rebotar el lote: va como null y
  // update-catalog-meli no toca el stock de la premium.
  const stock = Number(row.stock);
  const status = row.status?.trim() || null;
  return {
    change: {
      itemId: row.item_id,
      price,
      originalPrice:
        row.original_price !== null &&
        Number.isFinite(originalPrice) &&
        originalPrice > 0
          ? originalPrice
          : null,
      status,
      stock:
        row.stock !== null && Number.isInteger(stock) && stock >= 0
          ? stock
          : null,
      sku,
    },
  };
}

/**
 * SKU de una premium que vuelve a estar activa o pausada (salio de revision,
 * se reabrio) o que es nueva; null si no es el caso. Mientras no estaba
 * disponible update-catalog-meli no la pudo actualizar, asi que puede tener
 * precio y stock viejos: hay que avisar su clasica aunque no haya cambiado.
 *
 * Pasar de activa a pausada, o al reves, no cuenta: lo hace el propio
 * update-catalog-meli y avisarlo armaria un circulo.
 *
 * previousStatus es el de antes de guardar; null o undefined si no habia fila
 * o todavia no tenia detalle.
 */
export function returningPremiumSku(
  row: UpsertedItemReturning,
  previousStatus: string | null | undefined,
  sellerId: number,
): string | null {
  if (row.listing_type_id !== PREMIUM_LISTING_TYPE_ID) return null;
  if (Number(row.seller_id) !== sellerId) return null;
  if (!isSyncable(row.status) || isSyncable(previousStatus)) return null;
  // Sin recortar: es la clave con la que se busca la clasica en meli_items
  const sku = row.seller_sku ?? row.seller_custom_field;
  return sku?.trim() ? sku : null;
}

const isSyncable = (status: string | null | undefined): boolean =>
  !!status && SYNCABLE_STATUSES.includes(status);
