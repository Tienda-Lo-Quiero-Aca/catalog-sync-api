import type { Pool } from 'pg';
import { PostgresAnalyticsRepository } from './PostgresAnalyticsRepository';

const row = (itemId: string) => ({
  item_id: itemId,
  sku: `SKU-${itemId}`,
  status: 'active',
  price: '1000.50',
  original_price: null,
  stock: 3,
});

const repositoryReturning = (rows: ReturnType<typeof row>[]) => {
  const query = jest.fn<Promise<{ rows: unknown[] }>, [string, unknown[]]>();
  query.mockResolvedValue({ rows });
  const repository = new PostgresAnalyticsRepository({
    query,
  } as unknown as Pool);
  return { repository, query };
};

describe('PostgresAnalyticsRepository.getClassicsPage', () => {
  it('pide limit + 1 y, si vienen, devuelve limit con nextCursor', async () => {
    const { repository, query } = repositoryReturning([
      row('MLA1'),
      row('MLA2'),
      row('MLA3'),
    ]);

    const page = await repository.getClassicsPage({
      sellerId: 1,
      limit: 2,
      afterItemId: 'MLA0',
    });

    expect(query.mock.calls[0][1]).toEqual([1, 'MLA0', 3]);
    expect(page.count).toBe(2);
    expect(page.nextCursor).toBe('MLA2');
    expect(page.items.map((item) => item.itemId)).toEqual(['MLA1', 'MLA2']);
    expect(page.items[0]).toEqual({
      itemId: 'MLA1',
      sku: 'SKU-MLA1',
      price: 1000.5,
      originalPrice: null,
      status: 'active',
      stock: 3,
    });
  });

  it('en la ultima pagina nextCursor es null', async () => {
    const { repository, query } = repositoryReturning([row('MLA1')]);

    const page = await repository.getClassicsPage({ sellerId: 1, limit: 2 });

    expect(query.mock.calls[0][1]).toEqual([1, null, 3]);
    expect(page.count).toBe(1);
    expect(page.nextCursor).toBeNull();
  });

  it('una pagina justa de limit tambien es la ultima', async () => {
    const { repository } = repositoryReturning([row('MLA1'), row('MLA2')]);

    const page = await repository.getClassicsPage({ sellerId: 1, limit: 2 });

    expect(page.count).toBe(2);
    expect(page.nextCursor).toBeNull();
  });
});

describe('PostgresAnalyticsRepository.getClassicsPage filtros de fecha', () => {
  const sqlOf = (query: jest.Mock<unknown, [string, unknown[]]>) =>
    query.mock.calls[0][0];

  it('sin filtros no agrega ninguna condicion de fecha', async () => {
    const { repository, query } = repositoryReturning([]);

    await repository.getClassicsPage({ sellerId: 1, limit: 2 });

    expect(sqlOf(query)).not.toMatch(/updated_at/);
    expect(query.mock.calls[0][1]).toEqual([1, null, 3]);
  });

  it('updatedSince filtra por updated_at', async () => {
    const { repository, query } = repositoryReturning([]);

    await repository.getClassicsPage({
      sellerId: 1,
      limit: 2,
      updatedSince: '2026-12-20T00:00:00Z',
    });

    expect(sqlOf(query)).toMatch(/AND \(i\.updated_at >= \$4::timestamptz\)/);
    expect(query.mock.calls[0][1]).toEqual([
      1,
      null,
      3,
      '2026-12-20T00:00:00Z',
    ]);
  });

  it('priceUpdatedSince mira price_updated_at y original_price_updated_at', async () => {
    const { repository, query } = repositoryReturning([]);

    await repository.getClassicsPage({
      sellerId: 1,
      limit: 2,
      priceUpdatedSince: '2026-12-20T00:00:00Z',
    });

    expect(sqlOf(query)).toMatch(
      /AND \(i\.price_updated_at >= \$4::timestamptz OR i\.original_price_updated_at >= \$4::timestamptz\)/,
    );
    expect(query.mock.calls[0][1]).toHaveLength(4);
  });

  it('los dos juntos se combinan con OR', async () => {
    const { repository, query } = repositoryReturning([]);

    await repository.getClassicsPage({
      sellerId: 1,
      limit: 2,
      updatedSince: '2026-12-19T00:00:00Z',
      priceUpdatedSince: '2026-12-20T00:00:00Z',
    });

    expect(sqlOf(query)).toMatch(
      /AND \(i\.updated_at >= \$4::timestamptz OR i\.price_updated_at >= \$5::timestamptz OR i\.original_price_updated_at >= \$5::timestamptz\)/,
    );
    expect(query.mock.calls[0][1]).toEqual([
      1,
      null,
      3,
      '2026-12-19T00:00:00Z',
      '2026-12-20T00:00:00Z',
    ]);
  });
});
