// Footstep helpers: surface choice and stride length for a ground speed.
// Water when ankle-deep or more, sand on beaches/banks, otherwise meadow grass.
export function footstepSurface(waterDepth, sand) {
  if (waterDepth > 0.06) return 'stepWater';
  if (sand > 0.5) return 'stepSand';
  return 'stepGrass';
}
// Level per surface: grass is the most common and the recording is the busiest,
// so it sits lowest; sand and water about 2 dB under the base level.
export const SURFACE_GAIN = { stepGrass: 0.55, stepSand: 0.8, stepWater: 0.8 };
// Walk 1.25 m/s -> ~0.76 m, jog 2.7 m/s -> ~1.0 m, sprint 4.4 m/s -> ~1.3 m per footfall.
export function strideLength(speed) {
  return Math.min(1.45, Math.max(0.6, 0.55 + Math.max(0, speed) * 0.17));
}
