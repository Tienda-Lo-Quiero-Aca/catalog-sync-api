import axios from 'axios';
import { getUpdateCatalogMeliConfig } from './Config/UpdateCatalogMeliConfig';
import { ClassicPriceChangesLogger as Logger } from './ClassicPriceChangesNotifier';

/**
 * Le avisa a update-catalog-meli que cambiaron las variables para que borre
 * su cache (DELETE /variables/cache de update-catalog-meli).
 *
 * Best effort: nunca tira. Si falla, update-catalog-meli las toma igual
 * cuando vence su cache (24 h).
 */
export async function invalidateUpdateCatalogVariablesCache(): Promise<boolean> {
  const config = getUpdateCatalogMeliConfig();
  if (!config.enabled) return false;

  try {
    await axios.delete(`${config.baseUrl}/variables/cache`, {
      timeout: config.timeout,
      headers: {
        'x-api-key': config.apiKey!,
        'x-source-process': 'catalog-sync-api',
      },
    });
    Logger.info('update-catalog-meli variables cache invalidated');
    return true;
  } catch (error) {
    const detail = axios.isAxiosError(error)
      ? `status=${error.response?.status ?? error.code}`
      : String(error);
    Logger.error(
      `update-catalog-meli variables cache invalidation failed ${detail}`,
    );
    return false;
  }
}
