import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  test: {
    environment: 'node',
    globals: false,
    clearMocks: true,
    include: ['integration/**/*.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 240_000,
  },
});
