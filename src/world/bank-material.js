// One bank material shared by terrain shading and vegetation culling.
// Horizontal widths are metres. The modest slope floor preserves a mineral
// margin on very flat terrain (and across slightly different terrain LODs).
export const BANK = Object.freeze({
  sea: Object.freeze({ core: 8, outer: 17, slopeFloor: 0.065, submergedCore: 2.5, submergedOuter: 7 }),
  lake: Object.freeze({ core: 6, outer: 11, slopeFloor: 0.08, submergedCore: 1.2, submergedOuter: 3.8 })
});
const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// Stable spatial variation: the fully bare strip never narrows below core.
export function bankWidthVariation(x, z) {
  return (
    1 +
    0.12 * (0.5 + 0.5 * Math.sin(x * 0.071 + z * 0.043)) +
    0.12 * (0.5 + 0.5 * Math.sin(x * 0.033 - z * 0.095))
  );
}
export function bankMaterial(depth, slope, x, z, lake = false) {
  const p = lake ? BANK.lake : BANK.sea;
  const dist = Math.max(0, -depth) / Math.max(p.slopeFloor, slope);
  const dry = 1 - smooth(p.core, p.outer * bankWidthVariation(x, z), dist);
  const wet = 1 - smooth(p.submergedCore, p.submergedOuter, Math.max(0, depth));
  const weight = dry * wet;
  const detail =
    Math.sin(x * 1.73 + z * 0.93) * 0.46 +
    Math.sin(x * 0.61 - z * 1.39) * 0.34 +
    Math.sin(x * 0.24 + z * 0.37) * 0.2;
  const sand = Math.max(0, Math.min(1, weight + weight * (1 - weight) * detail * 0.84));
  return { sand, grass: 1 - smooth(0.12, 0.88, sand), trees: 1 - smooth(0.01, 0.18, sand), distance: dist };
}
export function bankMaterialAt(world, x, z, renderedHeight) {
  const e = world.size / world.res,
    L = world.lake,
    lake = Math.hypot(x - L.x, z - L.z) < L.radius * 1.6,
    level = lake ? L.level : 0;
  const h = world.heightAt(x, z),
    slope =
      Math.hypot(
        world.heightAt(x + e, z) - world.heightAt(x - e, z),
        world.heightAt(x, z + e) - world.heightAt(x, z - e)
      ) /
      (2 * e);
  const a = bankMaterial(level - h, slope, x, z, lake);
  if (renderedHeight === undefined) return a;
  const b = bankMaterial(level - renderedHeight, slope, x, z, lake);
  return a.sand > b.sand ? a : b;
}
export const BANK_WGSL = /* wgsl */ `fn bankIsLake(xz:vec2f)->bool{
  return distance(xz,lake.xy)<lake.w;
}
fn bankDepthAt(xz:vec2f,h:f32)->f32{
  return select(0.0,lake.z,bankIsLake(xz))-h;
}
fn bankSlope(xz:vec2f)->f32{
  return length(worldSurface(xz).yz);
}
fn bankWidthVariation(xz:vec2f)->f32{
  return 1.0+0.12*(0.5+0.5*sin(dot(xz,vec2f(0.071,0.043))))+0.12*(0.5+0.5*sin(dot(xz,vec2f(0.033,-0.095))));
}
// Perturb the transition only: endpoints remain exactly 0 and 1.
fn mineralEdge(weight:f32,xz:vec2f)->f32{
  let detail=sin(xz.x*1.73+xz.y*.93)*.46+sin(xz.x*.61-xz.y*1.39)*.34+sin(xz.x*.24+xz.y*.37)*.20;
  return clamp(weight+weight*(1.0-weight)*detail*.84,0.0,1.0);
}
fn bankSandWeight(xz:vec2f,depth:f32,slope:f32,isLake:bool)->f32{
  let dist=max(0.0,-depth)/max(select(${BANK.sea.slopeFloor},${BANK.lake.slopeFloor},isLake),slope);
  if(dist>select(21.08,13.64,isLake)){
    return 0.0;
  }
  let dry=1.0-smoothstep(select(${BANK.sea.core}.0,${BANK.lake.core}.0,isLake),select(${BANK.sea.outer}.0,${BANK.lake.outer}.0,isLake)*bankWidthVariation(xz),dist);
  let wet=1.0-smoothstep(select(${BANK.sea.submergedCore},${BANK.lake.submergedCore},isLake),select(${BANK.sea.submergedOuter}.0,${BANK.lake.submergedOuter},isLake),max(0.0,depth));
  return mineralEdge(dry*wet,xz);
}
fn bankGrassKeep(sand:f32)->f32{
  return 1.0-smoothstep(0.12,0.88,sand);
}
fn bankTreeKeep(sand:f32)->f32{
  return 1.0-smoothstep(0.01,0.18,sand);
}
`;
