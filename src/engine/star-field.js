// Original deterministic all-sky star catalogue. Stars are vertices, not texels.
export const STAR_COUNT = 42000;
// Full width at half maximum, in CSS pixels. Keep a minimum raster footprint
// when adaptive resolution falls below the display resolution.
export const STAR_MIN_RASTER_WIDTH = 1.15;
export const STAR_SUPPORT = 1.5;
export function starRasterWidth(cssWidth, pixelScale = 1) {
  return Math.max(STAR_MIN_RASTER_WIDTH, cssWidth * Math.max(0.01, pixelScale));
}
export function createStarCatalog(count = STAR_COUNT) {
  let state = 0x9d47a621;
  const rand = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const result = new Float32Array(count * 8);
  const unit = v => {
    const l = Math.hypot(...v);
    return v.map(x => x / l);
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const core = unit([-0.92, 0.42, -0.12]),
    pole = unit(cross(core, [0.22, 0.38, 0.9])),
    along = cross(pole, core);
  for (let i = 0; i < count; i++) {
    const lon = (rand() - 0.5) * 2 * Math.PI;
    const galactic = i >= Math.floor(count * 0.73);
    const lat = galactic
      ? Math.max(
          -0.65,
          Math.min(
            0.65,
            Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-9))) *
              Math.cos(rand() * Math.PI * 2) *
              (0.07 + 0.07 * Math.exp((-lon * lon) / 0.9))
          )
        )
      : Math.asin(rand() * 2 - 1);
    const c = Math.cos(lat),
      x = c * Math.cos(lon),
      y = c * Math.sin(lon),
      z = Math.sin(lat);
    const dir = core.map((v, k) => v * x + along[k] * y + pole[k] * z);
    const m = rand(),
      temp = rand();
    // Peak linear HDR radiance (not integrated flux). Most points are about
    // one CSS pixel FWHM; only the rare bright stars have a wider soft core.
    // Keep the existing random sequence, colours and world-space directions.
    const peak = (0.085 + 0.3 * m ** 3 + 1.05 * m ** 20) * (galactic ? 0.68 : 1);
    const width = 0.92 + 0.32 * m ** 5 + 0.48 * m ** 24;
    const r = 0.77 + 0.23 * temp,
      b = 1 - 0.34 * temp,
      g = 0.88 + 0.09 * temp;
    result.set([...dir, peak, r, g, b, width], i * 8);
  }
  return result;
}
// Radial Gaussian point-spread function, smoothly truncated at 1.5 FWHM.
// Do not divide by area: the peak radiance must survive Retina rendering.
export function starWeight(dx, dy, fwhm = 1.15) {
  const q = (dx * dx + dy * dy) / (fwhm * fwhm);
  const edge = 2 ** (-4 * STAR_SUPPORT * STAR_SUPPORT);
  return Math.max(0, (2 ** (-4 * q) - edge) / (1 - edge));
}
export const STAR_PSF_WGSL = `fn starRasterWidth(cssWidth:f32,pixelScale:f32)->f32{
  return max(${STAR_MIN_RASTER_WIDTH},cssWidth*max(.01,pixelScale));
}
fn starWeight(offset:vec2f,fwhm:f32)->f32{
  let q=dot(offset,offset)/(fwhm*fwhm);
  let edge=exp2(-4.0*${STAR_SUPPORT}*${STAR_SUPPORT});
  return max(0.0,(exp2(-4.0*q)-edge)/(1.0-edge));
}
`;
