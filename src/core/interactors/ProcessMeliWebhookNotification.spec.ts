/**
 * El proxy de Mercado Libre contesta 200 con [] cuando no consigue el dato,
 * entre el 20% y el 28% de las veces. Antes eso se tomaba como "ninguna de
 * estas publicaciones existe" y el job se daba por exitoso: 1.357.918 ids
 * perdidos sobre 9.268.589 en los logs del droplet, sin un solo error.
 *
 * Lo que fija este test es la distincion que hace el arreglo: un chunk entero
 * vacio se reintenta, una respuesta parcial no.
 */

// Los estaticos de la clase leen process.env cuando se define la clase, asi
// que esto va antes del require de abajo.
process.env.MELI_BULK_CHUNK_SIZE = '2';
process.env.MELI_WEBHOOK_BATCH_SIZE = '4';
process.env.MELI_WEBHOOK_BATCH_WAIT_MS = '5';

jest.mock(
  'src/app/drivers/repositories/processBull/catalogBackfill/CatalogBackfill.queue',
  () => ({
    CatalogBackfillQueue: { add: jest.fn().mockResolvedValue(undefined) },
    CatalogBackfillJobs: { SYNC_ORDERS_FOR_ITEM: 'sync-orders-for-item' },
  }),
);

jest.mock(
  'src/app/drivers/repositories/processBull/queue.retention',
  () => ({ QUEUE_RETENTION: { removeOnFail: false } }),
);

jest.mock(
  'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.logger',
  () => ({
    MeliWebhookLogger: {
      received: jest.fn(),
      processing: jest.fn(),
      error: jest.fn(),
    },
  }),
);

const { ProcessMeliWebhookNotification } =
  require('./ProcessMeliWebhookNotification') as typeof import('./ProcessMeliWebhookNotification');

type Product = { id: string; seller_id?: number; soldQuantity?: number };

/** Una notificacion de las que manda Mercado Libre. */
const notification = (itemId: string) =>
  ({ topic: 'items', resource: `/items/${itemId}`, user_id: 1 }) as never;

/**
 * Arma el interactor con un cliente HTTP que responde por chunk segun el mapa
 * que se le pasa, indexado por el primer id del chunk.
 */
function build(responses: Record<string, Product[] | Error>) {
  const upserted: Product[] = [];
  const httpClient = {
    get: jest.fn(async (_path: string, config?: { params?: { ids: string } }) => {
      const ids = (config?.params?.ids ?? '').split(',');
      const answer = responses[ids[0]];
      if (answer instanceof Error) throw answer;
      return answer ?? [];
    }),
  };
  const repository = {
    upsertProducts: jest.fn(async (products: Product[]) => {
      upserted.push(...products);
    }),
  };

  const interactor = new ProcessMeliWebhookNotification(
    httpClient as never,
    repository as never,
  );

  return { interactor, httpClient, repository, upserted };
}

/** Corre las cuatro notificaciones de un lote y dice cual fallo. */
async function run(
  interactor: InstanceType<typeof ProcessMeliWebhookNotification>,
  ids: string[],
) {
  const settled = await Promise.allSettled(
    ids.map((id) => interactor.execute(notification(id))),
  );
  return settled.map((r) => r.status);
}

describe('ProcessMeliWebhookNotification · respuesta vacia del bulk', () => {
  const ids = ['MLA1', 'MLA2', 'MLA3', 'MLA4'];

  it('reintenta los ids de un chunk que vuelve entero vacio', async () => {
    const { interactor, upserted } = build({
      MLA1: [{ id: 'MLA1' }, { id: 'MLA2' }],
      MLA3: [], // el proxy no consiguio el dato
    });

    expect(await run(interactor, ids)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected',
    ]);
    expect(upserted.map((p) => p.id)).toEqual(['MLA1', 'MLA2']);
  });

  it('no reintenta una respuesta parcial, donde la ausencia es ambigua', async () => {
    const { interactor, upserted } = build({
      MLA1: [{ id: 'MLA1' }], // falta MLA2 entre otros que si vinieron
      MLA3: [{ id: 'MLA3' }, { id: 'MLA4' }],
    });

    expect(await run(interactor, ids)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    expect(upserted.map((p) => p.id)).toEqual(['MLA1', 'MLA3', 'MLA4']);
  });

  it('sigue reintentando cuando la llamada falla a nivel HTTP', async () => {
    const { interactor } = build({
      MLA1: [{ id: 'MLA1' }, { id: 'MLA2' }],
      MLA3: new Error('502 Bad Gateway'),
    });

    expect(await run(interactor, ids)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected',
    ]);
  });

  it('no escribe nada cuando todos los chunks vuelven vacios', async () => {
    const { interactor, repository } = build({ MLA1: [], MLA3: [] });

    expect(await run(interactor, ids)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(repository.upsertProducts).not.toHaveBeenCalled();
  });
});
