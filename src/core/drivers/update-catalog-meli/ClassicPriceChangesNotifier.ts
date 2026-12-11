import axios, { AxiosInstance } from 'axios';
import { getUpdateCatalogMeliConfig } from './Config/UpdateCatalogMeliConfig';
import {
  ClassicPriceChange,
  MAX_CLASSIC_CHANGES_PER_REQUEST,
} from 'src/core/entitis/update-catalog-meli/ClassicPriceChange';

const SOURCE_PROCESS = 'catalog-sync-api';

export class ClassicPriceChangesLogger {
  static info(message: string) {
    console.log(`[CLASSIC PRICE CHANGES] ${message}`);
  }

  static error(message: string, error?: unknown) {
    console.error(`[CLASSIC PRICE CHANGES ERROR] ${message}`, error);
  }
}

function createClient(): AxiosInstance | null {
  const config = getUpdateCatalogMeliConfig();
  if (!config.enabled) return null;

  return axios.create({
    baseURL: config.baseUrl!,
    timeout: config.timeout,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey!,
    },
  });
}

/**
 * Manda los avisos a POST /classic-items/updates de update-catalog-meli, en
 * lotes de hasta 500 (lo maximo que acepta por request).
 *
 * Es best effort: se llama despues del COMMIT del upsert y nunca tira. Si
 * update-catalog-meli no responde, el aviso se pierde y solo se loguea; lo
 * levanta la conciliacion periodica. Reintentar desde aca no sirve de mucho:
 * la proxima vez que se guarde la publicacion el precio ya no "cambia".
 */
export async function notifyClassicPriceChanges(
  items: ClassicPriceChange[],
): Promise<void> {
  if (!items.length) return;
  const http = createClient();
  if (!http) return;

  for (let i = 0; i < items.length; i += MAX_CLASSIC_CHANGES_PER_REQUEST) {
    const chunk = items.slice(i, i + MAX_CLASSIC_CHANGES_PER_REQUEST);
    try {
      const response = await http.post('/classic-items/updates', {
        items: chunk,
        sourceProcess: SOURCE_PROCESS,
      });
      ClassicPriceChangesLogger.info(
        `sent items=${chunk.length} status=${response.status} ` +
          `response=${JSON.stringify(response.data)}`,
      );
    } catch (error) {
      const detail = axios.isAxiosError(error)
        ? `status=${error.response?.status ?? error.code} ` +
          `response=${JSON.stringify(error.response?.data ?? null)}`
        : String(error);
      ClassicPriceChangesLogger.error(
        `send failed items=${chunk.length} first=${chunk[0].itemId} ` +
          `itemIds=${chunk.map((c) => c.itemId).join(',')} ${detail}`,
      );
    }
  }
}
