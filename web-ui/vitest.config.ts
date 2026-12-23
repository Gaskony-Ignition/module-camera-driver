import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      // A runtime global in Perspective, not a package: unit tests get a stub to mock.
      '@inductiveautomation/perspective-client': path.resolve(__dirname, 'src/test/perspective-client-stub.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: true,
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['node_modules', 'build'],
  },
});
