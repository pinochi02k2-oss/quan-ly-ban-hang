import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '.local/**', '**/coverage/**'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // Architecture rule: application code may only reach PostgreSQL through src/db (Db.withTenant),
    // which always sets the RLS tenant context. Platform CLIs use the admin connection on purpose.
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/db/**', 'apps/api/src/cli/**', 'apps/api/src/platform/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'pg',
              message: 'Use Db.withTenant() from src/db so the RLS tenant context is always set.',
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
);
