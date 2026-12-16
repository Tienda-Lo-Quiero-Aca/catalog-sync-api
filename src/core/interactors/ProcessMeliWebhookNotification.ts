import { Inject, Injectable } from '@nestjs/common';
import type { IMeliHttpClient } from 'src/core/adapters/mercadolibre-api/http/IMeliHttpClient';
import type {
  IUpsertMeliCatalogRepository,
  MeliBulkProduct,
} from 'src/core/adapters/postgres/catalog/IUpsertMeliCatalogRepository';
import type { MeliWebhookPayload } from 'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.queue';
import {
  CatalogBackfillJobs,
  CatalogBackfillQueue,
} from 'src/app/drivers/repositories/processBull/catalogBackfill/CatalogBackfill.queue';
import { MeliWebhookLogger } from 'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.logger';

import { QUEUE_RETENTION } from 'src/app/drivers/repositories/processBull/queue.retention';
import { MELI_REFETCH_TOPICS } from 'src/core/entitis/mercadolibre-api/MeliWebhookTopics';
type PendingNotification = {
  itemId: string;
  payload: MeliWebhookPayload;
  resolve: () => void;
  reject: (error: unknown) => void;
};

@Injectable()
export class ProcessMeliWebhookNotification {
  constructor(
    @Inject('IMeliHttpClient')
    private readonly meliHttpClient: IMeliHttpClient,

    @Inject('IUpsertMeliCatalogRepository')
    private readonly catalogRepository: IUpsertMeliCatalogRepository,
  ) {}

  /** /meli/products/bulk acepta hasta 100 ids por llamada. */
  private static readonly BATCH_SIZE = Number(
    process.env.MELI_WEBHOOK_BATCH_SIZE ?? 100,
  );

  /** Cuanto espera un lote incompleto antes de salir igual. */
  private static readonly BATCH_WAIT_MS = Number(
    process.env.MELI_WEBHOOK_BATCH_WAIT_MS ?? 400,
  );

  /**
   * Ids por llamada HTTP. El lote acumulado se parte en pedazos de este
   * tamanio: el proxy devuelve vacio con lotes grandes y el backfill ya venia
   * pidiendo de a 20.
   */
  private static readonly BULK_CHUNK_SIZE = Number(
    process.env.MELI_BULK_CHUNK_SIZE ?? 20,
  );

  /**
   * Un chunk que vuelve vacio se trata como fallo, no como "ninguna de estas
   * publicaciones existe".
   *
   * El proxy devuelve 200 con [] cuando no consigue el dato: medido, entre el
   * 20% y el 28% de las llamadas a /meli/products/bulk, y espaciar los pedidos
   * no lo cambia, asi que no es nuestro ritmo. Como un [] se veia igual que una
   * respuesta legitima, esos ids se daban por sincronizados y sus ordenes nunca
   * se encolaban. En los logs del droplet eso fueron 1.357.918 ids perdidos
   * sobre 9.268.589, el 14,7%, sin un solo error.
   *
   * El reintento esta acotado: el job se encola con attempts: 8 y backoff
   * exponencial, asi que una publicacion que de verdad no exista se agota en
   * unos 10 minutos y cae en la cola de fallidos, donde se puede ver.
   *
   * Se apaga con MELI_EMPTY_BULK_IS_FAILURE=false, sin deploy.
   */
  private static readonly EMPTY_BULK_IS_FAILURE =
    (process.env.MELI_EMPTY_BULK_IS_FAILURE ?? 'true') !== 'false';

  private pending: PendingNotification[] = [];
  private timer: NodeJS.Timeout | null = null;

  async execute(payload: MeliWebhookPayload): Promise<void> {
    if (MELI_REFETCH_TOPICS.has(payload.topic)) {
      await this.processItemNotification(payload);
      return;
    }

    console.log(
      `[ProcessMeliWebhookNotification] Unsupported topic=${payload.topic} resource=${payload.resource}`,
    );
  }

  private async processItemNotification(
    payload: MeliWebhookPayload,
  ): Promise<void> {
    const itemId = this.extractItemId(payload.resource);

    if (!itemId) {
      throw new Error(`Could not extract item id from ${payload.resource}`);
    }

    await this.enqueueForBatch(itemId, payload);
  }

  /**
   * Acumula los MLAs de varias notificaciones y los resuelve en una sola
   * llamada a /meli/products/bulk, que acepta hasta 100 ids. El job de BullMQ
   * queda esperando su lote, asi cada notificacion conserva su propio
   * resultado para los reintentos.
   *
   * Para que el lote se llene hace falta que haya muchos jobs en vuelo a la
   * vez: subir MELI_WEBHOOK_WORKER_CONCURRENCY por encima de BATCH_SIZE.
   */
  private enqueueForBatch(
    itemId: string,
    payload: MeliWebhookPayload,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ itemId, payload, resolve, reject });

      if (this.pending.length >= ProcessMeliWebhookNotification.BATCH_SIZE) {
        void this.flush();
        return;
      }

      this.timer ??= setTimeout(
        () => void this.flush(),
        ProcessMeliWebhookNotification.BATCH_WAIT_MS,
      );
    });
  }

  private async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const batch = this.pending.splice(0, this.pending.length);
    if (!batch.length) return;

    const itemIds = [...new Set(batch.map((entry) => entry.itemId))];
    const products: MeliBulkProduct[] = [];

    /**
     * Ids que hay que reintentar: los de una llamada que fallo a nivel HTTP y
     * los de un chunk que volvio entero vacio.
     *
     * Una respuesta *parcial* sigue sin reintentarse. Ahi la ambiguedad es
     * real: un id que no vuelve entre otros que si volvieron puede ser una
     * publicacion que ya no existe, y reintentarlo seria el loop sin avanzar
     * que esto evitaba desde el principio. Un chunk entero vacio no tiene esa
     * ambiguedad: no son veinte publicaciones borradas a la vez.
     */
    const failedIds = new Set<string>();
    let lastError: unknown = null;

    /**
     * La descripcion se pide solo para los items que todavia no la tienen
     * guardada. Para el proxy es una llamada extra a Meli por item: 20 de las
     * ~21 de cada chunk. Casi todo cambio de precio llega tambien como topic
     * `items`, asi que filtrar por topic ahorraba ~1%; filtrar por "ya la
     * tengo" ahorra casi todas. Las descripciones de items existentes se
     * actualizan con el backfill, que las sigue pidiendo.
     */
    const withDescription = await this.findItemIdsWithDescription(itemIds);
    const requests = [
      ...this.chunk(
        itemIds.filter((itemId) => !withDescription.has(itemId)),
        ProcessMeliWebhookNotification.BULK_CHUNK_SIZE,
      ).map((ids) => ({ ids, includeDescription: true })),
      ...this.chunk(
        itemIds.filter((itemId) => withDescription.has(itemId)),
        ProcessMeliWebhookNotification.BULK_CHUNK_SIZE,
      ).map((ids) => ({ ids, includeDescription: false })),
    ];

    // El proxy no sostiene lotes grandes: el backfill ya pide de a 20.
    for (const { ids: chunk, includeDescription } of requests) {
      try {
        const chunkProducts = await this.meliHttpClient.get<MeliBulkProduct[]>(
          '/meli/products/bulk',
          {
            params: includeDescription
              ? { ids: chunk.join(',') }
              : { ids: chunk.join(','), includeDescription: 'false' },
          },
        );

        if (Array.isArray(chunkProducts) && chunkProducts.length > 0) {
          products.push(...chunkProducts);
          continue;
        }

        if (!ProcessMeliWebhookNotification.EMPTY_BULK_IS_FAILURE) {
          continue;
        }

        const emptyError = new Error(
          `bulk devolvio vacio para ${chunk.length} ids (first=${chunk[0]})`,
        );
        lastError = emptyError;
        chunk.forEach((itemId) => failedIds.add(itemId));
        MeliWebhookLogger.error(
          `bulk chunk empty ids=${chunk.length} first=${chunk[0]}`,
          emptyError,
        );
      } catch (error) {
        lastError = error;
        chunk.forEach((itemId) => failedIds.add(itemId));
        MeliWebhookLogger.error(
          `bulk chunk failed ids=${chunk.length} first=${chunk[0]}`,
          error,
        );
      }
    }

    try {
      if (products.length) {
        await this.catalogRepository.upsertProducts(products, {
          keepDescriptionFor: withDescription,
        });
        await this.enqueueOrders(products, batch);
      }

      MeliWebhookLogger.processing(
        `synced batch items=${itemIds.length} products=${products.length} notifications=${batch.length} failed=${failedIds.size}`,
      );
    } catch (error) {
      // Fallo el upsert: eso si es reintentable para todo el lote.
      MeliWebhookLogger.error(
        `batch upsert failed items=${itemIds.length}`,
        error,
      );
      batch.forEach((entry) => entry.reject(error));
      return;
    }

    batch.forEach((entry) => {
      if (failedIds.has(entry.itemId)) {
        entry.reject(lastError);
        return;
      }
      entry.resolve();
    });
  }

  /**
   * Si la consulta falla se piden todas las descripciones, como antes: es
   * mas lento pero nunca pisa una descripcion con null.
   */
  private async findItemIdsWithDescription(
    itemIds: string[],
  ): Promise<Set<string>> {
    try {
      return await this.catalogRepository.findItemIdsWithDescription(itemIds);
    } catch (error) {
      MeliWebhookLogger.error(
        `description lookup failed items=${itemIds.length}; fetching all descriptions`,
        error,
      );
      return new Set();
    }
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  private async enqueueOrders(
    products: MeliBulkProduct[],
    batch: PendingNotification[],
  ): Promise<void> {
    for (const product of products) {
      if (Number(product.soldQuantity ?? 0) <= 0) continue;

      const sellerId =
        product.seller_id ??
        batch.find((entry) => entry.itemId === product.id)?.payload.user_id;

      if (!sellerId) {
        MeliWebhookLogger.error(
          `seller_id is required to enqueue orders for ${product.id}`,
        );
        continue;
      }

      await CatalogBackfillQueue.add(
        CatalogBackfillJobs.SYNC_ORDERS_FOR_ITEM,
        {
          runId: `meli-webhook-${Date.now()}`,
          sellerId,
          itemId: product.id,
          status: 'paid',
          limit: 50,
        },
        {
          jobId: `meli-webhook-orders-${product.id}-${Date.now()}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
          removeOnFail: QUEUE_RETENTION.removeOnFail,
        },
      );
    }
  }

  private extractItemId(resource: string): string | null {
    const match = resource.match(/MLA\d+/);
    return match?.[0] ?? null;
  }
}
