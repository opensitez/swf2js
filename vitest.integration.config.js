import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['swf2js/__tests__/integration/**/*.test.js'],
  },
});
