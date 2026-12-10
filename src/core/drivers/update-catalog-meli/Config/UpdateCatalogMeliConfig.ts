/**
 * update-catalog-meli recibe los avisos de clasicas que cambiaron de precio.
 * Si falta la URL o la API key el aviso queda apagado: no se encola nada.
 */
export const getUpdateCatalogMeliConfig = () => {
  const baseUrl = process.env.UPDATE_CATALOG_MELI_BASE_URL?.trim() || null;
  const apiKey = process.env.UPDATE_CATALOG_MELI_API_KEY?.trim() || null;
  const sellerId = Number(process.env.UPDATE_CATALOG_MELI_SELLER_ID ?? '');

  return {
    enabled: Boolean(baseUrl && apiKey),
    baseUrl,
    apiKey,
    timeout: 30000,
    /** Solo se avisan clasicas de este vendedor; sin valor, de todos. */
    sellerId: Number.isFinite(sellerId) && sellerId > 0 ? sellerId : null,
  };
};
