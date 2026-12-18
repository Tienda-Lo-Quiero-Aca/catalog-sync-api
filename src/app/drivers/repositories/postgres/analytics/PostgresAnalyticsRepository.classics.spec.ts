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
