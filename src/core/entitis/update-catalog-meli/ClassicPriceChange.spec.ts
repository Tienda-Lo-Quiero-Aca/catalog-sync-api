import {
  returningPremiumSku,
  toClassicPriceChange,
  UpsertedItemRow,
} from './ClassicPriceChange';

/** Una clasica cuyo precio acaba de cambiar; cada test pisa lo que le importa. */
const row = (overrides: Partial<UpsertedItemRow> = {}): UpsertedItemRow => ({
  seller_id: '1757836744',
  item_id: 'MLA123',
  listing_type_id: 'gold_special',
  price: '1000.50',
  original_price: null,
  seller_sku: 'SKU-1',
  seller_custom_field: 'CUSTOM-1',
  status: 'active',
  stock: 5,
  price_changed: true,
  original_price_changed: false,
  status_changed: false,
  stock_changed: false,
  ...overrides,
});

const SELLER = 1757836744;

describe('toClassicPriceChange', () => {
  it('arma el aviso con los numeros de Postgres convertidos y el seller_sku como sku', () => {
    expect(toClassicPriceChange(row(), SELLER)).toEqual({
      change: {
        itemId: 'MLA123',
        price: 1000.5,
        originalPrice: null,
        status: 'active',
        stock: 5,
        sku: 'SKU-1',
      },
    });
  });

  it('avisa cuando solo cambia original_price (entrar o salir de promo)', () => {
    const result = toClassicPriceChange(
      row({
        price_changed: false,
        original_price_changed: true,
        original_price: '1500',
      }),
      SELLER,
    );
    expect(result).toMatchObject({ change: { originalPrice: 1500 } });
  });

  it('avisa cuando solo cambia el estado o el stock', () => {
    expect(
      toClassicPriceChange(
        row({ price_changed: false, status_changed: true, status: 'paused' }),
        SELLER,
      ),
    ).toMatchObject({ change: { status: 'paused' } });
    expect(
      toClassicPriceChange(
        row({ price_changed: false, stock_changed: true, stock: 0 }),
        SELLER,
      ),
    ).toMatchObject({ change: { stock: 0 } });
  });

  it('manda stock invalido como null para no hacer rebotar el lote', () => {
    expect(toClassicPriceChange(row({ stock: -1 }), SELLER)).toMatchObject({
      change: { stock: null },
    });
    expect(toClassicPriceChange(row({ stock: null }), SELLER)).toMatchObject({
      change: { stock: null },
    });
  });

  it('usa seller_custom_field si no hay seller_sku, igual que by-sku', () => {
    expect(
      toClassicPriceChange(row({ seller_sku: null }), SELLER),
    ).toMatchObject({ change: { sku: 'CUSTOM-1' } });
  });

  it('no avisa premiums ni publicaciones sin cambio de precio', () => {
    expect(
      toClassicPriceChange(row({ listing_type_id: 'gold_pro' }), SELLER),
    ).toEqual({ skipped: 'not-classic' });
    expect(toClassicPriceChange(row({ price_changed: false }), SELLER)).toEqual(
      {
        skipped: 'unchanged',
      },
    );
  });

  it('solo avisa clasicas del vendedor configurado', () => {
    expect(toClassicPriceChange(row(), 999)).toEqual({
      skipped: 'other-seller',
    });
    expect('change' in toClassicPriceChange(row(), SELLER)).toBe(true);
  });

  it('saltea lo que update-catalog-meli rechazaria con 400', () => {
    expect(toClassicPriceChange(row({ price: null }), SELLER)).toEqual({
      skipped: 'invalid-price',
    });
    expect(toClassicPriceChange(row({ price: '0' }), SELLER)).toEqual({
      skipped: 'invalid-price',
    });
    expect(
      toClassicPriceChange(
        row({ seller_sku: '  ', seller_custom_field: null }),
        SELLER,
      ),
    ).toEqual({ skipped: 'missing-sku' });
    expect(toClassicPriceChange(row({ item_id: 'abc' }), SELLER)).toEqual({
      skipped: 'invalid-item-id',
    });
  });

  it('manda original_price en 0 como null para no hacer rebotar el lote', () => {
    expect(
      toClassicPriceChange(row({ original_price: '0' }), SELLER),
    ).toMatchObject({ change: { originalPrice: null } });
  });
});

describe('returningPremiumSku', () => {
  const premium = (overrides: Partial<UpsertedItemRow> = {}) =>
    row({ listing_type_id: 'gold_pro', ...overrides });

  it.each(['under_review', 'inactive', 'closed', null, undefined])(
    'devuelve el SKU de una premium que pasa de %s a activa o pausada',
    (previous) => {
      expect(returningPremiumSku(premium(), previous, SELLER)).toBe('SKU-1');
      expect(
        returningPremiumSku(premium({ status: 'paused' }), previous, SELLER),
      ).toBe('SKU-1');
    },
  );

  it.each(['active', 'paused'])(
    'no cuenta si ya estaba %s: lo cambia el propio update-catalog-meli',
    (previous) => {
      expect(returningPremiumSku(premium(), previous, SELLER)).toBeNull();
    },
  );

  it('no cuenta si no es premium, no vuelve, es de otro vendedor o no tiene SKU', () => {
    const from = 'under_review';
    expect(returningPremiumSku(row(), from, SELLER)).toBeNull();
    expect(
      returningPremiumSku(premium({ status: 'closed' }), from, SELLER),
    ).toBeNull();
    expect(
      returningPremiumSku(premium({ seller_id: '1' }), from, SELLER),
    ).toBeNull();
    expect(
      returningPremiumSku(
        premium({ seller_sku: null, seller_custom_field: ' ' }),
        from,
        SELLER,
      ),
    ).toBeNull();
  });
});
