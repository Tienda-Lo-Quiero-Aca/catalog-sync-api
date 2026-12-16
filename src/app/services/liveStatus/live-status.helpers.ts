const MINUTE_MS = 60_000;

export type QueueMetrics = {
  meta: { count: number; prevTS: number; prevCount: number };
  data: number[];
};

export type WaitingBreakdown = {
  scan: number;
  details: number;
  visits: number;
  orders: number;
  other: number;
};

/**
 * Ubica en el tiempo los contadores de BullMQ.
 *
 * BullMQ solo escribe cuando termina un job: `data[0]` es el minuto anterior a
 * `prevTS`, no el minuto pasado. Con la cola pausada esos datos quedan
 * viejos, y leerlos como recientes mostraria ritmo en una cola detenida.
 * Devuelve null para los minutos anteriores al primer dato.
 */
export function completedAt(
  metrics: QueueMetrics,
  minute: number,
): number | null {
  if (!metrics.meta.prevTS) return null;

  const lastMinute = Math.floor(metrics.meta.prevTS / MINUTE_MS);
  if (minute > lastMinute) return 0;
  if (minute === lastMinute) {
    return Math.max(0, metrics.meta.count - metrics.meta.prevCount);
  }

  return metrics.data[lastMinute - 1 - minute] ?? null;
}

/** Promedio por minuto de los ultimos `minutes` minutos completos. */
export function ratePerMinute(
  metrics: QueueMetrics,
  now: number,
  minutes = 5,
): number | null {
  const current = Math.floor(now / MINUTE_MS);
  const values: number[] = [];

  for (let i = 1; i <= minutes; i++) {
    const value = completedAt(metrics, current - i);
    if (value !== null) values.push(value);
  }

  if (!values.length) return null;

  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}

/** Terminados por hora en las ultimas 24 h, de la mas vieja a la actual. */
export function completedByHour(
  metrics: QueueMetrics,
  now: number,
): { hour: string; completed: number }[] {
  const currentMinute = Math.floor(now / MINUTE_MS);
  const currentHour = Math.floor(currentMinute / 60);

  return Array.from({ length: 24 }, (_, index) => {
    const hour = currentHour - 23 + index;
    let completed = 0;

    for (let m = hour * 60; m < (hour + 1) * 60 && m <= currentMinute; m++) {
      completed += completedAt(metrics, m) ?? 0;
    }

    return { hour: new Date(hour * 60 * MINUTE_MS).toISOString(), completed };
  });
}

/** El tipo de trabajo sale del id, asi no hay que leer cada job. */
export function kindOf(jobId: string): keyof WaitingBreakdown {
  if (jobId.endsWith('-scan')) return 'scan';
  if (jobId.includes('-details-')) return 'details';
  if (jobId.includes('-visits-')) return 'visits';
  if (jobId.includes('-orders-')) return 'orders';
  return 'other';
}

export function breakdown(jobIds: string[]): WaitingBreakdown {
  const counts = { scan: 0, details: 0, visits: 0, orders: 0, other: 0 };
  for (const id of jobIds) counts[kindOf(id)]++;
  return counts;
}

/**
 * Cuantos jobs hay que terminar para completar la corrida.
 *
 * La cola es FIFO y mezcla visitas con detalle, asi que lo que falta no son
 * solo los lotes de la corrida sino todo lo que esta delante del ultimo.
 * `waitingIds` viene de la mas nueva a la mas vieja, como la guarda BullMQ.
 */
export function jobsUntilRunEnds(waitingIds: string[], runId: string): number {
  const newest = waitingIds.findIndex((id) =>
    id.startsWith(`${runId}-details-`),
  );

  return newest === -1 ? 0 : waitingIds.length - newest;
}

/** Una lectura de la cola: `added` es el contador de avisos, `pending` su largo. */
export type QueueSample = { at: number; added: number; pending: number };

/** Variacion por minuto de un campo entre la primera y la ultima lectura. */
function changePerMinute(
  samples: QueueSample[],
  field: 'added' | 'pending',
): number | null {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last || last.at - first.at < MINUTE_MS / 2) return null;

  return ((last[field] - first[field]) * MINUTE_MS) / (last.at - first.at);
}

/**
 * Avisos recibidos por minuto. Incluye los que no entraron en la cola porque
 * su publicacion ya esperaba: BullMQ suma al contador antes de descartarlos.
 */
export function incomingPerMinute(samples: QueueSample[]): number | null {
  const change = changePerMinute(samples, 'added');

  return change === null ? null : Math.max(0, Math.round(change));
}

/**
 * Minutos para vaciar la cola; null si no se esta achicando. Mira cuanto bajo
 * el largo, y no recibidos contra procesados, porque no todo lo recibido entra.
 */
export function minutesToDrain(samples: QueueSample[]): number | null {
  const pending = samples[samples.length - 1]?.pending;
  if (pending === 0) return 0;

  const change = changePerMinute(samples, 'pending');
  if (pending === undefined || change === null || change >= 0) return null;

  return Math.ceil(pending / -change);
}
