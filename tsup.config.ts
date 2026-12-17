import { defineConfig } from 'tsup';
import { esbuildHsLib } from './scripts/hypersync-loader.mjs';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node20',
  esbuildPlugins: [esbuildHsLib],
});
