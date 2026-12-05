import { defineConfig, configDefaults } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    globals: true,
    // tests/**/*.test.mjs are self-contained node:test files, not vitest suites
    exclude: [...configDefaults.exclude, 'tests/**/*.test.mjs'],
  },
});
