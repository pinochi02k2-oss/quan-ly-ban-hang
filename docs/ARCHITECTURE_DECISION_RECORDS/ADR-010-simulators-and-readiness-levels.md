# ADR-010 — Simulators and integration readiness levels

**Status:** Accepted · 2026-11-27 · Directive §2 ("safe development simulator"), §11

## Decision
1. Every external port has a `Simulated…Adapter` (carriers, social, payments/bank, messaging, voice, AI). Simulators are deterministic, configurable for failure injection (timeouts, 5xx, malformed payloads, duplicate webhooks), and live in `packages/adapters/*/simulator`.
2. **Marking:** every row produced through a simulator carries `is_simulated = true`. The UI shows a **SIMULATED** badge, and exports print "SIMULATED — NOT REAL" in the header.
3. **Production guard:**
   - with `APP_ENV=production`, the adapter registry refuses to start if any simulator is bound;
   - a database check (`app.environment` setting) rejects `is_simulated = true` rows in production.
4. **Readiness levels** per integration, stored in `integration_readiness` and shown in the admin UI:
   | Level | Meaning | Evidence required |
   |---|---|---|
   | `NOT_VERIFIED` | Nothing confirmed | — |
   | `DOCUMENTED` | Public docs reviewed | Link + date |
   | `SANDBOX_VERIFIED` | Contract tests pass against the provider's sandbox | CI run ID |
   | `CONTRACT_SIGNED` | Commercial / partner agreement in place | Founder confirmation |
   | `PRODUCTION_VERIFIED` | End-to-end test with real credentials in production | Signed checklist |

   Nothing may be described as "production-ready" below `PRODUCTION_VERIFIED`.

## Verification
SIM-01 (the app refuses production boot with a simulator) and SIM-02 (the DB rejects a simulated row in production mode).
