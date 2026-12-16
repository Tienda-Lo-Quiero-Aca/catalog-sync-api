import {
  breakdown,
  completedByHour,
  incomingPerMinute,
  jobsUntilRunEnds,
  minutesToDrain,
  ratePerMinute,
} from './live-status.helpers';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-15T13:30:20.000Z');

/** Ultimo job terminado hace `minutesAgo`; `data` va del minuto previo hacia atras. */
const metrics = (minutesAgo: number, current: number, data: number[]) => ({
  meta: {
    prevTS: NOW - minutesAgo * MINUTE,
    count: 1000 + current,
    prevCount: 1000,
  },
  data,
});

describe('ritmo de la cola', () => {
  it('promedia los ultimos 5 minutos completos, sin el minuto en curso', () => {
    expect(
      ratePerMinute(metrics(0, 999, [50, 60, 55, 65, 70, 9999]), NOW),
    ).toBe(60);
  });

  it('da 0 si la cola esta detenida, aunque los datos guardados tengan ritmo', () => {
    expect(ratePerMinute(metrics(30, 80, [80, 80, 80, 80, 80]), NOW)).toBe(0);
  });

  it('recien activado promedia solo los minutos que tiene', () => {
    expect(ratePerMinute(metrics(0, 10, [40, 60]), NOW)).toBe(50);
  });

  it('da null si todavia no hay datos', () => {
    expect(
      ratePerMinute(
        { meta: { count: 0, prevTS: 0, prevCount: 0 }, data: [] },
        NOW,
      ),
    ).toBeNull();
  });

  it('agrupa las 24 h por hora y deja la actual al final', () => {
    const hours = completedByHour(
      metrics(0, 5, Array<number>(90).fill(1)),
      NOW,
    );

    expect(hours).toHaveLength(24);
    expect(hours[23]).toEqual({
      hour: '2026-12-15T13:00:00.000Z',
      completed: 35, // 30 minutos completos + 5 del minuto en curso
    });
    expect(hours[22].completed).toBe(60);
    expect(hours[21].completed).toBe(0);
  });
});

describe('cola del backfill', () => {
  const run = 'catalog-backfill-1797273273251';
  // De la mas nueva a la mas vieja, como la guarda BullMQ.
  const waiting = [
    'catalog-visits-refresh-1797200000000-visits-chunk-9',
    `${run}-details-MLA2-20`,
    'catalog-visits-refresh-1797141600062-visits-chunk-2',
    'meli-webhook-orders-MLA2667791280-1797157844720',
    `${run}-details-MLA1-20`,
  ];

  it('separa por tipo de trabajo', () => {
    expect(breakdown([...waiting, `${run}-scan`, 'raro'])).toEqual({
      scan: 1,
      details: 2,
      visits: 2,
      orders: 1,
      other: 1,
    });
  });

  it('cuenta lo que esta delante del ultimo lote, no solo los de la corrida', () => {
    expect(jobsUntilRunEnds(waiting, run)).toBe(4);
    expect(jobsUntilRunEnds(waiting, 'catalog-backfill-1')).toBe(0);
  });
});

describe('cola de webhooks', () => {
  it('calcula lo que entra por minuto con el contador de la cola', () => {
    expect(
      incomingPerMinute([
        { at: 0, added: 100, pending: 0 },
        { at: 2 * MINUTE, added: 1500, pending: 0 },
      ]),
    ).toBe(700);
    expect(incomingPerMinute([{ at: 0, added: 100, pending: 0 }])).toBeNull();
  });

  it('estima cuando se pone al dia por cuanto se achica la cola', () => {
    const after2Min = (from: number, to: number) => [
      { at: 0, added: 0, pending: from },
      // Entran mas avisos de los que se procesan, pero casi todos repetidos.
      { at: 2 * MINUTE, added: 9000, pending: to },
    ];

    expect(minutesToDrain(after2Min(1400, 1000))).toBe(5);
    expect(minutesToDrain(after2Min(1000, 1400))).toBeNull();
    expect(minutesToDrain(after2Min(1400, 0))).toBe(0);
    expect(minutesToDrain([])).toBeNull();
  });
});
