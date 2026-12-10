import axios from 'axios';
import { Job, UnrecoverableError, Worker } from 'bullmq';
import { bullmqConnection } from 'src/app/drivers/redis/bullmq.connection';
import { getUpdateCatalogMeliConfig } from 'src/core/drivers/update-catalog-meli/Config/UpdateCatalogMeliConfig';
import {
  CLASSIC_PRICE_CHANGES_QUEUE_NAME,
  ClassicPriceChangesJobs,
  ClassicPriceChangesLogger,
  ClassicPriceChangesPayload,
} from './ClassicPriceChanges.queue';

const SOURCE_PROCESS = 'catalog-sync-api';

/**
 * Manda cada lote a POST /classic-items/updates de update-catalog-meli.
 * Un 400 no se reintenta (el mismo body va a rebotar siempre); un 5xx, timeout
 * o error de red si, con el backoff del job.
 */
export function startClassicPriceChangesWorker() {
  const config = getUpdateCatalogMeliConfig();

  if (!config.enabled) {
    ClassicPriceChangesLogger.info(
      'disabled: missing UPDATE_CATALOG_MELI_BASE_URL or UPDATE_CATALOG_MELI_API_KEY',
    );
    return null;
  }

  const client = axios.create({
    baseURL: config.baseUrl!,
    timeout: config.timeout,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey!,
    },
  });

  const worker = new Worker<ClassicPriceChangesPayload>(
    CLASSIC_PRICE_CHANGES_QUEUE_NAME,
    async (job: Job<ClassicPriceChangesPayload>) => {
      if (job.name !== ClassicPriceChangesJobs.NOTIFY) {
        ClassicPriceChangesLogger.info(`unknown job=${job.name}`);
        return;
      }

      try {
        const response = await client.post('/classic-items/updates', {
          items: job.data.items,
          sourceProcess: SOURCE_PROCESS,
        });
        ClassicPriceChangesLogger.info(
          `sent job=${job.id} items=${job.data.items.length} status=${response.status} ` +
            `response=${JSON.stringify(response.data)}`,
        );
      } catch (error) {
        const status = axios.isAxiosError(error)
          ? error.response?.status
          : undefined;
        if (
          status !== undefined &&
          status >= 400 &&
          status < 500 &&
          status !== 429
        ) {
          // 401 por API key mal configurada o 400 por body invalido: no se
          // arregla reintentando, queda en fallidos para mirarlo.
          throw new UnrecoverableError(
            `update-catalog-meli answered ${status}: ${JSON.stringify(
              axios.isAxiosError(error) ? error.response?.data : null,
            )}`,
          );
        }
        throw error;
      }
    },
    {
      connection: bullmqConnection,
      concurrency: 2,
    },
  );

  worker.on('failed', (job, err) => {
    ClassicPriceChangesLogger.error(
      `failed job=${job?.id} attempt=${job?.attemptsMade} items=${job?.data.items.length} first=${job?.data.items[0]?.itemId}`,
      err.message,
    );
  });

  worker.on('error', (err) => {
    ClassicPriceChangesLogger.error('worker error', err);
  });

  return worker;
}
