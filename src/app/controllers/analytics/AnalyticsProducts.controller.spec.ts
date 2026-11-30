import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { AnalyticsProductsController } from './AnalyticsProducts.controller';
import type { AnalyticsService } from 'src/app/services/analytics/AnalyticsService';

type ExportArgs = Parameters<AnalyticsService['exportProductPerformance']>;

class FakeResponse extends EventEmitter {
  chunks: string[] = [];
  statusCode = 0;
  headers: Record<string, string> = {};
  headersSent = false;
  ended = false;
  destroyed = false;
  jsonBody: unknown = null;

  status(code: number) {
    this.statusCode = code;
    return this;
  }
  setHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
    return this;
  }
  write(chunk: string) {
    this.headersSent = true;
    this.chunks.push(chunk);
    return true;
  }
  end(chunk?: string) {
    if (chunk) this.chunks.push(chunk);
    this.ended = true;
  }
  json(body: unknown) {
    this.jsonBody = body;
  }
  destroy() {
    this.destroyed = true;
  }
  lines() {
    return this.chunks
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

const controllerWith = (
  impl: (...args: ExportArgs) => Promise<number>,
): AnalyticsProductsController =>
  new AnalyticsProductsController({
    exportProductPerformance: jest.fn(impl),
  } as unknown as AnalyticsService);

describe('AnalyticsProductsController.performanceExport', () => {
  it('manda meta, una linea por producto y la linea end', async () => {
    const controller = controllerWith(async (_query, onTotal, onRows) => {
      await onTotal(3);
      await onRows([{ item_id: 'MLA1' }, { item_id: 'MLA2' }]);
      await onRows([{ item_id: 'MLA3' }]);
      return 3;
    });
    const res = new FakeResponse();

    await controller.performanceExport({}, res as unknown as Response);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/x-ndjson');
    expect(res.lines()).toEqual([
      { meta: { total: 3 } },
      { item_id: 'MLA1' },
      { item_id: 'MLA2' },
      { item_id: 'MLA3' },
      { end: { count: 3 } },
    ]);
  });

  it('si falla antes de empezar responde un error JSON', async () => {
    const controller = controllerWith(async () => {
      throw new Error('fields no reconoce: foo');
    });
    const res = new FakeResponse();

    await controller.performanceExport({}, res as unknown as Response);

    expect(res.statusCode).toBe(500);
    expect(res.jsonBody).toMatchObject({ message: 'fields no reconoce: foo' });
  });

  it('si falla a mitad de camino corta sin la linea end', async () => {
    const controller = controllerWith(async (_query, onTotal, onRows) => {
      await onTotal(2);
      await onRows([{ item_id: 'MLA1' }]);
      throw new Error('se cayo la base');
    });
    const res = new FakeResponse();

    await controller.performanceExport({}, res as unknown as Response);

    expect(res.destroyed).toBe(true);
    expect(res.lines().some((line) => 'end' in line)).toBe(false);
  });

  it('deja de leer si el cliente se desconecta', async () => {
    let batches = 0;
    const res = new FakeResponse();
    const controller = controllerWith(async (_query, onTotal, onRows) => {
      await onTotal(10);
      for (let i = 0; i < 5; i++) {
        batches += 1;
        if (i === 1) res.emit('close');
        if (!(await onRows([{ item_id: `MLA${i}` }]))) break;
      }
      return batches;
    });

    await controller.performanceExport({}, res as unknown as Response);

    expect(batches).toBe(2);
    expect(res.ended).toBe(false);
  });
});
