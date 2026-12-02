import * as enemy from '../src/engine/enemy-shader.js';
import * as sword from '../src/engine/sword-shader.js';
import assert from 'node:assert/strict';
import * as environment from '../src/engine/environment-shaders.js';
import * as ocean from '../src/engine/ocean-sim.js';
import * as avatar from '../src/engine/avatar-shader.js';
import * as landmarks from '../src/engine/landmark-shader.js';
import * as trees from '../src/native/tree-shaders.js';
import * as grass from '../src/native/grass-shaders.js';
import * as generator from '../src/world/gpu-generator.js';
// WGSL reserved words: https://www.w3.org/TR/WGSL/#reserved-words
const reserved = new Set(
  `NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent noncoherent noperspective null nullptr of operator package packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std subroutine super target template this thread_local throw trait try type typedef typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield`.split(
    /\s+/
  )
);
// Preserve newlines for reporting; WGSL block comments may nest.
function stripComments(src) {
  let out = '',
    depth = 0;
  for (let i = 0; i < src.length; i++) {
    const pair = src.slice(i, i + 2);
    if (pair === '/*') {
      depth++;
      out += '  ';
      i++;
      continue;
    }
    if (depth && pair === '*/') {
      depth--;
      out += '  ';
      i++;
      continue;
    }
    if (depth) {
      out += src[i] === '\n' ? '\n' : ' ';
      continue;
    }
    if (pair === '//') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i++;
      }
      if (i < src.length) out += '\n';
      continue;
    }
    out += src[i];
  }
  return out;
}
function violations(code) {
  return Array.from(stripComments(code).matchAll(/[A-Za-z_][A-Za-z0-9_]*/g))
    .filter(m => reserved.has(m[0]))
    .map(m => `${code.slice(0, m.index).split('\n').length}: ${m[0]}`);
}
assert.deepEqual(violations('// macro\n/* macro /* macro */ macro */\nlet macroNoise=1.0;'), []);
assert.deepEqual(violations('let macro = 1.0;'), ['1: macro']);
let count = 0;
for (const [module, exports] of Object.entries({
  environment,
  ocean,
  avatar,
  landmarks,
  trees,
  grass,
  sword,
  enemy,
  generator
})) {
  for (const [name, code] of Object.entries(exports)) {
    if (typeof code !== 'string' || !/@(?:vertex|fragment|compute)\b/.test(code)) continue;
    assert.deepEqual(violations(code), [], `${module}.${name}: WGSL reserved word(s)`);
    count++;
  }
}
assert.ok(count >= 15);
console.log(
  `WGSL reserved-word scan: ${count} assembled shader modules PASS (lexical check, not GPU compilation)`
);
