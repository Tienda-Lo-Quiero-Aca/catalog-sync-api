/**
 * update-catalog-meli recibe los avisos de clasicas que cambiaron de precio,
 * estado o stock. Trabaja con un solo vendedor: si falta la URL, la API key o
 * el seller id, el aviso queda apagado y no se manda nada (antes, sin seller
 * id, se avisaba de todos los vendedores).
 */
export type UpdateCatalogMeliConfig =
  | {
      enabled: false;
      baseUrl: string | null;
      apiKey: string | null;
      timeout: number;
      sellerId: number | null;
    }
  | {
      enabled: true;
      baseUrl: string;
      apiKey: string;
      timeout: number;
      sellerId: number;
    };

export const getUpdateCatalogMeliConfig = (): UpdateCatalogMeliConfig => {
  const baseUrl = process.env.UPDATE_CATALOG_MELI_BASE_URL?.trim() || null;
  const apiKey = process.env.UPDATE_CATALOG_MELI_API_KEY?.trim() || null;
  const rawSellerId = Number(process.env.UPDATE_CATALOG_MELI_SELLER_ID ?? '');
  const sellerId =
    Number.isSafeInteger(rawSellerId) && rawSellerId > 0 ? rawSellerId : null;
  // Corto: el aviso se manda dentro del job del webhook y no debe frenarlo.
  const timeout = 10000;

  if (baseUrl && apiKey && sellerId) {
    return { enabled: true, baseUrl, apiKey, timeout, sellerId };
  }
  return { enabled: false, baseUrl, apiKey, timeout, sellerId };
};
