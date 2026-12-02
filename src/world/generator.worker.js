// Generates a band of rows of the island heightmap + forest mask.
import { WORLD_SIZE, HEIGHTMAP_RES } from './config.js';
import { height, forestAt, lakeLevel } from './terrain-source.js';

self.onmessage = e => {
  const { rowStart, rowEnd } = e.data;
  const N = e.data.resolution ?? HEIGHTMAP_RES;
  const rows = rowEnd - rowStart;
  const heights = new Float32Array(rows * N);
  const forest = new Float32Array(rows * N);

  for (let j = rowStart; j < rowEnd; j++) {
    if ((j - rowStart) % 32 === 31) self.postMessage({ progress: j - rowStart + 1 });

    const z = ((j + 0.5) / N - 0.5) * WORLD_SIZE;
    for (let i = 0; i < N; i++) {
      const x = ((i + 0.5) / N - 0.5) * WORLD_SIZE;
      const o = (j - rowStart) * N + i;
      heights[o] = height(x, z);
      forest[o] = forestAt(x, z);
    }
  }

  self.postMessage({ rowStart, rowEnd, heights, forest, lakeLevel }, [heights.buffer, forest.buffer]);
};
