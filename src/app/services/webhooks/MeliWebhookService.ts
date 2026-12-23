import { BadRequestException, Injectable } from '@nestjs/common';
import {
  MeliWebhookJobs,
  MeliWebhookPayload,
  MeliWebhookQueue,
} from 'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.queue';
import { MeliWebhookLogger } from 'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.logger';
import { extractMeliItemId } from 'src/core/entitis/mercadolibre-api/MeliItemId';
import {
  MELI_PRICE_TOPICS,
  MELI_REFETCH_TOPICS,
} from 'src/core/entitis/mercadolibre-api/MeliWebhookTopics';

import { QUEUE_RETENTION } from 'src/app/drivers/repositories/processBull/queue.retention';

/**
 * Tope de vida de la marca "esta publicacion ya espera". El worker la suelta
 * al tomar el job, asi que esto solo cuenta si la marca quedo huerfana (por
 * ejemplo, al borrar jobs a mano en Redis): sin tope, esa publicacion no se
 * volveria a encolar nunca. Si vence con el job todavia en espera, lo peor
 * que pasa es un aviso repetido.
 */
const WAITING_MARK_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class MeliWebhookService {
  async enqueueNotification(body: Record<string, unknown>) {
    const topic = this.getRequiredString(body.topic, 'topic');
    const resource = this.getRequiredString(body.resource, 'resource');

    /**
     * Los topics que no releen el producto se descartan antes de tocar Redis.
     * Encolarlos para que el worker los tire costaba memoria y rendimiento de
     * la cola: en el incidente del 5/12/2026 eran el 32% de los 4,09 millones
     * de jobs en espera. No se loguean uno por uno a proposito; el 44 GB de
     * logs de noviembre vino de escribir una linea por notificacion.
     *
     * Se responde 200 igual: con cualquier otra cosa Meli reintenta la
     * notificacion y el descarte se repetiria.
     */
    if (!MELI_REFETCH_TOPICS.has(topic)) {
      return {
        status: 'ignored',
        topic,
      };
    }

    const payload: MeliWebhookPayload = {
      topic,
      resource,
      user_id: this.getOptionalStringOrNumber(body.user_id),
      application_id: this.getOptionalStringOrNumber(body.application_id),
      receivedAt: new Date().toISOString(),
      raw: body,
    };

    MeliWebhookLogger.received(
      `topic=${payload.topic} resource=${payload.resource} user=${payload.user_id ?? 'unknown'}`,
    );

    const itemId = extractMeliItemId(resource);

    const job = await MeliWebhookQueue.add(
      MeliWebhookJobs.PROCESS_NOTIFICATION,
      payload,
      {
        jobId: this.buildJobId(topic, resource),
        /**
         * Una publicacion que ya espera no vuelve a entrar. El job no lleva el
         * dato nuevo, solo dice "relee esta publicacion", asi que con uno en
         * espera alcanza para todos los avisos del mismo MLA. El 16/12/2026
         * eran 2,13 millones de avisos para 967.703 publicaciones.
         *
         * Los avisos de precio llevan su propia marca: ademas de releer la
         * publicacion piden el precio que paga el comprador. Con una sola
         * marca, un aviso de promo que llegaba con uno de stock en espera se
         * descartaba y la promo no se pedia nunca. Asi una publicacion tiene
         * como mucho dos jobs en espera: uno general y uno de precio.
         *
         * BullMQ devuelve el job que ya esperaba: `job_id` puede ser el de un
         * aviso anterior.
         */
        ...(itemId && {
          deduplication: {
            id: MELI_PRICE_TOPICS.has(topic) ? `${itemId}:price` : itemId,
            ttl: WAITING_MARK_TTL_MS,
          },
        }),
        attempts: 8,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
        removeOnComplete: true,
        removeOnFail: QUEUE_RETENTION.removeOnFail,
      },
    );

    return {
      status: 'queued',
      job_id: job.id,
    };
  }

  /**
   * El id lleva sufijo unico a proposito.
   *
   * Con un id deterministico, BullMQ descarta en silencio cualquier `add` cuyo
   * id ya exista. Un job que agoto sus 8 intentos queda en `failed` y bloquea
   * para siempre toda notificacion futura de ese mismo item: el ítem deja de
   * actualizarse y no hay ningun error que lo delate.
   *
   * Los repetidos se evitan con `deduplication`, que a diferencia del id se
   * libera cuando el worker toma el job y por eso no bloquea a los fallidos.
   */
  private buildJobId(topic: string, resource: string): string {
    const base = `meli-webhook-${topic}-${resource.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

    return `${base}-${Date.now()}-${(this.sequence = (this.sequence + 1) % 1_000_000)}`;
  }

  private sequence = 0;

  private getRequiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${field} is required`);
    }

    return value.trim();
  }

  private getOptionalStringOrNumber(
    value: unknown,
  ): string | number | undefined {
    if (typeof value === 'string' || typeof value === 'number') {
      return value;
    }

    return undefined;
  }
}
