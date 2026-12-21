import tseslint from 'typescript-eslint';

const API_SRC = 'apps/api/src/**/*.ts';
const MONEY_NAME = '/(amount|total|cod|fee|price|balance|deposit|refund)$/i';
const MONEY_RULES = [
  {
    selector: `:matches(TSPropertySignature, PropertyDefinition)[key.name=${MONEY_NAME}] > TSTypeAnnotation > TSNumberKeyword`,
    message: 'Money must be the Money value object (bigint) or a decimal string, never number (ADR-003).',
  },
  {
    selector: `Identifier[name=${MONEY_NAME}] > TSTypeAnnotation > TSNumberKeyword`,
    message: 'Money must be the Money value object (bigint) or a decimal string, never number (ADR-003).',
  },
];
/** ORDER_APPROVAL §7 layer 4: a carrier order is created only by the submission use case. */
const SUBMIT_FILE = 'apps/api/src/modules/shipping/application/submit-approved-item.ts';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '.local/**', '**/coverage/**', '.dependency-cruiser.cjs', '**/.next/**', 'apps/web/next-env.d.ts', 'apps/web/src/lib/api-types.ts', '**/playwright-report/**', '**/test-results/**', '.claude/worktrees/**'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  // Type-aware rules for application source (ADR-002): no `any` leaks, no unsafe member access.
  ...tseslint.configs.recommendedTypeChecked.map((c) => ({ ...c, files: [API_SRC] })),
  {
    files: [API_SRC],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      // Nest controllers return use-case promises directly; that is intended.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    // Architecture rule: only infrastructure (and platform CLIs) may import the database driver.
    files: [API_SRC],
    ignores: ['apps/api/src/**/infrastructure/**', 'apps/api/src/cli/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'pg', message: 'Database access belongs in an infrastructure repository (ADR-002, ADR-011).' },
          ],
        },
      ],
    },
  },
  {
    // ADR-003: money is never a JavaScript number. Properties/variables named like money must not be typed `number`.
    files: [API_SRC, 'apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...MONEY_RULES],
    },
  },
  {
    // Same rule key, so the money selectors are repeated: this block replaces the one above for API source.
    files: [API_SRC],
    ignores: [SUBMIT_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...MONEY_RULES,
        {
          selector: "CallExpression[callee.property.name='createOrder']",
          message: `Carrier orders are created only by ${SUBMIT_FILE} (ORDER_APPROVAL_WORKFLOW §7 layer 4).`,
        },
      ],
    },
  },
);
