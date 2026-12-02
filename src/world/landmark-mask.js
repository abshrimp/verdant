// CPU lookup of the landmark mask (paths and ruin floors), matching what the
// terrain shader paints. Channel R is the sand path / ruin floor weight.
export function landmarkSandAt(features, x, z) {
  const m = features?.mask;
  if (!m?.pixels) return 0;
  const step = m.size / m.resolution,
    i = Math.floor((x - m.minX) / step),
    j = Math.floor((z - m.minZ) / step);
  if (i < 0 || j < 0 || i >= m.resolution || j >= m.resolution) return 0;
  return m.pixels[(j * m.resolution + i) * 4] / 255;
}
