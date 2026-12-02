import { Vec3 } from './math.js';
export const DAY_SECONDS = 1200;
export const wrapHour = h => ((h % 24) + 24) % 24;
export const advanceHour = (h, seconds) => wrapHour(h + (Math.max(0, seconds) * 24) / DAY_SECONDS);
export function sunAt(h) {
  const a = ((wrapHour(h) - 6) * Math.PI) / 12;
  return new Vec3(Math.cos(a), Math.sin(a) * 0.88, -Math.sin(a) * 0.475).normalize();
}
export function clockLabel(h) {
  const m = Math.floor(wrapHour(h) * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
// Keep twilight continuous after sunset; smoothstep edges must be ordered.
// Palette: bright anime-style daylight with cool shadows, golden sunset
// light with violet shadows, and a readable blue moonlit night.
export const LIGHT_WGSL = `fn daylight(y:f32)->f32{
  return smoothstep(-.12,.20,y);
}
fn twilight(y:f32)->f32{
  return (1.-smoothstep(.04,.38,abs(y)))*smoothstep(-.24,-.04,y);
}
fn goldenHour(y:f32)->f32{
  return twilight(y)*(1.0-smoothstep(.10,.32,y));
}
fn sunTint(y:f32)->vec3f{
  return mix(vec3f(1.0,.96,.86),vec3f(1.0,.68,.36),goldenHour(y));
}
fn lightTint(y:f32)->vec3f{
  let g=goldenHour(y);
  let d=max(daylight(y),g*.83);
  return mix(vec3f(.27,.38,.64),mix(vec3f(1.03,1.0,.95),vec3f(1.36,.92,.60),g),d);
}
fn fogTint(y:f32)->vec3f{
  let g=goldenHour(y);
  let d=max(daylight(y),g*.88);
  return mix(vec3f(.034,.066,.14),mix(vec3f(.62,.78,.96),vec3f(.98,.68,.54),g),d);
}
fn shadowTint(y:f32)->vec3f{
  let g=goldenHour(y);
  let d=max(daylight(y),g*.83);
  return mix(vec3f(.86,.97,1.16),mix(vec3f(.82,.92,1.13),vec3f(.80,.74,1.08),g),d);
}
`;
