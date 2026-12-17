import { defineConfig } from 'tsdown'

export default defineConfig({
  // main is the Electron helper; circle-geometry is imported directly by assets/circle.js.
  entry: { main: 'src/main.ts', 'circle-geometry': 'src/circle-geometry.ts' },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: true,
  deps: { neverBundle: ['electron'] },
})
