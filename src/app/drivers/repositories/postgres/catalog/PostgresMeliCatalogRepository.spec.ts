import { Pool } from 'pg';
import { MeliBulkProduct } from 'src/core/adapters/postgres/catalog/IUpsertMeliCatalogRepository';
import { notifyClassicPriceChanges } from 'src/core/drivers/update-catalog-meli/ClassicPriceChangesNotifier';
import { PostgresMeliCatalogRepository } from './PostgresMeliCatalogRepository';

jest.mock(
  'src/core/drivers/update-catalog-meli/ClassicPriceChangesNotifier',
  () => ({
    ClassicPriceChangesLogger: { info: jest.fn(), error: jest.fn() },
    notifyClassicPriceChanges: jest.fn().mockResolvedValue(undefined),
  }),
);

const SELLER = 1757836744;

type Row = Record<string, unknown>;

const row = (overrides: Row): Row => ({
  seller_id: String(SELLER),
  item_id: 'MLA1',
  listing_type_id: 'gold_special',
  price: '1000',
  original_price: null,
  seller_sku: 'SKU-1',
  seller_custom_field: null,
  status: 'active',
  stock: 5,
  price_changed: false,
  original_price_changed: false,
  ...overrides,
});

const premium = (overrides: Row = {}) =>
  row({ item_id: 'MLA9', listing_type_id: 'gold_pro', ...overrides });

const product = (saved: Row): MeliBulkProduct =>
  ({
    id: saved.item_id,
    seller_id: SELLER,
    listingTypeId: saved.listing_type_id,
  }) as MeliBulkProduct;

/** Pool falso: `saved` es lo que devuelve el upsert, `previous` lo que habia */
const build = (saved: Row[], previous: Row[], classics: Row[] | Error) => {
  const pending = [...saved];
  const lookups: unknown[][] = [];
  const client = {
    query: (sql: string) => {
      if (/INSERT INTO meli_items \(/.test(sql)) {
        return Promise.resolve({ rows: [pending.shift()] });
      }
      if (/SELECT item_id, status, stock/.test(sql)) {
        return Promise.resolve({ rows: previous });
      }
      return Promise.resolve({ rows: [] });
    },
    release: () => undefined,
  };
  const pool = {
    connect: () => Promise.resolve(client),
    query: (_sql: string, params: unknown[]) => {
      lookups.push(params);
      return classics instanceof Error
        ? Promise.reject(classics)
        : Promise.resolve({ rows: classics });
    },
  };
  return {
    repository: new PostgresMeliCatalogRepository(pool as unknown as Pool),
    products: saved.map(product),
    lookups,
  };
};

describe('PostgresMeliCatalogRepository: aviso cuando vuelve una premium', () => {
  const env = { ...process.env };
  const notify = jest.mocked(notifyClassicPriceChanges);

  beforeEach(() => {
    notify.mockClear();
    process.env.UPDATE_CATALOG_MELI_BASE_URL = 'http://localhost';
    process.env.UPDATE_CATALOG_MELI_API_KEY = 'test-key';
    process.env.UPDATE_CATALOG_MELI_SELLER_ID = String(SELLER);
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('avisa la clasica del SKU aunque no haya cambiado', async () => {
    const { repository, products, lookups } = build(
      [premium()],
      [premium({ status: 'under_review' })],
      [row({})],
    );

    await repository.upsertProducts(products);

    expect(lookups).toEqual([[SELLER, ['SKU-1'], 'gold_special']]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith([
      expect.objectContaining({ itemId: 'MLA1', sku: 'SKU-1', price: 1000 }),
    ]);
  });

  it('no busca ni avisa si la premium ya estaba activa o pausada', async () => {
    const { repository, products, lookups } = build(
      [premium()],
      [premium({ status: 'paused' })],
      [row({})],
    );

    await repository.upsertProducts(products);

    expect(lookups).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('no repite el aviso si la clasica cambio en el mismo lote', async () => {
    const { repository, products, lookups } = build(
      [premium(), row({ price_changed: true })],
      [premium({ status: 'closed' }), row({})],
      [row({})],
    );

    await repository.upsertProducts(products);

    expect(lookups).toEqual([]);
    expect(notify.mock.calls[0][0]).toHaveLength(1);
  });

  it('si falla la busqueda no tira y avisa igual los otros cambios', async () => {
    const { repository, products } = build(
      [premium(), row({ seller_sku: 'SKU-2', price_changed: true })],
      [premium({ status: 'closed' }), row({ seller_sku: 'SKU-2' })],
      new Error('db down'),
    );

    await expect(repository.upsertProducts(products)).resolves.toBeUndefined();
    expect(notify).toHaveBeenCalledWith([
      expect.objectContaining({ sku: 'SKU-2' }),
    ]);
  });

  it('con el aviso apagado no hace nada', async () => {
    delete process.env.UPDATE_CATALOG_MELI_API_KEY;
    const { repository, products, lookups } = build([premium()], [], [row({})]);

    await repository.upsertProducts(products);

    expect(lookups).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });
});
