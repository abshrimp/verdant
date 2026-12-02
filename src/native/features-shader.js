// The same high-resolution local mask controls the terrain material, grass and tree culling.
export function featureWGSL(textureBinding, uniformBinding) {
  return `@group(0) @binding(${textureBinding}) var featureMap:texture_2d<f32>;
@group(0) @binding(${uniformBinding}) var<uniform> featureBounds:vec4f;
fn featureAt(xz:vec2f)->vec4f {
  let uv=(xz-featureBounds.xy)*featureBounds.w;
  if(any(uv<vec2f(0.0))||any(uv>=vec2f(1.0))){
    return vec4f(0.0);
  }
  let dim=vec2i(textureDimensions(featureMap,0));
  let p=clamp(uv*vec2f(dim)-0.5,vec2f(0.0),vec2f(dim-1));
  let i=min(vec2i(floor(p)),dim-2);
  let q=p-vec2f(i);
  return mix(mix(textureLoad(featureMap,i,0),textureLoad(featureMap,i+vec2i(1,0),0),q.x),mix(textureLoad(featureMap,i+vec2i(0,1),0),textureLoad(featureMap,i+vec2i(1,1),0),q.x),q.y);
}
`;
}
