import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['playlist-skill/**/*.test.ts'],
  },
});
