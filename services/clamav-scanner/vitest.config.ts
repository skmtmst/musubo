import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  test: {
    environment: 'node',
    globals: false,
    clearMocks: true,
    include: ['src/**/*.test.ts'],
  },
});
