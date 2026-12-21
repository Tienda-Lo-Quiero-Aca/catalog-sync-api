import { BadRequestException } from '@nestjs/common';
import { AnalyticsService } from './AnalyticsService';
import type { IAnalyticsRepository } from 'src/core/adapters/postgres/analytics/IAnalyticsRepository';

const serviceWith = () => {
  const getClassicsPage = jest.fn().mockResolvedValue({
    sellerId: 1,
    limit: 500,
    count: 0,
    nextCursor: null,
    items: [],
  });
  const service = new AnalyticsService({
    getClassicsPage,
  } as unknown as IAnalyticsRepository);
  return { service, getClassicsPage };
};

describe('AnalyticsService.getClassicsPage', () => {
  it('sin cursor ni limit pide la primera pagina de 500', async () => {
    const { service, getClassicsPage } = serviceWith();

    await service.getClassicsPage({ sellerId: '1757836744' });

    expect(getClassicsPage).toHaveBeenCalledWith({
      sellerId: 1757836744,
      limit: 500,
      afterItemId: undefined,
      updatedSince: undefined,
      priceUpdatedSince: undefined,
    });
  });

  it('pasa el cursor y el limit', async () => {
    const { service, getClassicsPage } = serviceWith();

    await service.getClassicsPage({
      sellerId: '1757836744',
      cursor: ' MLA123 ',
      limit: '1000',
    });

    expect(getClassicsPage).toHaveBeenCalledWith({
      sellerId: 1757836744,
      limit: 1000,
      afterItemId: 'MLA123',
      updatedSince: undefined,
      priceUpdatedSince: undefined,
    });
  });

  it.each([undefined, '', 'abc', '0', '-5'])(
    'rechaza sellerId %p',
    (sellerId) => {
      const { service } = serviceWith();
      expect(() => service.getClassicsPage({ sellerId })).toThrow(
        BadRequestException,
      );
    },
  );

  it.each(['0', '1001', '2.5', 'abc'])('rechaza limit %p', (limit) => {
    const { service } = serviceWith();
    expect(() =>
      service.getClassicsPage({ sellerId: '1757836744', limit }),
    ).toThrow(BadRequestException);
  });

  it('pasa los filtros de fecha', async () => {
    const { service, getClassicsPage } = serviceWith();

    await service.getClassicsPage({
      sellerId: '1757836744',
      updatedSince: '2026-12-19',
      priceUpdatedSince: '2026-12-20T00:00:00-03:00',
    });

    expect(getClassicsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        updatedSince: '2026-12-19',
        priceUpdatedSince: '2026-12-20T00:00:00-03:00',
      }),
    );
  });

  it.each(['updatedSince', 'priceUpdatedSince'])(
    'rechaza %s invalido',
    (field) => {
      const { service } = serviceWith();
      expect(() =>
        service.getClassicsPage({ sellerId: '1757836744', [field]: 'ayer' }),
      ).toThrow(BadRequestException);
    },
  );
});
