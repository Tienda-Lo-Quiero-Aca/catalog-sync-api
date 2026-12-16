import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { ClassicPriceChange } from 'src/core/entitis/update-catalog-meli/ClassicPriceChange';
import { notifyClassicPriceChanges as notify } from './ClassicPriceChangesNotifier';

type Received = {
  headers: IncomingMessage['headers'];
  body: { items: ClassicPriceChange[]; sourceProcess: string };
};

const change = (n: number): ClassicPriceChange => ({
  itemId: `MLA${n}`,
  price: 100 + n,
  originalPrice: null,
  status: 'active',
  stock: n,
  sku: `SKU-${n}`,
});

describe('notifyClassicPriceChanges', () => {
  let server: Server;
  let received: Received[];
  let status: number;
  const env = { ...process.env };

  beforeEach(async () => {
    received = [];
    status = 202;
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        received.push({
          headers: req.headers,
          body: JSON.parse(raw) as Received['body'],
        });
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: status < 400 }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    process.env.UPDATE_CATALOG_MELI_BASE_URL = `http://127.0.0.1:${port}`;
    process.env.UPDATE_CATALOG_MELI_API_KEY = 'test-key';
    process.env.UPDATE_CATALOG_MELI_SELLER_ID = '1757836744';
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    process.env = { ...env };
    jest.restoreAllMocks();
    await new Promise((r) => server.close(r));
  });

  it('manda los avisos con la api key, en lotes de hasta 500', async () => {
    await notify(Array.from({ length: 501 }, (_, i) => change(i + 1)));

    expect(received).toHaveLength(2);
    expect(received[0].headers['x-api-key']).toBe('test-key');
    expect(received[0].body.sourceProcess).toBe('catalog-sync-api');
    expect(received[0].body.items).toHaveLength(500);
    expect(received[1].body.items).toEqual([change(501)]);
  });

  it('no tira si update-catalog-meli falla: solo loguea', async () => {
    status = 500;
    await expect(notify([change(1)])).resolves.toBeUndefined();
    expect(received).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('send failed items=1 first=MLA1'),
      undefined,
    );
  });

  it('no tira si update-catalog-meli no esta levantado', async () => {
    process.env.UPDATE_CATALOG_MELI_BASE_URL = 'http://127.0.0.1:1';
    await expect(notify([change(1)])).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });

  it('apagado sin URL o API key: no manda nada', async () => {
    delete process.env.UPDATE_CATALOG_MELI_API_KEY;
    await notify([change(1)]);
    expect(received).toHaveLength(0);
  });

  it('apagado sin seller id: no avisa de todos los vendedores', async () => {
    delete process.env.UPDATE_CATALOG_MELI_SELLER_ID;
    await notify([change(1)]);
    expect(received).toHaveLength(0);
  });
});
