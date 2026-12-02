import { pwaBuild } from './tools/pwa-build.mjs';
import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const nativeOnly = process.env.VERDANT_NATIVE_ONLY === '1';
if (nativeOnly && !existsSync(new URL('./public/tree-assets/trees.vtr', import.meta.url)))
  throw new Error('Missing public/tree-assets/trees.vtr. Bake trees first.');
// Same ez-tree source/texture shim as Nanite Forest; geometry remains untouched.
const path = 'node_modules/@dgreenheck/ez-tree/src/lib/';
const noTextures = () => ({
  name: 'ez-tree-without-textures',
  enforce: 'pre',
  load(id) {
    if (
      id
        .split('?')[0]
        .replace(/\\/g, '/')
        .endsWith(path + 'textures.js')
    )
      return 'export const getBarkTexture=()=>null; export const getLeafTexture=()=>null;';
  }
});
export default defineConfig({
  base: './',
  server: { host: true, allowedHosts: ['.trycloudflare.com'] },
  plugins: [noTextures(), pwaBuild()],
  resolve: {
    alias: [
      ...(nativeOnly
        ? [
            {
              find: './grow-tree.js',
              replacement: fileURLToPath(new URL('./src/native/grow-tree-disabled.js', import.meta.url))
            }
          ]
        : []),
      { find: /^@dgreenheck\/ez-tree$/, replacement: '/' + path + 'index.js' }
    ]
  },
  optimizeDeps: { exclude: ['@dgreenheck/ez-tree'] },
  worker: { format: 'es', plugins: () => [noTextures()] },
  build: {
    target: 'es2022',
    rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)) } }
  }
});
