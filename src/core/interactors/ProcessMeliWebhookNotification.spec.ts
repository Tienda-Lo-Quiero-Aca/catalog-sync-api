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

jest.mock('src/app/drivers/repositories/processBull/queue.retention', () => ({
  QUEUE_RETENTION: { removeOnFail: false },
}));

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
type SalePrice = { id: string; amount: number; regularAmount: number | null };

/** Una notificacion de las que manda Mercado Libre. */
const notification = (itemId: string) =>
  ({ topic: 'items', resource: `/items/${itemId}`, user_id: 1 }) as never;

/**
 * Arma el interactor con un cliente HTTP que responde por chunk segun el mapa
 * que se le pasa, indexado por el primer id del chunk.
 */
function build(
  responses: Record<string, Product[] | Error>,
  withDescription: string[] | Error = [],
  salePrices: Record<string, SalePrice[] | Error> = {},
) {
  const upserted: Product[] = [];
  const httpClient = {
    get: jest.fn(
      async (path: string, config?: { params?: { ids: string } }) => {
        const ids = (config?.params?.ids ?? '').split(',');
        const answer =
          path === '/meli/products/sale-prices'
            ? salePrices[ids[0]]
            : responses[ids[0]];
        if (answer instanceof Error) throw answer;
        return answer ?? [];
      },
    ),
  };
  const repository = {
    // El segundo argumento son las opciones del upsert (keepDescriptionFor)
    upsertProducts: jest.fn(async (...args: [Product[], unknown?]) => {
      upserted.push(...args[0]);
    }),
    updateSalePrices: jest.fn<Promise<void>, [SalePrice[]]>(() =>
      Promise.resolve(),
    ),
    findItemIdsWithDescription: jest.fn(() =>
      withDescription instanceof Error
        ? Promise.reject(withDescription)
        : Promise.resolve(new Set(withDescription)),
    ),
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

describe('ProcessMeliWebhookNotification · descripcion solo para items nuevos', () => {
  const ids = ['MLA1', 'MLA2', 'MLA3', 'MLA4'];
  const all = {
    MLA1: [{ id: 'MLA1' }, { id: 'MLA2' }],
    MLA3: [{ id: 'MLA3' }, { id: 'MLA4' }],
    MLA2: [{ id: 'MLA2' }, { id: 'MLA4' }],
  };
  const requests = (httpClient: { get: jest.Mock }) =>
    httpClient.get.mock.calls.map(
      ([, config]) => (config as { params: Record<string, string> }).params,
    );

  it('pide sin descripcion los items que ya la tienen guardada', async () => {
    const { interactor, httpClient } = build(all, ['MLA2', 'MLA4']);

    await run(interactor, ids);

    expect(requests(httpClient)).toEqual([
      { ids: 'MLA1,MLA3' },
      { ids: 'MLA2,MLA4', includeDescription: 'false' },
    ]);
  });

  it('le dice al upsert que conserve la descripcion de esos items', async () => {
    const { interactor, repository } = build(all, ['MLA2', 'MLA4']);

    await run(interactor, ids);

    const options = repository.upsertProducts.mock.calls[0][1] as {
      keepDescriptionFor: Set<string>;
    };
    expect([...options.keepDescriptionFor]).toEqual(['MLA2', 'MLA4']);
  });

  it('si ninguno la tiene, los pide todos con descripcion como antes', async () => {
    const { interactor, httpClient } = build(all, []);

    await run(interactor, ids);

    expect(requests(httpClient)).toEqual([
      { ids: 'MLA1,MLA2' },
      { ids: 'MLA3,MLA4' },
    ]);
  });

  it('si la consulta falla, pide todas las descripciones y no conserva nada', async () => {
    const { interactor, httpClient, repository } = build(
      all,
      new Error('pool timeout'),
    );

    expect(await run(interactor, ids)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    expect(requests(httpClient)).toEqual([
      { ids: 'MLA1,MLA2' },
      { ids: 'MLA3,MLA4' },
    ]);
    const options = repository.upsertProducts.mock.calls[0][1] as {
      keepDescriptionFor: Set<string>;
    };
    expect(options.keepDescriptionFor.size).toBe(0);
  });
});

describe('ProcessMeliWebhookNotification · precio que paga el comprador', () => {
  const priceNotification = (itemId: string) =>
    ({
      topic: 'items_prices',
      resource: `/items/${itemId}/prices`,
      user_id: 1,
    }) as never;
  const offerNotification = (itemId: string) =>
    ({
      topic: 'public_offers',
      resource: `/seller-promotions/offers/OFFER-${itemId}-1`,
      user_id: 1,
    }) as never;
  const salePriceCalls = (httpClient: { get: jest.Mock }) =>
    httpClient.get.mock.calls
      .filter(([path]) => path === '/meli/products/sale-prices')
      .map(([, config]) => (config as { params: { ids: string } }).params.ids);
  const bulk = {
    MLA1: [{ id: 'MLA1' }, { id: 'MLA2' }],
    MLA3: [{ id: 'MLA3' }, { id: 'MLA4' }],
  };

  it('lo pide solo para los avisos de precio o promo, y lo guarda', async () => {
    const promo = { id: 'MLA2', amount: 90, regularAmount: 100 };
    const { interactor, httpClient, repository } = build(bulk, [], {
      MLA2: [promo, { id: 'MLA3', amount: 50, regularAmount: null }],
    });

    const settled = await Promise.allSettled([
      interactor.execute(notification('MLA1')),
      interactor.execute(priceNotification('MLA2')),
      interactor.execute(offerNotification('MLA3')),
      interactor.execute(notification('MLA4')),
    ]);

    expect(settled.map((r) => r.status)).toEqual(Array(4).fill('fulfilled'));
    expect(salePriceCalls(httpClient)).toEqual(['MLA2,MLA3']);
    expect(repository.updateSalePrices).toHaveBeenCalledWith([
      promo,
      { id: 'MLA3', amount: 50, regularAmount: null },
    ]);
  });

  it('no lo pide en un lote solo de avisos items', async () => {
    const { interactor, httpClient, repository } = build(bulk);

    await run(interactor, ['MLA1', 'MLA2', 'MLA3', 'MLA4']);

    expect(salePriceCalls(httpClient)).toEqual([]);
    expect(repository.updateSalePrices).not.toHaveBeenCalled();
  });

  it('si falla, reintenta solo el aviso de precio: el de stock del mismo MLA ya quedo guardado', async () => {
    // Tres MLAs distintos: los chunks de 2 son [MLA1, MLA3] y [MLA4]
    const { interactor, upserted } = build(
      { MLA1: [{ id: 'MLA1' }, { id: 'MLA3' }], MLA4: [{ id: 'MLA4' }] },
      [],
      { MLA1: new Error('502 Bad Gateway') },
    );

    const settled = await Promise.allSettled([
      interactor.execute(notification('MLA1')),
      interactor.execute(priceNotification('MLA1')),
      interactor.execute(notification('MLA3')),
      interactor.execute(notification('MLA4')),
    ]);

    expect(settled.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    expect(upserted.map((p) => p.id)).toContain('MLA1');
  });

  it('si falla el guardado, tambien se reintenta el aviso de precio', async () => {
    const { interactor, repository } = build(bulk, [], {
      MLA2: [{ id: 'MLA2', amount: 90, regularAmount: 100 }],
    });
    repository.updateSalePrices.mockRejectedValueOnce(
      new Error('column "sale_price" does not exist'),
    );

    const settled = await Promise.allSettled([
      interactor.execute(notification('MLA1')),
      interactor.execute(priceNotification('MLA2')),
      interactor.execute(notification('MLA3')),
      interactor.execute(notification('MLA4')),
    ]);

    expect(settled.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
  });

  it('no lo pide para una publicacion cuyo bulk fallo: ese aviso ya se reintenta entero', async () => {
    const { interactor, httpClient } = build({
      MLA1: [{ id: 'MLA1' }, { id: 'MLA2' }],
      MLA3: new Error('502 Bad Gateway'),
    });

    const settled = await Promise.allSettled([
      interactor.execute(notification('MLA1')),
      interactor.execute(notification('MLA2')),
      interactor.execute(priceNotification('MLA3')),
      interactor.execute(notification('MLA4')),
    ]);

    expect(settled.map((r) => r.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected',
    ]);
    expect(salePriceCalls(httpClient)).toEqual([]);
  });
});
