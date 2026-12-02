// Downloads start with the page. Every file the loading screen needs is
// requested at once, so the network works while WebGPU starts and the island is
// generated, instead of one file after another during "Preparing …".
// fetchEarly(url) hands out the buffered response once; anything not prefetched
// (or asked for twice) is fetched normally.

export const AVATAR_FILE = 'models/AvatarSample_D.vrm.gz';
export const EARLY_ASSETS = [
  AVATAR_FILE,
  'animations/human-basic.json',
  'textures/inkwell/hearth-grass-atlas-v6-palette.png',
  'textures/sky/milky-way.png',
  'textures/water/foam-lace.png',
  'textures/sand/sand-packed.png',
  'textures/stone/weathered-stone.jpg',
  'textures/stone/weathered-stone-normal-ao.png',
  'models/landmarks/rock.glb',
  'models/weapons/quaternius-sword.json',
  'models/enemies/pinkcannon-slime.json',
  'models/enemies/orc.glb',
  'models/enemies/yeti.glb',
  'models/enemies/dragon-evolved.glb',
  ...['ash', 'aspen', 'oak', 'pine'].map(n => `textures/nanite/${n}_color.png`),
  ...['birch', 'oak', 'pine'].map(n => `textures/nanite/${n}_color_1k.jpg`)
];

const early = new Map();
// Bytes received so far per URL, for the loading text.
export const downloadProgress = new Map();

async function buffered(url) {
  const r = await fetch(url);
  if (!r.ok || !r.body) return r;
  const total = +r.headers.get('content-length') || 0,
    reader = r.body.getReader(),
    chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    downloadProgress.set(url, { got, total });
  }
  return new Response(new Blob(chunks), { status: r.status, headers: r.headers });
}

export function prefetchAssets(base, files = EARLY_ASSETS) {
  for (const f of files) {
    const url = base + f;
    if (early.has(url)) continue;
    const p = buffered(url);
    p.catch(() => {}); // reported when the loader asks for it
    early.set(url, p);
  }
}

export function fetchEarly(url) {
  const p = early.get(url);
  if (!p) return fetch(url);
  early.delete(url);
  return p;
}

// The avatar ships gzip-compressed (16.9 MB -> 1.9 MB). Some servers already send
// .gz files with Content-Encoding: gzip, in which case the browser has unpacked it.
export async function gunzipIfNeeded(data) {
  const head = new Uint8Array(data, 0, Math.min(2, data.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return data;
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}
