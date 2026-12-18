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
});
