import { generateTree } from './tree-grow.ts';
import { buildDag } from './dag/build.ts';
import { dagCut } from './dag/cut.ts';
// Same growth and DAG build as Nanite Forest. A uniform-error cut is selected for each distance band.
self.onmessage = async ({ data: { variant, id, mask } }) => {
  try {
    const src = generateTree(variant);
    const { bark, leaves } = src;
    const idx = new Uint32Array((leaves.pos.length / 12) * 6);
    for (let i = 0, k = 0; i < leaves.pos.length / 3; i += 4, k += 6)
      idx.set([i, i + 1, i + 2, i, i + 2, i + 3], k);
    const full = { bark, leaves: { ...leaves, idx } };
    const dag = await buildDag({
      id,
      bark: structuredClone(bark),
      leaves: structuredClone(leaves),
      ...(mask ? { leafMask: mask } : {})
    });
    const mid = dagCut(dag, variant.height / 100);
    const bake = dagCut(dag, variant.height / 160);
    const transfers = new Set<ArrayBuffer>();
    for (const cut of [full, mid, bake])
      for (const part of [cut.bark, cut.leaves])
        for (const a of [part.pos, part.nrm, part.uv, part.idx]) transfers.add(a.buffer as ArrayBuffer);
    self.postMessage({ full, mid, bake, stats: dag.stats }, [...transfers]);
  } catch (e) {
    self.postMessage({ error: String(e instanceof Error ? e.stack : e) });
  }
};
