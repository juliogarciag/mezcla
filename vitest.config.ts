import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // A starter has no tests yet, and `pnpm check` must pass on it.
    passWithNoTests: true,
  },
});
