// Deterministic sine-free 2D hash and bilinear value noise TSL nodes
// (safe across WebGPU/WGSL and ANGLE/D3D11 WebGL2 backends).
//
// Pitfalls & invariants:
// 1. Sine-based hashes (`fract(sin(dot(...)) * 43758.5453)`) suffer float32 phase
//    precision collapse on ANGLE/D3D11 WebGL2 and Intel iGPUs across +-340m outskirts
//    and long `uTime` offsets, producing visible grid banding; keep polynomial `fract`.
// 2. Never use native JS arithmetic (`*`, `+`, `-`, `/`) on TSL `Node` objects: JS
//    coerces nodes to `NaN` and TSL serializes `NaN.0` verbatim into Dawn WGSL
//    (`ShaderCompileError` at runtime). Always chain `.mul()` / `.add()` / `.sub()`.
// 3. In ./noise.ts, `evalFtdHashCpu` and `evalFtdValueNoiseCpu` MUST stay algebraically identical
//    to `ftdHash` and `ftdValueNoise` so pre-baked `macroFieldTex` matches live TSL.
import { dot, float, floor, Fn, fract, mix, vec2, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';

/** Sine-free deterministic 2D hash -> [0, 1) (safe across ANGLE/D3D11 WebGL2 and WebGPU). */
export const ftdHash = Fn(([p]: [Node<'vec2'>]): Node<'float'> => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar('hP3');
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({
  name: 'ftdHash',
  type: 'float',
  inputs: [{ name: 'p', type: 'vec2' }],
});

/** Bilinear 2D value noise built on `ftdHash`. Named WGSL function via setLayout. */
export const ftdValueNoise = Fn(([p]: [Node<'vec2'>]): Node<'float'> => {
  const i = floor(p);
  const fRaw = fract(p);
  const f = fRaw.mul(fRaw).mul(float(3).sub(fRaw.mul(2)));
  const a = mix(ftdHash(i), ftdHash(i.add(vec2(1, 0))), f.x);
  const b = mix(ftdHash(i.add(vec2(0, 1))), ftdHash(i.add(vec2(1, 1))), f.x);
  return mix(a, b, f.y);
}).setLayout({
  name: 'ftdValueNoise',
  type: 'float',
  inputs: [{ name: 'p', type: 'vec2' }],
});
