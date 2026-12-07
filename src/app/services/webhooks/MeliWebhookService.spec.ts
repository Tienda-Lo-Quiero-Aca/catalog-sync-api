/**
 * El filtro de topics vive en el encolado y no en el worker. Antes se
 * encolaba todo y el interactor descartaba lo que no sabia procesar: esos
 * jobs ocupaban memoria en Redis igual. En el incidente del 5/12/2026 eran
 * el 32% de 4,09 millones de jobs en espera, con el Redis al 100%.
 */
const add = jest.fn().mockResolvedValue({ id: 'job-1' });

jest.mock(
  'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.queue',
  () => ({
    MELI_WEBHOOK_QUEUE_NAME: 'meli-webhooks',
    MeliWebhookJobs: { PROCESS_NOTIFICATION: 'process-meli-notification' },
    MeliWebhookQueue: { add },
  }),
);

import { BadRequestException } from '@nestjs/common';
import { MeliWebhookService } from 'src/app/services/webhooks/MeliWebhookService';

const notification = (topic: string, resource: string) => ({
  topic,
  resource,
  user_id: 1757836744,
  application_id: 7935324358485922,
});

describe('MeliWebhookService · filtro de topics al encolar', () => {
  let service: MeliWebhookService;

  beforeEach(() => {
    add.mockClear();
    service = new MeliWebhookService();
  });

  it.each(['items', 'items_prices', 'public_offers'])(
    'encola %s, que obliga a releer la publicacion',
    async (topic) => {
      const result = await service.enqueueNotification(
        notification(topic, '/items/MLA1775869553'),
      );

      expect(add).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ status: 'queued', job_id: 'job-1' });
    },
  );

  it.each([
    'price_suggestion',
    'public_candidates',
    'stock-locations',
    'user_products_families',
    'questions',
  ])('descarta %s sin tocar Redis', async (topic) => {
    const result = await service.enqueueNotification(
      notification(topic, '/items/MLA1775869553'),
    );

    expect(add).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'ignored', topic });
  });

  it('valida el body antes de decidir, para no responder 200 a un payload roto', async () => {
    await expect(
      service.enqueueNotification({ resource: '/items/X' }),
    ).rejects.toThrow(BadRequestException);
    expect(add).not.toHaveBeenCalled();
  });
});
