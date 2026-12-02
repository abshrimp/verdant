import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
export async function buildPrecache(outDir) {
  const root = resolve(outDir),
    files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name !== 'sw.js' && !entry.name.endsWith('.map'))
        files.push(relative(root, path).split(sep).join('/'));
    }
  }
  await walk(root);
  files.sort();
  if (!files.includes('index.html')) throw Error('PWA: missing build entry');
  const hash = createHash('sha256');
  for (const f of files) {
    hash.update(f + '\0');
    hash.update(await readFile(resolve(root, f)));
  }
  const path = resolve(root, 'sw.js'),
    source = await readFile(path, 'utf8');
  hash.update(source);
  const version = hash.digest('hex').slice(0, 20);
  if (!source.includes("const VERSION = 'dev';") || !source.includes('const PRECACHE = [];'))
    throw Error('PWA template missing markers');
  await writeFile(
    path,
    source
      .replace("const VERSION = 'dev';", `const VERSION = '${version}';`)
      .replace(
        'const PRECACHE = [];',
        `const PRECACHE = ${JSON.stringify(files.map(f => f.split('/').map(encodeURIComponent).join('/')))};`
      )
  );
  return { version, files };
}
export function pwaBuild() {
  let config;
  return {
    name: 'verdant-pwa-precache',
    apply: 'build',
    configResolved(c) {
      config = c;
    },
    async closeBundle() {
      await buildPrecache(resolve(config.root, config.build.outDir));
    }
  };
}
