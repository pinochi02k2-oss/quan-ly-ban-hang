# ADR-014 — Envelope encryption with per-tenant data keys

**Status:** Proposed · 2026-11-28 · Phase 10.6. Presented with the Phase 10 report for the founder's acceptance.

## Context
- Personal data has been sealed with one static key (`PII_ENCRYPTION_KEY`, AES-256-GCM, format `v1.`) since Phase 6.
- One key for every shop has two consequences:
  - rotating it means re-encrypting everything;
  - a leaked key exposes every shop.
- SECURITY_AND_PRIVACY §2 planned KMS envelope encryption.
- The hosting (and so the KMS) is not chosen yet.
- `PiiCipher.seal/open` are synchronous and called in many use cases.

## Decision
1. **Per-tenant data keys (DEKs):**
   - each shop has random 256-bit DEKs in `tenant_data_keys`, versioned, one ACTIVE;
   - only the wrapped form is stored;
   - a DEK is never deleted (old ciphertext stays readable), only retired;
   - its identity is immutable (DB guard).
2. **Key provider port** (`KeyProvider`): wraps and unwraps DEKs under a key-encryption key (KEK), bound to the tenant (`tenant:<id>` as AAD).
   - **Local** provider: KEKs from `DATA_KEKS` (`id:base64,…`, first active), required in production. Outside production one KEK is derived from `PII_ENCRYPTION_KEY`.
   - **KMS simulator** (ADR-010): versioned master keys derived from a seed, rotation and destruction. Never in production.
   - A real KMS provider (AWS KMS, GCP KMS, Vault…) is added once hosting is chosen, behind the same port.
3. **Ciphertext** `v2.<keyId>.<iv>.<tag>.<ct>`, with AAD `pii:v2:<tenant>:<field>:<keyId>`.
   - `v1.` stays readable.
   - The 8 sealed-column CHECKs accept v1 or v2.
4. **Key ring:**
   - the DEKs are unwrapped into memory before each tenant transaction (`Db.inTenant`), so seal and open stay synchronous;
   - the cache lives 5 minutes, so a rotation done by another instance is picked up;
   - a shop's first DEK is created and committed in its own transaction;
   - outside a tenant transaction (no key loaded) a seal falls back to v1.
5. **Rotation (CLI `npm run keys -w @lsc/api -- <cmd> --tenant <slug>`):**
   - `rewrap`: the KEK rotated → every DEK re-wrapped; no data rewritten;
   - `rotate`: a new DEK, the old retired;
   - `reencrypt`: re-seals current data under the active DEK (phones, addresses, order ship-to, pickup contacts; also legacy v1).
   - **Evidence is not re-encrypted:** message bodies and export snapshots are immutable by design and stay readable under their DEK.

## Consequences
- **Leaks and rotation:** a leaked DEK exposes one shop. A KEK rotation costs one re-wrap per DEK.
- **Crypto-shredding** a shop (destroying its DEKs) becomes possible later.
- **New startup dependency:** the KEK must be available at startup and backed up separately from the database. Without it the data is unreadable (BKP-01 note).
- **Out of scope:** TOTP seeds and the credential vault keep their own static keys (`SecretBox`). Moving them is a follow-up.
- **Lookup hashes** (HMAC) keep their own key: rotating it needs a re-hash, and is not done.

## Verification
- KMS-01: v2 per shop; legacy v1 opens; there is no cross-shop or cross-field opening.
- KMS-02: KEK rotation and re-wrap, then destroy the old master key; the data is still readable.
- KMS-03: DEK rotation and re-encryption; idempotent; retired keys still decrypt and are never reactivated.
- KMS-04: production configuration.
- E2E runs with an explicit `DATA_KEKS` shared by the API and worker processes.
