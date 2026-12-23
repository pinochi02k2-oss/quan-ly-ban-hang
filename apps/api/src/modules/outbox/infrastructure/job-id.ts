import type { OutboxEvent } from '../application/outbox-dispatcher.port';

/** The event's id, and after a replay `<event id>-r<number>`, so the failed job of an earlier number does not block it (ADR-022 WO-5). */
export const publishedJobId = (e: Pick<OutboxEvent, 'id' | 'replay'>): string => (e.replay ? `${e.id}-r${e.replay}` : e.id);
