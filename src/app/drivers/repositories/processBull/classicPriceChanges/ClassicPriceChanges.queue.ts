import { Queue } from 'bullmq';
import { bullmqConnection } from 'src/app/drivers/redis/bullmq.connection';
import { QUEUE_RETENTION } from 'src/app/drivers/repositories/processBull/queue.retention';
import { getUpdateCatalogMeliConfig } from 'src/core/drivers/update-catalog-meli/Config/UpdateCatalogMeliConfig';
import {
  ClassicPriceChange,
  MAX_CLASSIC_CHANGES_PER_REQUEST,
} from 'src/core/entitis/update-catalog-meli/ClassicPriceChange';

export const CLASSIC_PRICE_CHANGES_QUEUE_NAME = 'classic-price-changes';

export const ClassicPriceChangesJobs = {
  NOTIFY: 'notify-classic-price-changes',
} as const;

export type ClassicPriceChangesPayload = {
  items: ClassicPriceChange[];
  detectedAt: string;
};

export const ClassicPriceChangesQueue = new Queue<ClassicPriceChangesPayload>(
  CLASSIC_PRICE_CHANGES_QUEUE_NAME,
  { connection: bullmqConnection },
);

export class ClassicPriceChangesLogger {
  static info(message: string) {
    console.log(`[CLASSIC PRICE CHANGES] ${message}`);
  }

  static error(message: string, error?: unknown) {
    console.error(`[CLASSIC PRICE CHANGES ERROR] ${message}`, error);
  }
}

/**
 * Encola los avisos en lotes de hasta 500, lo maximo que acepta
 * update-catalog-meli por request.
 *
 * Se llama despues del COMMIT del upsert y nunca tira: si Redis falla, el
 * guardado de la publicacion ya esta hecho y reintentarlo no sirve (la segunda
 * vez el precio ya no "cambia"), asi que solo se loguea.
 */
export async function enqueueClassicPriceChanges(
  items: ClassicPriceChange[],
): Promise<void> {
  if (!items.length || !getUpdateCatalogMeliConfig().enabled) return;

  const detectedAt = new Date().toISOString();

  for (let i = 0; i < items.length; i += MAX_CLASSIC_CHANGES_PER_REQUEST) {
    const chunk = items.slice(i, i + MAX_CLASSIC_CHANGES_PER_REQUEST);
    try {
      await ClassicPriceChangesQueue.add(
        ClassicPriceChangesJobs.NOTIFY,
        { items: chunk, detectedAt },
        {
          attempts: 8,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: QUEUE_RETENTION.removeOnComplete,
          removeOnFail: QUEUE_RETENTION.removeOnFail,
        },
      );
    } catch (error) {
      ClassicPriceChangesLogger.error(
        `enqueue failed items=${chunk.length} first=${chunk[0].itemId}`,
        error,
      );
    }
  }
}
