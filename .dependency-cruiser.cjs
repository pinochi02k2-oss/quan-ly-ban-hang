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
      name: 'carrier-create-order-only-from-submission',
      severity: 'error',
      comment: 'ORDER_APPROVAL_WORKFLOW §7 layer 4: carrier adapters are reachable only from the submission use case.',
      from: { path: SRC, pathNot: [`${SRC}modules/shipping/application/use-cases/submit-approved-item\\.ts$`, '\\.module\\.ts$', `${SRC}modules/shipping/infrastructure/`] },
      to: { path: `${SRC}modules/shipping/infrastructure/carriers/` },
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
