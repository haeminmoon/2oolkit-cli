import { defineConfig } from 'tsup';

// ethers is bundled (it is a devDependency): consumers never install it, so its pinned `ws` never lands in their tree.
// `ws` itself stays an external dependency.
const noExternal = ['ethers'];

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: ['cjs'],
    target: 'node20',
    platform: 'node',
    noExternal,
    outDir: 'dist',
    clean: true,
    sourcemap: true,
    banner: { js: '#!/usr/bin/env node' },
  },
  {
    entry: { lib: 'src/lib.ts' },
    format: ['cjs', 'esm'],
    target: 'node20',
    platform: 'node',
    noExternal,
    outDir: 'dist',
    clean: false,
    sourcemap: true,
    dts: true,
  },
]);
