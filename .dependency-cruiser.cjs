/**
 * Architecture rules (ADR-001, ADR-002). Run: npm run arch
 * Layers inside apps/api/src/modules/<module>/ and apps/api/src/shared/:
 *   domain  <-  application  <-  interface
 *                    ^
 *             infrastructure (implements application ports)
 * `*.module.ts` files are composition roots and may wire any layer.
 */
const SRC = '^apps/api/src/';
const MOD = `${SRC}modules/([^/]+)/`;

module.exports = {
  forbidden: [
    {
      name: 'domain-is-pure',
      severity: 'error',
      comment: 'Domain code must not depend on application/infrastructure/interface layers, NestJS or the DB driver.',
      from: { path: `${SRC}(modules/[^/]+|shared)/domain/` },
      to: { path: ['/(application|infrastructure|interface)/', 'node_modules/(@nestjs|pg|express)/'] },
    },
    {
      name: 'application-no-infrastructure',
      severity: 'error',
      comment: 'Application code depends on ports, never on infrastructure, interface or the DB driver.',
      from: { path: `${SRC}(modules/[^/]+|shared)/application/` },
      to: { path: ['/(infrastructure|interface)/', 'node_modules/(pg|express)/'] },
    },
    {
      name: 'interface-no-infrastructure',
      severity: 'error',
      comment: 'Controllers and guards call use cases; they never touch infrastructure.',
      from: { path: `${SRC}(modules/[^/]+|shared)/interface/` },
      to: { path: '/infrastructure/' },
    },
    {
      name: 'no-cross-module-internals',
      severity: 'error',
      comment: "A module may use another module's application ports only — never its domain, infrastructure or interface.",
      from: { path: MOD, pathNot: '\\.module\\.ts$' },
      to: { path: `${SRC}modules/[^/]+/(domain|infrastructure|interface)/`, pathNot: `${SRC}modules/$1/` },
    },
    {
      // Fixed in 9.1: the original paths (use-cases/, infrastructure/carriers/) never existed, so the rule matched
      // nothing. The call itself is guarded by an ESLint rule (only submit-approved-item.ts may call createOrder).
      name: 'carrier-adapters-only-through-the-port',
      severity: 'error',
      comment: 'ORDER_APPROVAL_WORKFLOW §7 layer 4: carrier adapter implementations are wired only by the shipping module, never imported by code.',
      from: { path: SRC, pathNot: ['\\.module\\.ts$', `${SRC}modules/shipping/infrastructure/`] },
      to: { path: `${SRC}modules/shipping/infrastructure/(carrier-adapters|.*-carrier)\\.ts$` },
    },
    {
      name: 'ai-proposes-only',
      severity: 'error',
      comment: 'ADR-009 hard guardrail: the AI module returns proposals only. It may not reach payments, orders, approvals/exports, shipping or audit, so it cannot confirm money, approve, submit or touch the audit log.',
      from: { path: `${SRC}modules/ai/`, pathNot: '\\.module\\.ts$' },
      to: { path: `${SRC}modules/(payments|orders|exports|shipping|audit|live|customers)/` },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'apps/api/tsconfig.json' },
    tsPreCompilationDeps: true,
    exclude: { path: '(^|/)(dist|test)/' },
  },
};
