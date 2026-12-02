import { LIGHT_WGSL } from '../engine/day-night.js';
// Adapted directly from Inkwell WebGPU Grass src/lib/webgpu-grass-engine.ts (MIT).
// Original blade vertices, wind, palette, atlas and hierarchical compaction retained.
import { featureWGSL } from './features-shader.js';
import { worldWGSL } from './world-shader.js';
export const WORKGROUP_SIZE = 256,
  TILE_SIZE = 32,
  CANDIDATES_PER_TILE = 1024;
const GRASS_SHADER_COMMON =
  LIGHT_WGSL +
  /* wgsl */ `struct Uniforms {
  viewProj: mat4x4<f32>, cameraTime: vec4<f32>, field: vec4<f32>, style: vec4<f32>, viewport: vec4<f32>, worldInfo: vec4<f32>, // world size, texel, local origin cell X/Z
  lake: vec4<f32>, player: vec4<f32>, sun: vec4<f32>, enemyBounds: array<vec4<f32>, 6>,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(3) var grassSampler: sampler;
@group(0) @binding(4) var grassAtlas: texture_2d<f32>;
@group(0) @binding(6) var terrainHeight: texture_2d<f32>;
@group(0) @binding(7) var terrainDensity: texture_2d<f32>;
${worldWGSL('uniforms.worldInfo', 'uniforms.lake')}${featureWGSL(8, 9)}fn hashU32(value: u32) -> u32 {
  var x = value;
  x = x ^ (x >> 16u);
  x = x * 0x7feb352du;
  x = x ^ (x >> 15u);
  x = x * 0x846ca68bu;
  return x ^ (x >> 16u);
}
fn hash01(value: u32) -> f32 {
  return f32(hashU32(value) & 0x00ffffffu) / 16777215.0;
}
// Moving window, but global signed cell coordinates keep the same blade at the same position.
fn worldCell(candidateId:u32)->vec2i {
  let grid=u32(uniforms.field.x);
  return vec2i(i32(candidateId%grid),i32(candidateId/grid))+vec2i(uniforms.worldInfo.zw);
}
fn stableId(candidateId:u32)->u32 {
  let cell=worldCell(candidateId);
  return hashU32((bitcast<u32>(cell.x) * 0x9e3779b9u) ^ (bitcast<u32>(cell.y) * 0x85ebca6bu));
}
fn candidateRoot(candidateId: u32) -> vec3<f32> {
  let cell=worldCell(candidateId);
  let packedJitter=hashU32(stableId(candidateId)*11u+u32(uniforms.style.w));
  let jitterX=(f32(packedJitter & 0x0000ffffu)/65535.0-0.5)*uniforms.field.y*0.82;
  let jitterZ=(f32(packedJitter >> 16u)/65535.0-0.5)*uniforms.field.y*0.82;
  let xz=vec2f(cell)*uniforms.field.y+vec2f(jitterX,jitterZ);
  return vec3f(xz.x,heightAt(xz)+0.03,xz.y);
}
fn candidateKeptByDistance(candidateId: u32, root: vec3<f32>) -> bool {
  let cameraDelta = root.xz - uniforms.cameraTime.xz;
  let cameraDistanceSquared = dot(cameraDelta, cameraDelta);
  // Hold a full field for longer, then dissolve in a circular band. This is
  // intentionally radial so orbiting never exposes the old square boundary.
  let fullDensityRadius = min(uniforms.field.z * 0.72, 92.0);
  let distanceDensity = pow(1.0 - smoothstep(fullDensityRadius * fullDensityRadius, uniforms.field.z * uniforms.field.z, cameraDistanceSquared), 1.45);
  let keep = hash01(stableId(candidateId) * 29u + u32(uniforms.style.w) * 3u) < uniforms.field.w * distanceDensity;
  return keep;
}
fn candidateAccepted(candidateId: u32, root: vec3<f32>) -> bool {
  let clip = uniforms.viewProj * vec4<f32>(root + vec3<f32>(0.0, uniforms.style.z * 0.78, 0.0), 1.0);
  let inFront = clip.w > 0.0;
  let inFrustum = abs(clip.x) < clip.w * 1.08 && clip.y > -clip.w * 1.12 && clip.y < clip.w * 1.12;
  if (!inFront || !inFrustum || !candidateKeptByDistance(candidateId,root) || !land(root.xz,root.y)) {
    return false;
  }
  let feature=featureAt(root.xz);
  let exclusion=max(mineralEdge(feature.r,root.xz),feature.b*(1.0-feature.r));
  if(exclusion>0.985 || hash01(stableId(candidateId)*97u+19u)<exclusion){
    return false;
  }
  let f=forestAt(root.xz);
  let slope=bankSlope(root.xz);
  let sand=bankSandWeight(root.xz,bankDepthAt(root.xz,root.y-0.03),slope,bankIsLake(root.xz));
  return hash01(stableId(candidateId)*83u+71u)<mix(1.0,0.22,smoothstep(0.25,0.95,f))*(1.0-smoothstep(0.5,1.0,slope))*bankGrassKeep(sand);
}
fn hashWorld(value: vec2<f32>) -> f32 {
  return fract(sin(dot(value, vec2<f32>(127.1, 311.7))) * 43758.5453);
}
fn grassAtlasHash(value: vec2<f32>) -> f32 {
  var p = fract(value * vec2<f32>(0.1031, 0.1030));
  p += vec2<f32>(dot(p, p.yx + vec2<f32>(33.33)));
  return fract((p.x + p.y) * p.x);
}
fn samplePaintedGrass(root: vec3<f32>, meadowMass: f32) -> vec3<f32> {
  let textureField = vec2<f32>( root.x * 0.80 + root.z * 0.60, root.x * -0.60 + root.z * 0.80 ) * 0.045 + vec2<f32>(meadowMass * 0.42, meadowMass * -0.31);
  let variant = floor(grassAtlasHash(floor(textureField) + vec2<f32>(31.7, -17.9)) * 6.0);
  let tile = vec2<f32>(variant % 3.0, floor(variant / 3.0));
  let fieldUv = root.xz * 0.16;
  let mirroredUv = vec2<f32>(1.0) - abs(fract(fieldUv * 0.5) * 2.0 - vec2<f32>(1.0));
  let localUv = mix(vec2<f32>(0.006), vec2<f32>(0.994), mirroredUv);
  // One stable atlas lookup per vertex; explicit LOD avoids derivative work in
  // the vertex stage and suppresses distant painted-pixel shimmer.
  return pow(textureSampleLevel(grassAtlas, grassSampler, (tile + localUv) / vec2<f32>(3.0, 2.0), 1.5).rgb, vec3<f32>(2.05));
}
fn sharedGrassBladeColor(paintedSource: vec3<f32>, meadowMass: f32, seed: f32, bladeHeight: f32) -> vec3<f32> {
  let paintedLuma = dot(paintedSource, vec3<f32>(0.2126, 0.7152, 0.0722));
  var painted = mix(vec3<f32>(paintedLuma), paintedSource, 0.93);
  let meadowBand = smoothstep(-0.58, 0.58, meadowMass);
  painted = mix( painted * vec3<f32>(0.76, 0.88, 0.92), painted * vec3<f32>(1.00, 0.96, 0.76), meadowBand ) * 0.98;
  let root = painted * mix(0.72, 0.82, seed);
  let tip = painted * mix(0.96, 1.13, seed) + vec3<f32>(0.020, 0.030, 0.004);
  let gradient = pow(smoothstep(0.04, 1.0, bladeHeight), 1.28);
  return mix(root, tip, gradient);
}
struct VertexOutput {
  @builtin(position) position: vec4<f32>, @location(0) color: vec3<f32>, @location(1) bladeUv: vec2<f32>, @location(2) fog: f32, @location(3) backlight: f32,
}
fn makeGrassVertex(candidateId: u32, vertexId: u32, accepted: bool) -> VertexOutput {
  var output: VertexOutput;
  if (!accepted) {
    output.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    output.color = vec3<f32>(0.0);
    output.bladeUv = vec2<f32>(0.0);
    output.fog = 0.0;
    return output;
  }
  let root = candidateRoot(candidateId);
  let seed = u32(uniforms.style.w);
  let randomA = hash01(stableId(candidateId) * 37u + seed);
  let randomB = hash01(stableId(candidateId) * 43u + seed);
  let randomC = hash01(stableId(candidateId) * 53u + seed);
  let angle = randomA * 6.28318530718;
  let side = vec2<f32>(cos(angle), sin(angle));
  var height = uniforms.style.z * mix(0.62, 1.42, randomB);
  var enemyPush=vec2f(0.0);
  if(distance(root.xz,uniforms.player.xz)<26.0){
    for(var j=0u;j<6u;j++){
      let e=uniforms.enemyBounds[j];
      if(e.w>0.0){
        let delta=root.xz-e.xy;
        let d2=dot(delta,delta);
        let reach=e.z+0.46;
        if(d2<reach*reach){
          let d=sqrt(d2);
          let influence=(1.0-smoothstep(e.z*.65,reach,d))*e.w;
          height*=1.0-influence*.98;
          enemyPush+=delta/max(d,.08)*influence*.44;
        }
      }
    }
  }
  let distanceLod = smoothstep(min(uniforms.field.z * 0.66, 78.0), uniforms.field.z, distance(root.xz, uniforms.cameraTime.xz));
  let halfWidth = uniforms.style.y * mix(0.58, 1.26, randomC) * mix(1.0, 1.58, distanceLod);
  let windPhase = uniforms.cameraTime.w * mix(0.82, 1.38, randomC) + dot(root.xz, vec2<f32>(0.071, 0.054));
  let wind = sin(windPhase) * uniforms.style.x * mix(0.16, 0.42, randomB);
  let staticLean = (randomA - 0.5) * 0.34 * uniforms.viewport.w;
  let tipOffset = vec2<f32>(wind + staticLean, cos(windPhase * 0.77 + randomB * 5.0) * uniforms.style.x * 0.12);
  var worldPosition = root;
  var uv = vec2<f32>(0.0);
  if (vertexId == 0u) {
    worldPosition = vec3<f32>(root.x - side.x * halfWidth, root.y, root.z - side.y * halfWidth);
    uv = vec2<f32>(0.0, 0.0);
  }
  else if (vertexId == 1u) {
    worldPosition = vec3<f32>(root.x + side.x * halfWidth, root.y, root.z + side.y * halfWidth);
    uv = vec2<f32>(1.0, 0.0);
  }
  else {
    let away=root.xz-uniforms.player.xz;
    let push=away*(1.0-smoothstep(0.15,1.05,length(away)))*0.65*uniforms.player.w*uniforms.viewport.w;
    worldPosition += vec3<f32>(tipOffset.x+push.x+enemyPush.x, height, tipOffset.y+push.y+enemyPush.y);
    uv = vec2<f32>(0.5, 1.0);
  }
  let meadowMass = sin(root.x * 0.063 + root.z * 0.031) * 0.58 + sin(root.x * -0.027 + root.z * 0.052 + 1.4) * 0.42;
  let proceduralMeadow = vec3<f32>(0.24, 0.54, 0.105);
  let proceduralSunlit = vec3<f32>(0.53, 0.74, 0.17);
  let proceduralCool = vec3<f32>(0.14, 0.39, 0.105);
  let proceduralFamily = mix(proceduralMeadow, proceduralSunlit, smoothstep(0.35, 0.95, randomC));
  let plainColor = mix(proceduralFamily, proceduralCool, randomA * 0.22) * mix(0.72, 1.12, uv.y);
  output.color = plainColor;
  if (uniforms.viewport.z > 0.5) {
    let cameraDistance = distance(root.xz, uniforms.cameraTime.xz);
    var paintedSource = mix( vec3<f32>(0.13, 0.30, 0.035), vec3<f32>(0.31, 0.50, 0.075), smoothstep(-0.72, 0.68, meadowMass + randomC * 0.34) );
    // Close blades retain Hearth's authored paint. Beyond the distance where
    // a blade is sub-pixel, a palette-matched approximation avoids three
    // texture reads per triangle while the textured ground carries detail.
    if (cameraDistance < 118.0) {
      paintedSource = samplePaintedGrass(root, meadowMass);
    }
    var paintedColor = sharedGrassBladeColor(paintedSource, meadowMass, randomC, uv.y);
    // Match Hearth's restrained toon bands without introducing a per-pixel
    // lighting model. Moving gust shade keeps the field alive as a color mass.
    let gustShade = mix(0.78, 1.0, mix(randomB, smoothstep(-0.55, 0.74, sin(windPhase)), 0.46));
    paintedColor *= 1.04 * gustShade;
    output.color = paintedColor;
  }
  // Soft contact shadow under the walking avatar: grounds the character in
  // the meadow. Uses the push distance terms already evaluated per vertex.
  let toPlayer = root.xz - uniforms.player.xz;
  let playerLift = max(uniforms.player.y - root.y, 0.0);
  let contact = (1.0 - smoothstep(0.10, 0.58 + playerLift * 0.25, length(toPlayer))) * uniforms.player.w * (1.0 - smoothstep(0.5, 2.8, playerLift));
  output.color *= 1.0 - contact * mix(0.50, 0.22, uv.y);
  output.position = uniforms.viewProj * vec4<f32>(worldPosition, 1.0);
  output.bladeUv = uv;
  let opticalDistance = max(distance(root.xz, uniforms.cameraTime.xz) - 22.0, 0.0);
  output.fog = 1.0 - exp(-opticalDistance * 0.00138);
  let viewDir=normalize(uniforms.cameraTime.xyz-worldPosition+vec3f(0.0,.0001,0.0));
  output.backlight=pow(max(dot(-viewDir,uniforms.sun.xyz),0.0),3.0)*smoothstep(.15,.95,uv.y)*goldenHour(uniforms.sun.y);
  return output;
}
@fragment fn grassFragment(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let edge = smoothstep(0.0, 0.12, input.bladeUv.x) * (1.0-smoothstep(0.88, 1.0, input.bladeUv.x));
  let faceShade = select(0.82, 1.0, frontFacing);
  let baseShade = mix(0.78, 1.0, input.bladeUv.y);
  var linear = input.color * faceShade * baseShade * mix(0.94, 1.0, edge);
  let coolShade=mix(shadowTint(uniforms.sun.y),vec3f(1.0),smoothstep(.62,1.0,faceShade*baseShade));
  linear=linear*coolShade*lightTint(uniforms.sun.y)+input.color*sunTint(uniforms.sun.y)*input.backlight*.93;
  // Sunlit tips catch a little extra light, as in painted meadows.
  linear+=input.color*sunTint(uniforms.sun.y)*smoothstep(.62,1.0,input.bladeUv.y)*select(.05,.13,frontFacing)*daylight(uniforms.sun.y);
  linear = mix(linear, fogTint(uniforms.sun.y), clamp(input.fog, 0.0, 0.82));
  // Linear HDR scene target; the host applies the single final tone map.
  return vec4<f32>(linear * uniforms.sun.w, 1.0);
}
`;

const DIRECT_GRASS_SHADER = /* wgsl */ `${GRASS_SHADER_COMMON}@vertex fn grassVertex(@builtin(instance_index) instanceId: u32, @builtin(vertex_index) vertexId: u32) -> VertexOutput {
  let root = candidateRoot(instanceId);
  return makeGrassVertex(instanceId, vertexId, candidateAccepted(instanceId, root));
}
`;

export const COMPACT_GRASS_SHADER = /* wgsl */ `${GRASS_SHADER_COMMON}@group(0) @binding(1) var<storage, read> visibleCandidates: array<u32>;
@vertex fn grassVertex(@builtin(instance_index) instanceId: u32, @builtin(vertex_index) vertexId: u32) -> VertexOutput {
  return makeGrassVertex(visibleCandidates[instanceId], vertexId, true);
}
`;

export const RESET_SHADER = /* wgsl */ `struct DrawArgs {
  vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32,
}
struct DispatchArgs {
  workgroupCountX: atomic<u32>, workgroupCountY: u32, workgroupCountZ: u32,
}
@group(0) @binding(0) var<storage, read_write> drawArgs: DrawArgs;
@group(0) @binding(1) var<storage, read_write> dispatchArgs: DispatchArgs;
@compute @workgroup_size(1) fn reset() {
  drawArgs.vertexCount = 3u;
  atomicStore(&drawArgs.instanceCount, 0u);
  drawArgs.firstVertex = 0u;
  drawArgs.firstInstance = 0u;
  atomicStore(&dispatchArgs.workgroupCountX, 0u);
  dispatchArgs.workgroupCountY = 1u;
  dispatchArgs.workgroupCountZ = 1u;
}
`;

const FLAT_CULL_SHADER = /* wgsl */ `${GRASS_SHADER_COMMON}struct DrawArgs {
  vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32,
}
@group(0) @binding(1) var<storage, read_write> visibleCandidates: array<u32>;
@group(0) @binding(2) var<storage, read_write> drawArgs: DrawArgs;
@compute @workgroup_size(${WORKGROUP_SIZE}) fn compactCandidates(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let candidateId = invocation.x;
  let candidateCount = u32(uniforms.field.x) * u32(uniforms.field.x);
  if (candidateId >= candidateCount) {
    return;
  }
  let root = candidateRoot(candidateId);
  if (candidateAccepted(candidateId, root)) {
    let compactedIndex = atomicAdd(&drawArgs.instanceCount, 1u);
    visibleCandidates[compactedIndex] = candidateId;
  }
}
`;

export const TILE_CULL_SHADER = /* wgsl */ `${GRASS_SHADER_COMMON}struct DispatchArgs {
  workgroupCountX: atomic<u32>, workgroupCountY: u32, workgroupCountZ: u32,
}
@group(0) @binding(1) var<storage, read_write> visibleTiles: array<u32>;
@group(0) @binding(2) var<storage, read_write> dispatchArgs: DispatchArgs;
@compute @workgroup_size(${WORKGROUP_SIZE}) fn compactTiles(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let grid = u32(uniforms.field.x);
  let tileGrid = (grid + ${TILE_SIZE - 1}u) / ${TILE_SIZE}u;
  let tileId = invocation.x;
  if (tileId >= tileGrid * tileGrid) {
    return;
  }
  let tileX = tileId % tileGrid;
  let tileZ = tileId / tileGrid;
  let centerX = min(tileX * ${TILE_SIZE}u + ${TILE_SIZE / 2}u, grid - 1u);
  let centerZ = min(tileZ * ${TILE_SIZE}u + ${TILE_SIZE / 2}u, grid - 1u);
  let center = (vec2f(f32(centerX),f32(centerZ))+uniforms.worldInfo.zw)*uniforms.field.y;
  let tileRadius = uniforms.field.y * f32(${TILE_SIZE}) * 0.75;
  // Conservative radial tile culling on rugged terrain. Exact frustum test at blade level.
  if (distance(center, uniforms.cameraTime.xz) <= uniforms.field.z + tileRadius) {
    let index = atomicAdd(&dispatchArgs.workgroupCountX, 1u);
    visibleTiles[index] = tileId;
  }
}
`;

export const HIERARCHICAL_CULL_SHADER = /* wgsl */ `${GRASS_SHADER_COMMON}struct DrawArgs {
  vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32,
}
@group(0) @binding(1) var<storage, read> visibleTiles: array<u32>;
@group(0) @binding(2) var<storage, read_write> visibleCandidates: array<u32>;
@group(0) @binding(5) var<storage, read_write> drawArgs: DrawArgs;
@compute @workgroup_size(${WORKGROUP_SIZE}) fn compactTileCandidates( @builtin(workgroup_id) workgroup: vec3<u32>, @builtin(local_invocation_index) lane: u32 ) {
  let grid = u32(uniforms.field.x);
  let tileGrid = (grid + ${TILE_SIZE - 1}u) / ${TILE_SIZE}u;
  let tileId = visibleTiles[workgroup.x];
  let tileX = tileId % tileGrid;
  let tileZ = tileId / tileGrid;
  for (var batch = 0u; batch < ${CANDIDATES_PER_TILE / WORKGROUP_SIZE}u; batch += 1u) {
    let localId = lane + batch * ${WORKGROUP_SIZE}u;
    let localX = localId % ${TILE_SIZE}u;
    let localZ = localId / ${TILE_SIZE}u;
    let gridX = tileX * ${TILE_SIZE}u + localX;
    let gridZ = tileZ * ${TILE_SIZE}u + localZ;
    if (gridX < grid && gridZ < grid) {
      let candidateId = gridZ * grid + gridX;
      let root = candidateRoot(candidateId);
      if (candidateAccepted(candidateId, root)) {
        let compactedIndex = atomicAdd(&drawArgs.instanceCount, 1u);
        visibleCandidates[compactedIndex] = candidateId;
      }
    }
  }
}
`;
