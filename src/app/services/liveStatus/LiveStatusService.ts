import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { CatalogBackfillQueue } from 'src/app/drivers/repositories/processBull/catalogBackfill/CatalogBackfill.queue';
import type { CatalogBackfillScanPayload } from 'src/app/drivers/repositories/processBull/catalogBackfill/CatalogBackfill.queue';
import {
  CatalogBackfillRun,
  readLastRun,
} from 'src/app/drivers/repositories/processBull/catalogBackfill/CatalogBackfill.runs';
import { MeliWebhookQueue } from 'src/app/drivers/repositories/processBull/webhooks/MeliWebhook.queue';
import {
  breakdown,
  completedByHour,
  incomingPerMinute,
  jobsUntilRunEnds,
  minutesToDrain,
  QueueSample,
  ratePerMinute,
} from './live-status.helpers';

/** Varias pantallas abiertas comparten la misma lectura de Redis. */
const CACHE_MS = 10_000;
const SAMPLE_EVERY_MS = 30_000;
const SAMPLES_KEPT = 11; // 5 minutos
const IDS_PER_READ = 10_000;
/** Por encima de esto no se lista la cola: solo se informa el total. */
const MAX_IDS_LISTED = 200_000;
const RECENT_FAILURES = 10;
const ACTIVE_LISTED = 10;

@Injectable()
export class LiveStatusService implements OnModuleInit, OnModuleDestroy {
  private cached: { at: number; value: Promise<LiveStatus> } | null = null;
  private samples: QueueSample[] = [];
  private sampler?: NodeJS.Timeout;

  onModuleInit() {
    void this.sampleIncoming();
    this.sampler = setInterval(
      () => void this.sampleIncoming(),
      SAMPLE_EVERY_MS,
    );
    this.sampler.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sampler);
  }

  getStatus(): Promise<LiveStatus> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) {
      return this.cached.value;
    }

    const entry = { at: Date.now(), value: this.readStatus() };
    this.cached = entry;
    // Un error no se cachea: el siguiente pedido vuelve a intentar.
    entry.value.catch(() => {
      if (this.cached === entry) this.cached = null;
    });

    return entry.value;
  }

  private async readStatus() {
    const [webhooks, backfill, redis] = await Promise.all([
      this.readWebhooks(),
      this.readBackfill(),
      this.readRedisMemory(),
    ]);

    return {
      generated_at: new Date().toISOString(),
      webhooks,
      backfill,
      redis,
    };
  }

  private async readWebhooks() {
    const queue = await this.readQueue(MeliWebhookQueue);

    return {
      ...queue,
      incoming_per_minute: incomingPerMinute(this.samples),
      oldest_waiting_at: await this.oldestWaitingAt(
        MeliWebhookQueue,
        queue.paused,
      ),
      minutes_to_catch_up: queue.paused ? null : minutesToDrain(this.samples),
    };
  }

  private async readBackfill() {
    const queue = await this.readQueue(CatalogBackfillQueue);
    const listed = queue.waiting <= MAX_IDS_LISTED;
    const waitingIds = listed
      ? await this.waitingIds(CatalogBackfillQueue, queue.paused, queue.waiting)
      : [];

    return {
      ...queue,
      waiting_by_kind: listed ? breakdown(waitingIds) : null,
      run: listed ? await this.readRun(waitingIds, queue) : null,
    };
  }

  private async readRun(
    waitingIds: string[],
    queue: { paused: boolean; processed_per_minute: number | null },
  ) {
    const run =
      (await readLastRun()) ?? (await this.runFromScanJob(waitingIds));
    if (!run) return null;

    const prefix = `${run.runId}-details-`;
    const client = await CatalogBackfillQueue.client;
    const key = (type: string) => CatalogBackfillQueue.toKey(type);
    const [active, delayed, failed] = await Promise.all([
      client.lrange(key('active'), 0, -1),
      client.zrange(key('delayed'), 0, -1),
      client.zrange(key('failed'), 0, -1),
    ]);
    const count = (ids: string[]) =>
      ids.filter((id) => id.startsWith(prefix)).length;

    const pending = count(waitingIds) + count(active) + count(delayed);
    const failedChunks = count(failed);
    const scanning = run.scanFinishedAt === null;
    const scanFailed = scanning && failed.includes(`${run.runId}-scan`);
    // Mientras el scan sigue, el total se estima con el tamaño del catalogo.
    const total =
      scanning && run.itemsTotal
        ? Math.max(
            run.detailChunks,
            Math.ceil(run.itemsTotal / run.detailChunkSize),
          )
        : run.detailChunks;
    const done = Math.max(0, run.detailChunks - pending - failedChunks);
    const rate = queue.processed_per_minute;
    const jobsAhead = jobsUntilRunEnds(waitingIds, run.runId);

    return {
      run_id: run.runId,
      started_at: run.startedAt,
      status: scanFailed
        ? 'scan_failed'
        : scanning
          ? 'scanning'
          : pending > 0
            ? 'syncing'
            : 'finished',
      scan: {
        items: run.itemsScanned,
        total: run.itemsTotal,
        finished_at: run.scanFinishedAt,
      },
      details: {
        chunks_total: total,
        chunks_done: done,
        chunks_pending: pending,
        chunks_failed: failedChunks,
        percent: total > 0 ? Math.floor((done / total) * 100) : 0,
      },
      // Sin estimacion mientras el scan sigue agregando lotes a la cola.
      estimated_finish_at:
        !scanning && pending > 0 && !queue.paused && rate
          ? new Date(
              Date.now() + (Math.max(jobsAhead, pending) / rate) * 60_000,
            ).toISOString()
          : null,
    };
  }

  /**
   * Corridas que empezaron antes de que se guardara el avance: se reconstruye
   * con el job de scan, si todavia existe.
   */
  private async runFromScanJob(
    waitingIds: string[],
  ): Promise<CatalogBackfillRun | null> {
    const runId = waitingIds
      .find(
        (id) => id.startsWith('catalog-backfill-') && id.includes('-details-'),
      )
      ?.split('-details-')[0];
    const job = runId
      ? await CatalogBackfillQueue.getJob(`${runId}-scan`)
      : undefined;
    if (!runId || !job?.processedOn) return null;

    const { detailChunkSize } = job.data as CatalogBackfillScanPayload;
    const progress = (typeof job.progress === 'object' ? job.progress : {}) as {
      processed?: number;
      total?: number;
    };
    const processed = progress.processed ?? 0;

    return {
      runId,
      startedAt: new Date(job.processedOn).toISOString(),
      scanFinishedAt: job.finishedOn
        ? new Date(job.finishedOn).toISOString()
        : null,
      itemsScanned: processed,
      itemsTotal: progress.total ?? null,
      detailChunks: Math.ceil(processed / detailChunkSize),
      detailChunkSize,
    };
  }

  private async readQueue(queue: Queue) {
    const now = Date.now();
    const [counts, paused, metrics, active, failures] = await Promise.all([
      queue.getJobCounts('wait', 'paused', 'active', 'delayed', 'failed'),
      queue.isPaused(),
      queue.getMetrics('completed'),
      queue.getActive(0, ACTIVE_LISTED - 1),
      queue.getFailed(0, RECENT_FAILURES - 1),
    ]);

    return {
      paused,
      waiting: (counts.wait ?? 0) + (counts.paused ?? 0),
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
      processed_per_minute: ratePerMinute(metrics, now),
      completed_by_hour: completedByHour(metrics, now),
      // Un job puede terminar entre que se lista y se lee: llega undefined.
      active_jobs: active.filter(Boolean).map((job) => ({
        id: job.id ?? null,
        name: job.name,
        started_at: job.processedOn
          ? new Date(job.processedOn).toISOString()
          : null,
        attempt: job.attemptsMade + 1,
      })),
      recent_failures: failures.filter(Boolean).map((job) => ({
        id: job.id ?? null,
        name: job.name,
        reason: (job.failedReason ?? '').slice(0, 300),
        failed_at: job.finishedOn
          ? new Date(job.finishedOn).toISOString()
          : null,
      })),
    };
  }

  private async oldestWaitingAt(
    queue: Queue,
    paused: boolean,
  ): Promise<string | null> {
    const client = await queue.client;
    const id = await client.lindex(queue.toKey(paused ? 'paused' : 'wait'), -1);
    const timestamp = id
      ? await client.hget(queue.toKey(id), 'timestamp')
      : null;

    return timestamp ? new Date(Number(timestamp)).toISOString() : null;
  }

  /** De a tramos, para no tener a Redis ocupado con una sola lectura larga. */
  private async waitingIds(
    queue: Queue,
    paused: boolean,
    total: number,
  ): Promise<string[]> {
    const client = await queue.client;
    const key = queue.toKey(paused ? 'paused' : 'wait');
    const ids: string[] = [];

    for (let start = 0; start < total; start += IDS_PER_READ) {
      const end = Math.min(start + IDS_PER_READ, total) - 1;
      for (const id of await client.lrange(key, start, end)) ids.push(id);
    }

    return ids;
  }

  private async readRedisMemory() {
    const client = await MeliWebhookQueue.client;
    const info = await client.info('memory');
    const read = (field: string) =>
      Number(info.match(new RegExp(`^${field}:(\\d+)`, 'm'))?.[1] ?? 0);
    const used = read('used_memory');
    const max = read('maxmemory');

    return {
      used_bytes: used,
      max_bytes: max || null,
      used_percent: max ? Math.round((used / max) * 100) : null,
    };
  }

  /** BullMQ cuenta cada job que entra; la diferencia entre lecturas es el ritmo. */
  private async sampleIncoming(): Promise<void> {
    try {
      const client = await MeliWebhookQueue.client;
      const [added, pending] = await Promise.all([
        client.get(MeliWebhookQueue.toKey('id')),
        MeliWebhookQueue.getJobCountByTypes(
          'wait',
          'paused',
          'active',
          'delayed',
        ),
      ]);
      this.samples = [
        ...this.samples,
        { at: Date.now(), added: Number(added), pending },
      ].slice(-SAMPLES_KEPT);
    } catch (error) {
      console.error('[LiveStatus] no se pudo leer el contador', error);
    }
  }
}

export type LiveStatus = Awaited<ReturnType<LiveStatusService['readStatus']>>;
