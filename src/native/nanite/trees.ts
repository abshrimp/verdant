import type { BarkSource, LeafSource } from './dag/types.ts';
type RGB = [number, number, number];
export interface TreeVariant {
  preset: string;
  seed: number;
  height: number;
  bark: string;
  leaf: string; // ('none': a model)
  /** A model file (tools/nanite-model.ts) instead of an ez-tree preset: any high-poly mesh, as a variant. */
  model?: string;
  /** The Lucy scene's denser copy of the model (src/scene.ts: a quarter of the statues, each 4 x the triangles). */
  denseModel?: string;
  /** Impostor colour gains for side and top-down views. */
  impGain: { side: RGB; top: RGB };
  /** Impostor coverage scale for side and top-down views (impostorCov in src/nanite-lib/gpu/billboards.ts). */
  impCov: [number, number];
}
/** One variant's source meshes (metres) and its bounding radius around the trunk axis. */
export interface TreeSource {
  bark: BarkSource;
  leaves: LeafSource;
  radius: number;
  height: number;
}
export const VARIANTS: TreeVariant[] = [
  {
    preset: 'Oak Large',
    seed: 1234,
    height: 22,
    bark: 'oak',
    leaf: 'oak',
    impGain: { side: [0.58, 0.5, 0.62], top: [1.12, 1.07, 0.99] },
    impCov: [0.8, 0.6]
  },
  {
    preset: 'Oak Medium',
    seed: 77,
    height: 15,
    bark: 'oak',
    leaf: 'oak',
    impGain: { side: [0.73, 0.67, 0.91], top: [0.93, 0.82, 0.78] },
    impCov: [1, 1]
  },
  {
    preset: 'Ash Large',
    seed: 4242,
    height: 24,
    bark: 'birch',
    leaf: 'ash',
    impGain: { side: [0.87, 0.74, 1.1], top: [0.96, 1.01, 0.58] },
    impCov: [1, 1]
  },
  {
    preset: 'Aspen Medium',
    seed: 9001,
    height: 18,
    bark: 'birch',
    leaf: 'aspen',
    impGain: { side: [0.94, 0.92, 1.75], top: [0.69, 0.65, 0.71] },
    impCov: [1, 1]
  },
  {
    preset: 'Pine Large',
    seed: 31337,
    height: 26,
    bark: 'pine',
    leaf: 'pine',
    impGain: { side: [0.91, 0.74, 1.24], top: [1.08, 1.01, 0.62] },
    impCov: [1, 1]
  },
  {
    preset: 'Pine Medium',
    seed: 555,
    height: 17,
    bark: 'pine',
    leaf: 'pine',
    impGain: { side: [1.27, 0.86, 1.96], top: [0.64, 0.66, 0.33] },
    impCov: [1, 1]
  }
];
