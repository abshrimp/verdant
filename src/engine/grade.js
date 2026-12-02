// Final display transform: exposure, white balance, a partly hue-preserving
// ACES fit, saturation and time-of-day split toning. The target is a bright,
// clean anime-landscape look: saturated skies that do not bleach, cool blue
// shadows by day, violet shadows at sunset, and a lifted blue night.
// GRADE_WGSL depends on LIGHT_WGSL (daylight, goldenHour). gradeCPU mirrors it
// exactly for regression tests and offline palette previews.

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const daylight = y => smooth(-0.12, 0.2, y);
const twilight = y => (1 - smooth(0.04, 0.38, Math.abs(y))) * smooth(-0.24, -0.04, y);
const goldenHour = y => twilight(y) * (1 - smooth(0.1, 0.32, y));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const LUMA = [0.2126, 0.7152, 0.0722];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const aces = x => Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));

// Palette constants, shared with the WGSL source below.
export const GRADE = {
  exposure: { night: 1.3, day: 0.93, dusk: 0.97 },
  balance: { night: [0.93, 1.0, 1.1], day: [1.0, 1.0, 1.0], dusk: [1.05, 0.98, 0.93] },
  saturation: { night: 1.06, day: 1.13, dusk: 1.12 },
  shadowTone: { night: [0.9, 0.99, 1.12], day: [0.93, 0.99, 1.09], dusk: [0.95, 0.89, 1.1] },
  highTone: { night: [0.97, 1.0, 1.04], day: [1.03, 1.01, 0.97], dusk: [1.06, 0.99, 0.9] },
  lift: { night: [0.006, 0.012, 0.026], day: [0.005, 0.007, 0.012], dusk: [0.01, 0.006, 0.016] },
  huePreserve: 0.42
};
const v3 = a => `vec3f(${a.map(n => n.toFixed(3)).join(',')})`;
const f1 = n => n.toFixed(3);
const pick = k => {
  const q = GRADE[k];
  return Array.isArray(q.day)
    ? `mix(${v3(q.night)},mix(${v3(q.day)},${v3(q.dusk)},g),d)`
    : `mix(${f1(q.night)},mix(${f1(q.day)},${f1(q.dusk)},g),d)`;
};

export const GRADE_WGSL = `fn acesFit(x:vec3f)->vec3f{
  return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0.),vec3f(1.));
}
fn gradeColor(hdr:vec3f,y:f32)->vec3f{
  let g=goldenHour(y);
  let d=max(daylight(y),g);
  let x=max(hdr*${pick('exposure')}*${pick('balance')},vec3f(0.));
  let perChannel=acesFit(x);
  let L=dot(x,vec3f(.2126,.7152,.0722));
  let Lt=acesFit(vec3f(L)).x;
  var hue=x*(Lt/max(L,1e-5));
  hue=hue/max(1.0,max(hue.r,max(hue.g,hue.b)));
  var c=mix(perChannel,hue,${f1(GRADE.huePreserve)});
  let l0=dot(c,vec3f(.2126,.7152,.0722));
  c=clamp(mix(vec3f(l0),c,${pick('saturation')}),vec3f(0.),vec3f(1.));
  let l=dot(c,vec3f(.2126,.7152,.0722));
  c*=mix(vec3f(1.),${pick('shadowTone')},1.0-smoothstep(0.0,.32,l));
  c*=mix(vec3f(1.),${pick('highTone')},smoothstep(.42,1.0,l));
  let lift=${pick('lift')};
  return clamp(c+lift*(vec3f(1.)-c),vec3f(0.),vec3f(1.));
}
`;

const pickCPU = (k, g, d) => {
  const q = GRADE[k];
  if (Array.isArray(q.day)) return mix(q.night, mix(q.day, q.dusk, g), d);
  return q.night + (q.day + (q.dusk - q.day) * g - q.night) * d;
};
// Returns display-referred linear RGB (before the final 1/2.2 encode).
export function gradeCPU(hdr, y) {
  const g = goldenHour(y),
    d = Math.max(daylight(y), g);
  const e = pickCPU('exposure', g, d),
    wb = pickCPU('balance', g, d);
  const x = hdr.map((v, i) => Math.max(0, v * e * wb[i]));
  const per = x.map(aces);
  const L = dot(x, LUMA),
    Lt = aces(L);
  let hue = x.map(v => v * (Lt / Math.max(L, 1e-5)));
  const m = Math.max(1, ...hue);
  hue = hue.map(v => v / m);
  let c = mix(per, hue, GRADE.huePreserve);
  const l0 = dot(c, LUMA),
    sat = pickCPU('saturation', g, d);
  c = c.map(v => Math.min(1, Math.max(0, l0 + (v - l0) * sat)));
  const l = dot(c, LUMA);
  const sw = 1 - smooth(0, 0.32, l),
    hw = smooth(0.42, 1, l);
  const st = pickCPU('shadowTone', g, d),
    ht = pickCPU('highTone', g, d);
  c = c.map((v, i) => v * (1 + (st[i] - 1) * sw) * (1 + (ht[i] - 1) * hw));
  const lift = pickCPU('lift', g, d);
  return c.map((v, i) => Math.min(1, Math.max(0, v + lift[i] * (1 - v))));
}
export const encodeDisplay = c => c.map(v => Math.pow(v, 1 / 2.2));
