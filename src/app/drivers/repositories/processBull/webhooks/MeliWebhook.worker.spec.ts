type Processor = (job: unknown) => Promise<void>;
let processor: Processor;

jest.mock('bullmq', () => ({
  Worker: jest.fn((_name: string, fn: Processor) => {
    processor = fn;
    return { on: jest.fn() };
  }),
}));
jest.mock('src/app/drivers/redis/bullmq.connection', () => ({
  bullmqConnection: {},
}));
jest.mock('./MeliWebhook.queue', () => ({
  MELI_WEBHOOK_QUEUE_NAME: 'meli-webhooks',
  MeliWebhookJobs: { PROCESS_NOTIFICATION: 'process-meli-notification' },
}));
jest.mock('src/core/interactors/ProcessMeliWebhookNotification', () => ({
  ProcessMeliWebhookNotification: class {},
}));

import { startMeliWebhookWorker } from './MeliWebhook.worker';

const job = (removeDeduplicationKey: jest.Mock) => ({
  id: 'job-1',
  name: 'process-meli-notification',
  data: { topic: 'items', resource: '/items/MLA1' },
  removeDeduplicationKey,
});

/**
 * Si la marca se soltara al terminar, un cambio que llega durante la lectura
 * se descartaria y esa publicacion quedaria vieja hasta el proximo aviso.
 */
describe('MeliWebhook.worker · suelta la marca antes de releer', () => {
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  it('primero suelta la marca y despues procesa', async () => {
    const steps: string[] = [];
    startMeliWebhookWorker({
      execute: () => Promise.resolve(void steps.push('relee')),
    } as never);

    await processor(
      job(jest.fn(() => Promise.resolve(steps.push('suelta') > 0))),
    );

    expect(steps).toEqual(['suelta', 'relee']);
  });

  it('si no puede soltarla falla sin procesar, asi el job se reintenta', async () => {
    const execute = jest.fn();
    startMeliWebhookWorker({ execute } as never);

    await expect(
      processor(job(jest.fn().mockRejectedValue(new Error('redis')))),
    ).rejects.toThrow('redis');
    expect(execute).not.toHaveBeenCalled();
  });
});
