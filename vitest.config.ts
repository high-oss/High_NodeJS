import { defineConfig } from 'vitest/config';
import { viteHsLib } from './scripts/hypersync-loader.mjs';

export default defineConfig({
  plugins: [viteHsLib],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
