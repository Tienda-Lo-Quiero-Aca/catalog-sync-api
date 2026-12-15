/**
 * Cuantos jobs termina cada cola por minuto, guardado por BullMQ en Redis.
 *
 * Es un contador por minuto y por cola, 24 h para atras: unos pocos KB, no
 * crece con el volumen. De aca sale el ritmo de GET /internal/live-status.
 */
export const QUEUE_METRICS = { maxDataPoints: 24 * 60 } as const;
