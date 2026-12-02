// AMD FidelityFX Super Resolution 1 (FSR 1), ported to WGSL.
//
// EASU (Edge-Adaptive Spatial Upsampling) scales the tone-mapped image up to
// the screen with an edge-aligned Lanczos-like filter, then RCAS (Robust
// Contrast-Adaptive Sharpening) restores detail. The scene is rendered at a
// lower internal resolution, so fewer pixels are shaded, while edges stay
// crisp. Input must be tone-mapped and gamma-encoded (perceptual), as FSR 1
// expects.
//
// Based on ffx_fsr1.h (MIT, Copyright (c) 2021 Advanced Micro Devices, Inc.).
// See credits/fsr.md.

// Per-axis ratio between screen and internal resolution ("Ultra Quality").
export const FSR_RATIO = 1.3;
// RCAS sharpness in stops (0 = strongest). AMD's samples use 0.2.
export const RCAS_SHARPNESS = 0.2;
const RCAS_LIMIT = 0.25 - 1 / 16;

const FULLSCREEN = `struct Out {
  @builtin(position) pos: vec4f,
};
@vertex fn vert(@builtin(vertex_index) i: u32) -> Out {
  let xy = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[i];
  var o: Out;
  o.pos = vec4f(xy, 0.0, 1.0);
  return o;
}
`;

export const EASU_WGSL =
  FULLSCREEN +
  `@group(0) @binding(0) var image: texture_2d<f32>;
struct Easu {
  // input size (xy), output size (zw), in pixels
  size: vec4f,
};
@group(0) @binding(1) var<uniform> easu: Easu;

fn tap(p: vec2i) -> vec3f {
  let hi = vec2i(easu.size.xy) - 1;
  return textureLoad(image, clamp(p, vec2i(0), hi), 0).rgb;
}
// Luma times 2.
fn luma(c: vec3f) -> f32 {
  return c.b * 0.5 + (c.r * 0.5 + c.g);
}

// Direction and edge length from one '+' pattern:
//     a
//   b c d
//     e
fn setDir(w: f32, a: f32, b: f32, c: f32, d: f32, e: f32, acc: ptr<function, vec3f>) {
  let dc = d - c;
  let cb = c - b;
  var lenX = max(abs(dc), abs(cb));
  lenX = 1.0 / max(lenX, 1e-5);
  let dirX = d - b;
  lenX = clamp(abs(dirX) * lenX, 0.0, 1.0);
  lenX = lenX * lenX;
  let ec = e - c;
  let ca = c - a;
  var lenY = max(abs(ec), abs(ca));
  lenY = 1.0 / max(lenY, 1e-5);
  let dirY = e - a;
  lenY = clamp(abs(dirY) * lenY, 0.0, 1.0);
  lenY = lenY * lenY;
  *acc += vec3f(dirX * w, dirY * w, (lenX + lenY) * w);
}

fn tapWeight(off: vec2f, dir: vec2f, len2: vec2f, lob: f32, clp: f32) -> f32 {
  // Rotate the offset into the edge direction and stretch it.
  var v = vec2f(off.x * dir.x + off.y * dir.y, off.x * -dir.y + off.y * dir.x);
  v = v * len2;
  let d2 = min(v.x * v.x + v.y * v.y, clp);
  // Approximation of Lanczos2 windowed by a lobe that tightens on edges.
  var wB = 2.0 / 5.0 * d2 - 1.0;
  var wA = lob * d2 - 1.0;
  wB = wB * wB;
  wA = wA * wA;
  wB = 25.0 / 16.0 * wB - (25.0 / 16.0 - 1.0);
  return wB * wA;
}

@fragment fn frag(v: Out) -> @location(0) vec4f {
  // Input-space position of this output pixel centre.
  let scale = easu.size.xy / easu.size.zw;
  var pp = v.pos.xy * scale - 0.5;
  let fp = floor(pp);
  pp = pp - fp;
  let f0 = vec2i(fp);
  //    b c
  //  e f g h
  //  i j k l
  //    n o
  let b = tap(f0 + vec2i(0, -1));
  let c = tap(f0 + vec2i(1, -1));
  let e = tap(f0 + vec2i(-1, 0));
  let f = tap(f0);
  let g = tap(f0 + vec2i(1, 0));
  let h = tap(f0 + vec2i(2, 0));
  let i = tap(f0 + vec2i(-1, 1));
  let j = tap(f0 + vec2i(0, 1));
  let k = tap(f0 + vec2i(1, 1));
  let l = tap(f0 + vec2i(2, 1));
  let n = tap(f0 + vec2i(0, 2));
  let o = tap(f0 + vec2i(1, 2));
  let bL = luma(b);
  let cL = luma(c);
  let eL = luma(e);
  let fL = luma(f);
  let gL = luma(g);
  let hL = luma(h);
  let iL = luma(i);
  let jL = luma(j);
  let kL = luma(k);
  let lL = luma(l);
  let nL = luma(n);
  let oL = luma(o);
  // Edge direction and length, bilinearly weighted over the 2x2 quad f g j k.
  var acc = vec3f(0.0);
  setDir((1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL, &acc);
  setDir(pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL, &acc);
  setDir((1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL, &acc);
  setDir(pp.x * pp.y, gL, jL, kL, lL, oL, &acc);
  var dir = acc.xy;
  let dirR = dir.x * dir.x + dir.y * dir.y;
  let zro = dirR < 1.0 / 32768.0;
  if (zro) {
    dir = vec2f(1.0, dir.y);
  }
  dir = dir * select(inverseSqrt(max(dirR, 1e-12)), 1.0, zro);
  var len = acc.z * 0.5;
  len = len * len;
  // Stretch the kernel along edges, keep it round in flat areas.
  let stretch = (dir.x * dir.x + dir.y * dir.y) / max(abs(dir.x), abs(dir.y));
  let len2 = vec2f(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  let lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  let clp = 1.0 / lob;
  var aC = vec3f(0.0);
  var aW = 0.0;
  var w = 0.0;
  w = tapWeight(vec2f(0.0, -1.0) - pp, dir, len2, lob, clp); aC += b * w; aW += w;
  w = tapWeight(vec2f(1.0, -1.0) - pp, dir, len2, lob, clp); aC += c * w; aW += w;
  w = tapWeight(vec2f(-1.0, 1.0) - pp, dir, len2, lob, clp); aC += i * w; aW += w;
  w = tapWeight(vec2f(0.0, 1.0) - pp, dir, len2, lob, clp); aC += j * w; aW += w;
  w = tapWeight(vec2f(0.0, 0.0) - pp, dir, len2, lob, clp); aC += f * w; aW += w;
  w = tapWeight(vec2f(-1.0, 0.0) - pp, dir, len2, lob, clp); aC += e * w; aW += w;
  w = tapWeight(vec2f(1.0, 1.0) - pp, dir, len2, lob, clp); aC += k * w; aW += w;
  w = tapWeight(vec2f(2.0, 1.0) - pp, dir, len2, lob, clp); aC += l * w; aW += w;
  w = tapWeight(vec2f(2.0, 0.0) - pp, dir, len2, lob, clp); aC += h * w; aW += w;
  w = tapWeight(vec2f(1.0, 0.0) - pp, dir, len2, lob, clp); aC += g * w; aW += w;
  w = tapWeight(vec2f(1.0, 2.0) - pp, dir, len2, lob, clp); aC += o * w; aW += w;
  w = tapWeight(vec2f(0.0, 2.0) - pp, dir, len2, lob, clp); aC += n * w; aW += w;
  // Deringing: stay within the range of the nearest 2x2 input texels.
  let mn = min(min(f, g), min(j, k));
  let mx = max(max(f, g), max(j, k));
  return vec4f(clamp(aC / aW, mn, mx), 1.0);
}
`;

export const RCAS_WGSL =
  FULLSCREEN +
  `@group(0) @binding(0) var image: texture_2d<f32>;
struct Rcas {
  // sharpness as exp2(-stops) (x)
  params: vec4f,
};
@group(0) @binding(1) var<uniform> rcas: Rcas;

fn tap(p: vec2i) -> vec3f {
  let hi = vec2i(textureDimensions(image)) - 1;
  return textureLoad(image, clamp(p, vec2i(0), hi), 0).rgb;
}

@fragment fn frag(v: Out) -> @location(0) vec4f {
  let p = vec2i(v.pos.xy);
  //    b
  //  d e f
  //    h
  let b = tap(p + vec2i(0, -1));
  let d = tap(p + vec2i(-1, 0));
  let e = tap(p);
  let f = tap(p + vec2i(1, 0));
  let h = tap(p + vec2i(0, 1));
  let mn4 = min(min(b, d), min(f, h));
  let mx4 = max(max(b, d), max(f, h));
  // Largest negative lobe that keeps the result within [0, 1] per channel.
  let hitMin = min(mn4, e) / max(4.0 * mx4, vec3f(1e-5));
  let hitMax = (1.0 - max(mx4, e)) / min(4.0 * mn4 - 4.0, vec3f(-1e-5));
  let lobe3 = max(-hitMin, hitMax);
  let lobe = max(-${RCAS_LIMIT}, min(max(lobe3.r, max(lobe3.g, lobe3.b)), 0.0)) * rcas.params.x;
  var col = (lobe * (b + d + h + f) + e) / (4.0 * lobe + 1.0);
  // Output dither (the scene was tone-mapped without it).
  let dither = (fract(52.9829189 * fract(dot(v.pos.xy, vec2f(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  return vec4f(col + dither, 1.0);
}
`;

// Uniform contents (4 floats each).
export function easuConstants(inW, inH, outW, outH) {
  return new Float32Array([inW, inH, outW, outH]);
}
export function rcasConstants(sharpness = RCAS_SHARPNESS) {
  return new Float32Array([2 ** -sharpness, 0, 0, 0]);
}

// ---- CPU mirror of EASU and RCAS (used by the tests) --------------------
const lumaCPU = c => c[2] * 0.5 + (c[0] * 0.5 + c[1]);

export function easuCPU(img, inW, inH, outW, outH, x, y) {
  const tap = (px, py) => {
    const cx = Math.min(inW - 1, Math.max(0, px)),
      cy = Math.min(inH - 1, Math.max(0, py));
    return img[cy * inW + cx];
  };
  let ppx = (x + 0.5) * (inW / outW) - 0.5,
    ppy = (y + 0.5) * (inH / outH) - 0.5;
  const fx = Math.floor(ppx),
    fy = Math.floor(ppy);
  ppx -= fx;
  ppy -= fy;
  const T = (dx, dy) => tap(fx + dx, fy + dy);
  const b = T(0, -1),
    c = T(1, -1),
    e = T(-1, 0),
    f = T(0, 0),
    g = T(1, 0),
    h = T(2, 0),
    i = T(-1, 1),
    j = T(0, 1),
    k = T(1, 1),
    l = T(2, 1),
    n = T(0, 2),
    o = T(1, 2);
  const L = lumaCPU;
  const acc = [0, 0, 0];
  const setDir = (w, a, b2, c2, d, e2) => {
    let lenX = 1 / Math.max(Math.max(Math.abs(d - c2), Math.abs(c2 - b2)), 1e-5);
    const dirX = d - b2;
    lenX = Math.min(1, Math.abs(dirX) * lenX) ** 2;
    let lenY = 1 / Math.max(Math.max(Math.abs(e2 - c2), Math.abs(c2 - a)), 1e-5);
    const dirY = e2 - a;
    lenY = Math.min(1, Math.abs(dirY) * lenY) ** 2;
    acc[0] += dirX * w;
    acc[1] += dirY * w;
    acc[2] += (lenX + lenY) * w;
  };
  setDir((1 - ppx) * (1 - ppy), L(b), L(e), L(f), L(g), L(j));
  setDir(ppx * (1 - ppy), L(c), L(f), L(g), L(h), L(k));
  setDir((1 - ppx) * ppy, L(f), L(i), L(j), L(k), L(n));
  setDir(ppx * ppy, L(g), L(j), L(k), L(l), L(o));
  let [dx, dy] = acc;
  const dirR = dx * dx + dy * dy,
    zro = dirR < 1 / 32768;
  if (zro) dx = 1;
  const s = zro ? 1 : 1 / Math.sqrt(Math.max(dirR, 1e-12));
  dx *= s;
  dy *= s;
  let len = acc[2] * 0.5;
  len *= len;
  const stretch = (dx * dx + dy * dy) / Math.max(Math.abs(dx), Math.abs(dy));
  const len2 = [1 + (stretch - 1) * len, 1 - 0.5 * len],
    lob = 0.5 + (1 / 4 - 0.04 - 0.5) * len,
    clp = 1 / lob;
  const aC = [0, 0, 0];
  let aW = 0;
  for (const [ox, oy, col] of [
    [0, -1, b],
    [1, -1, c],
    [-1, 1, i],
    [0, 1, j],
    [0, 0, f],
    [-1, 0, e],
    [1, 1, k],
    [2, 1, l],
    [2, 0, h],
    [1, 0, g],
    [1, 2, o],
    [0, 2, n]
  ]) {
    const offx = ox - ppx,
      offy = oy - ppy;
    const vx = (offx * dx + offy * dy) * len2[0],
      vy = (offx * -dy + offy * dx) * len2[1];
    const d2 = Math.min(vx * vx + vy * vy, clp);
    const wB = (25 / 16) * ((2 / 5) * d2 - 1) ** 2 - (25 / 16 - 1),
      wA = (lob * d2 - 1) ** 2,
      w = wB * wA;
    for (let q = 0; q < 3; q++) aC[q] += col[q] * w;
    aW += w;
  }
  return [0, 1, 2].map(q => {
    const mn = Math.min(f[q], g[q], j[q], k[q]),
      mx = Math.max(f[q], g[q], j[q], k[q]);
    return Math.min(mx, Math.max(mn, aC[q] / aW));
  });
}

export function rcasCPU(img, w, h, x, y, sharpness = RCAS_SHARPNESS) {
  const tap = (px, py) => img[Math.min(h - 1, Math.max(0, py)) * w + Math.min(w - 1, Math.max(0, px))];
  const b = tap(x, y - 1),
    d = tap(x - 1, y),
    e = tap(x, y),
    f = tap(x + 1, y),
    hh = tap(x, y + 1);
  const lobes = [0, 1, 2].map(q => {
    const mn4 = Math.min(b[q], d[q], f[q], hh[q]),
      mx4 = Math.max(b[q], d[q], f[q], hh[q]);
    const hitMin = Math.min(mn4, e[q]) / Math.max(4 * mx4, 1e-5),
      hitMax = (1 - Math.max(mx4, e[q])) / Math.min(4 * mn4 - 4, -1e-5);
    return Math.max(-hitMin, hitMax);
  });
  const lobe = Math.max(-RCAS_LIMIT, Math.min(Math.max(...lobes), 0)) * 2 ** -sharpness;
  return [0, 1, 2].map(q => (lobe * (b[q] + d[q] + hh[q] + f[q]) + e[q]) / (4 * lobe + 1));
}
