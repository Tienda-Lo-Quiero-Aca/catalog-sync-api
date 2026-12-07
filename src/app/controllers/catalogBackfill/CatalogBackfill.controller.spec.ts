/**
 * Dos defectos del 07/12/2026, encontrados juntos:
 *
 * 1. `POST /internal/catalog-backfill/start` no pedia api key. El puerto 3001
 *    esta expuesto y un backfill completo encola del orden de 460.000 jobs,
 *    que es lo que llevo al Redis gestionado a su tope el 05/12/2026.
 * 2. El default de `detailChunkSize` era 50 contra una validacion que rechaza
 *    todo lo mayor a 20, asi que el endpoint devolvia 400 con el body vacio.
 *    Quedo tapado porque el ejemplo de Swagger manda 20 explicito.
 *
 * El primer test recorre las rutas del controller en vez de listarlas a mano,
 * para que un @Post nuevo sin guard rompa aca y no en produccion.
 */
const add = jest.fn().mockResolvedValue({ id: 'job-1' });

jest.mock(
  'src/app/drivers/repositories/processBull/catalogBackfill/CatalogBackfill.queue',
  () => ({
    CATALOG_BACKFILL_QUEUE_NAME: 'catalog-backfill',
    CatalogBackfillJobs: {
      SCAN_ITEMS: 'scan-items',
      SYNC_DETAILS_CHUNK: 'sync-details-chunk',
      SYNC_ORDERS_FOR_ITEM: 'sync-orders-for-item',
      SYNC_VISITS_FOR_ITEM: 'sync-visits-for-item',
      SYNC_VISITS_CHUNK: 'sync-visits-chunk',
      ENQUEUE_VISITS_REFRESH: 'enqueue-visits-refresh',
    },
    CatalogBackfillQueue: { add },
  }),
);

import { RequestMethod } from '@nestjs/common';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { CatalogBackfillController } from './CatalogBackfill.controller';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKey.guard';
import type { IMeliHttpClient } from 'src/core/adapters/mercadolibre-api/http/IMeliHttpClient';
import type { IUpsertMeliCatalogRepository } from 'src/core/adapters/postgres/catalog/IUpsertMeliCatalogRepository';
import {
  CatalogBackfillService,
  MAX_DETAIL_CHUNK_SIZE,
} from 'src/app/services/catalogBackfill/CatalogBackfillService';

type Route = {
  method: string;
  path: string;
  verb: RequestMethod;
  guards: unknown[];
  security: unknown[];
};

const routes = (): Route[] =>
  Object.getOwnPropertyNames(CatalogBackfillController.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => {
      const handler = CatalogBackfillController.prototype[
        name as keyof CatalogBackfillController
      ] as (...args: unknown[]) => unknown;

      return {
        method: name,
        path: Reflect.getMetadata('path', handler) as string,
        verb: Reflect.getMetadata('method', handler) as RequestMethod,
        guards: (Reflect.getMetadata('__guards__', handler) ?? []) as unknown[],
        security: (Reflect.getMetadata(DECORATORS.API_SECURITY, handler) ??
          []) as unknown[],
      };
    })
    .filter((route) => route.verb !== undefined);

describe('CatalogBackfillController · guard de api key', () => {
  it('todos los POST que encolan trabajo piden api key', () => {
    const posts = routes().filter((route) => route.verb === RequestMethod.POST);

    expect(posts.length).toBeGreaterThan(0);

    const abiertos = posts.filter(
      (route) => !route.guards.includes(InternalApiKeyGuard),
    );

    expect(abiertos.map((route) => route.path)).toEqual([]);
  });

  it('los POST tambien declaran la api key en Swagger', () => {
    const sinSecurity = routes()
      .filter((route) => route.verb === RequestMethod.POST)
      .filter(
        (route) =>
          !route.security.some(
            (entry) =>
              entry !== null &&
              typeof entry === 'object' &&
              'internal-api-key' in entry,
          ),
      );

    expect(sinSecurity.map((route) => route.path)).toEqual([]);
  });

  it('visits/health sigue abierto a proposito, para el monitor', () => {
    const health = routes().find((route) => route.path === 'visits/health');

    expect(health?.verb).toBe(RequestMethod.GET);
    expect(health?.guards).toEqual([]);
  });
});

describe('CatalogBackfillController · body vacio', () => {
  const findItemsMissingDetails = jest.fn();

  const controller = () =>
    new CatalogBackfillController(
      new CatalogBackfillService(
        {} as unknown as IMeliHttpClient,
        {
          findItemsMissingDetails,
        } as unknown as IUpsertMeliCatalogRepository,
      ),
    );

  beforeEach(() => {
    add.mockClear();
    findItemsMissingDetails.mockReset().mockResolvedValue([]);
  });

  it('el default de detailChunkSize no se pasa del tope', () => {
    expect(MAX_DETAIL_CHUNK_SIZE).toBe(20);
  });

  it('start con body vacio encola en vez de responder 400', async () => {
    const result = await controller().start({});

    expect(add).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: 'queued',
      limit: 50,
      detail_chunk_size: MAX_DETAIL_CHUNK_SIZE,
    });

    const [, payload] = add.mock.calls[0] as [
      string,
      { detailChunkSize: number },
    ];
    expect(payload.detailChunkSize).toBe(MAX_DETAIL_CHUNK_SIZE);
  });

  it('details/resume-missing con body vacio tampoco responde 400', async () => {
    const result = await controller().resumeMissingDetails({});

    expect(findItemsMissingDetails).toHaveBeenCalledWith(undefined);
    expect(result).toMatchObject({
      status: 'queued',
      detail_chunk_size: MAX_DETAIL_CHUNK_SIZE,
    });
  });
});
