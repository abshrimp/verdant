// Sample a common 8m reference grid for placement, independent of renderer quality.
// Only the small set of cells touched by the route search is evaluated.
import { height, forestAt, lakeLevel } from './terrain-source.js';
import { smoothstep } from './noise.js';
import { WORLD_SIZE, LAKE } from './config.js';
export function referenceTerrain(N = 2048) {
  const size = WORLD_SIZE,
    texel = size / N,
    cache = new Map();
  const h = (i, j) => {
    const k = j * N + i;
    if (!cache.has(k))
      cache.set(k, Math.fround(height((i + 0.5) * texel - size / 2, (j + 0.5) * texel - size / 2)));
    return cache.get(k);
  };
  const w = {
    size,
    res: N,
    lake: { ...LAKE, level: lakeLevel },
    heightAt(x, z) {
      const u = Math.max(0, Math.min(N - 1, (x / size + 0.5) * N - 0.5)),
        v = Math.max(0, Math.min(N - 1, (z / size + 0.5) * N - 0.5)),
        i = Math.min(N - 2, Math.floor(u)),
        j = Math.min(N - 2, Math.floor(v)),
        t = u - i,
        s = v - j;
      return (
        (h(i, j) * (1 - t) + h(i + 1, j) * t) * (1 - s) + (h(i, j + 1) * (1 - t) + h(i + 1, j + 1) * t) * s
      );
    }
  };
  w.density = new Proxy(
    {},
    {
      get(_, key) {
        const k = Number(key),
          j = Math.floor(k / N),
          i = k % N,
          x = (i + 0.5) * texel - size / 2,
          z = (j + 0.5) * texel - size / 2,
          y = h(i, j),
          s =
            Math.hypot(
              h(Math.min(N - 1, i + 1), j) - h(Math.max(0, i - 1), j),
              h(i, Math.min(N - 1, j + 1)) - h(i, Math.max(0, j - 1))
            ) /
            (2 * texel),
          env = (1 - smoothstep(0.45, 0.85, s)) * smoothstep(1.5, 7, y) * (1 - smoothstep(520, 780, y));
        if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.radius * 1.6 && y < lakeLevel + 2.5) return 0;
        return Math.round(
          255 * Math.max(smoothstep(-0.3, 0.12, Math.fround(forestAt(x, z))) * 0.95 * env, 0.08 * env)
        );
      }
    }
  );
  return w;
}
