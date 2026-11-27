# ADR-006 — Next.js frontend

**Status:** Accepted · 2026-11-27 · Directive §3 · supersedes the v1 proposal (React + Vite)

## Decision
- **Stack:** `apps/web` uses **Next.js 16** (App Router) with React 19 and TypeScript strict.
- **One app, two shells:** the tenant workspace (`/t/[tenantSlug]/…`) and the Central Operations console (`/ops/…`).
- **Talking to the API:**
  - the web app calls the REST API only, through a typed client generated from OpenAPI (ADR-007);
  - Next.js server components and route handlers never connect to the database;
  - the access token lives in an httpOnly cookie handled by a thin BFF (backend-for-frontend) route.
- **UI:** role-based navigation, driven by the permission list from `GET /me`. Hiding a button is a convenience only; the backend enforces everything.
- **Language and theme:** i18n with Vietnamese as default and English secondary; light/dark themes; responsive design down to 360 px.

## Consequences
The web app carries no business logic and no money arithmetic: amounts are displayed exactly as the API returns them.

## Verification
- Playwright E2E tests cover the golden path and the refusal paths.
- A lint rule bans arithmetic on money fields in `apps/web`.
