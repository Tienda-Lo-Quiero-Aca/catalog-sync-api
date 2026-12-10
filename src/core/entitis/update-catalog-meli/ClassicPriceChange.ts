/**
 * Aviso a update-catalog-meli de una publicacion clasica (gold_special) cuyo
 * price u original_price cambio. update-catalog-meli busca la premium del
 * mismo SKU y le recalcula el precio.
 *
 * Contrato: POST /classic-items/updates de update-catalog-meli, que rechaza el
 * lote entero (400) si un item no cumple: itemId tipo MLA123, price > 0,
 * originalPrice > 0 o null, sku no vacio.
 */
export type ClassicPriceChange = {
  itemId: string;
  price: number;
  originalPrice: number | null;
  sku: string;
};

/** Lo que devuelve el upsert de meli_items para cada publicacion guardada. */
export type UpsertedItemRow = {
  seller_id: string | number;
  item_id: string;
  listing_type_id: string | null;
  price: string | number | null;
  original_price: string | number | null;
  seller_sku: string | null;
  seller_custom_field: string | null;
  price_changed: boolean;
  original_price_changed: boolean;
};

export const CLASSIC_LISTING_TYPE_ID = 'gold_special';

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
 * Decide si una fila guardada tiene que avisarse y arma el aviso.
 * `sellerId` limita a un vendedor (update-catalog-meli trabaja con uno solo);
 * null avisa de todos.
 */
export function toClassicPriceChange(
  row: UpsertedItemRow,
  sellerId: number | null,
): { change: ClassicPriceChange } | { skipped: ClassicPriceChangeSkipReason } {
  if (row.listing_type_id !== CLASSIC_LISTING_TYPE_ID) {
    return { skipped: 'not-classic' };
  }
  if (!row.price_changed && !row.original_price_changed) {
    return { skipped: 'unchanged' };
  }
  if (sellerId !== null && Number(row.seller_id) !== sellerId) {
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
      sku,
    },
  };
}
