import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/server.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  // Workspace packages ship as TypeScript source, so bundle them in.
  // Third-party dependencies stay external and are installed in the image.
  noExternal: [/^@agex\//],
});
