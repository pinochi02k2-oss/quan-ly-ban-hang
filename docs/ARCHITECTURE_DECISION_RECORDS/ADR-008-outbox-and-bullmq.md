# ADR-008 — Transactional outbox + Redis/BullMQ

**Status:** Accepted · 2026-11-27 · Directive §2 (event-driven), §3 (Redis, BullMQ, retries, dead letters)

## Decision
1. Domain changes and their events are written in **one PostgreSQL transaction**: rows in `outbox_events` (already implemented, renamed by ADR-004).
2. **Relay:** the outbox relay (worker) claims events with `FOR UPDATE SKIP LOCKED` and publishes them to **BullMQ** queues on Redis. The BullMQ job ID is the outbox event ID, so a relay crash between publishing and marking the event done cannot enqueue the same event twice.
3. **Queues:**
   - one per concern: `consolidation`, `excel`, `carrier-submit`, `tracking`, `followup`, `ai`, `notifications`, `reconciliation`, `retention`;
   - retry policy: exponential backoff; per-queue `attempts`; a dead-letter queue per concern, with a dashboard and manual replay audited.
4. **Schedules:** BullMQ repeatable jobs handle tracking polls, follow-up timers, retention and statement imports. The tenant ID is in every job payload, and handlers re-establish the RLS context.
5. **Idempotency:** handlers must be idempotent, keyed by business keys (e.g. `export_item_id` for carrier submission). Processing records live in `idempotency_keys`.
6. **Redis is not a source of truth.** Losing Redis loses at most in-flight jobs. The outbox and job tables can rebuild them.

## Verification
Queue-retry, DLQ, relay-crash and duplicate-delivery tests (TEST_STRATEGY.md: QUE-01..05).
