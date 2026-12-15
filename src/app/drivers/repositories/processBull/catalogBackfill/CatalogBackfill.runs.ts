import { CatalogBackfillQueue } from './CatalogBackfill.queue';

const LAST_RUN_KEY = 'catalog-sync:backfill:last-run';
const LAST_RUN_TTL_SECONDS = 30 * 24 * 60 * 60;

export type CatalogBackfillRun = {
  runId: string;
  startedAt: string;
  scanFinishedAt: string | null;
  itemsScanned: number;
  itemsTotal: number | null;
  detailChunks: number;
  detailChunkSize: number;
};

/**
 * Guarda el avance de la corrida fuera del job de scan.
 *
 * El job terminado se borra solo (QUEUE_RETENTION) y los lotes de detalle
 * siguen horas despues: sin esto no hay contra que medir cuanto falta.
 * Es informativo, asi que un error aca nunca corta el scan.
 */
export async function saveLastRun(run: CatalogBackfillRun): Promise<void> {
  try {
    const client = await CatalogBackfillQueue.client;
    await client.set(
      LAST_RUN_KEY,
      JSON.stringify(run),
      'EX',
      LAST_RUN_TTL_SECONDS,
    );
  } catch (error) {
    console.error('[CatalogBackfill] no se pudo guardar el avance', error);
  }
}

export async function readLastRun(): Promise<CatalogBackfillRun | null> {
  const client = await CatalogBackfillQueue.client;
  const saved = await client.get(LAST_RUN_KEY);

  return saved ? (JSON.parse(saved) as CatalogBackfillRun) : null;
}
