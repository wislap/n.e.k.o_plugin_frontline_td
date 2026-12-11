// Core TSL shader factories for the War Table holographic projection aperture:
// smoked optical glass compass reticle, volumetric condenser cone, converging
// micro-emitter beams, instanced-quad rising data motes, and orthogonal biome
// DataTexture sculpted terrain diorama shader with uReveal laser sweep.
import * as THREE from 'three';
import {
  Fn,
  If,
  Discard,
  TWO_PI,
  abs,
  atan,
  attribute,
  cameraProjectionMatrix,
  clamp,
  cos,
  dot,
  exp,
  float,
  fract,
  fwidth,
  instancedBufferAttribute,
  length,
  materialReference,
  max,
  min,
  mix,
  modelViewMatrix,
  normalLocal,
  normalView,
  normalize,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  screenDPR,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
  viewportSize,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node, type TextureNode, type UniformNode } from 'three/webgpu';
import { commitInstancedMesh } from '../instanced-mesh';

export const HOLO_CYAN = '#4ee8ff';
export const HOLO_AMBER = '#ffb248';
export const HOLO_MINT = '#4ef5be';
export const HOLO_DANGER = '#ff6b42';
export const HOLO_GOLD = '#ffd166';

// Shared immutable 1x1 placeholder surface DataTexture so terrain & water
// hologram materials never allocate per-call disposable placeholder textures
// before a sector diorama uploads its live surface map.
export const EMPTY_HOLO_SURFACE_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
})();

// Ascending transparent render-order ladder across the War Table hologram stack
// so depthWrite:false overlays always draw after the smoked glass reticle (2)
// and sculpted terrain surface (4), never reversed behind them.
export const HOLO_RENDER_ORDER = {
  GLASS: 2,
  BEAM: 3,
  TERRAIN: 4,
  WATER: 5,
  PROPS: 6,
  OVERLAY: 7,
  SHOCKWAVE: 8,
  SCANNER: 9,
  HUD_HALO: 13,
  HUD_PANEL: 14,
} as const;

interface MaterialUniformRegistry {
  readonly floats: Record<string, UniformNode<'float'>>;
  readonly vec2s: Record<string, UniformNode<'vec2'>>;
  readonly textures: Record<string, TextureNode>;
}

const uniformRegistry = new WeakMap<THREE.Material, MaterialUniformRegistry>();
const userDataFloatKeys = new WeakMap<THREE.Material, ReadonlySet<string>>();

function getOrCreateRegistry(mat: THREE.Material): MaterialUniformRegistry {
  const existing = uniformRegistry.get(mat);
  if (existing !== undefined) return existing;
  const created: MaterialUniformRegistry = { floats: {}, vec2s: {}, textures: {} };
  uniformRegistry.set(mat, created);
  return created;
}

export interface WarTableHoloMaterialOptions {
  readonly additive?: boolean | undefined;
  readonly depthWrite?: boolean | undefined;
  readonly side?: THREE.Side | undefined;
  readonly wireframe?: boolean | undefined;
  readonly floats?: Readonly<Record<string, UniformNode<'float'>>> | undefined;
  readonly vec2s?: Readonly<Record<string, UniformNode<'vec2'>>> | undefined;
  readonly textures?: Readonly<Record<string, TextureNode>> | undefined;
}

/**
 * Canonical unlit War Table hologram NodeMaterial factory: enforces `transparent: true`
 * and `fog: false` across every War Table holographic layer while atomically binding
 * uniform registries (`uTime`, `uReveal`, `uSurfaceTex`, etc.).
 */
export function createWarTableHoloMaterial(
  options?: WarTableHoloMaterialOptions,
): MeshBasicNodeMaterial {
  const additive = options?.additive === true;
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: options?.depthWrite ?? false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    ...(options?.side !== undefined ? { side: options.side } : {}),
    ...(options?.wireframe === true ? { wireframe: true } : {}),
    fog: false,
  });
  if (options?.floats !== undefined) {
    Object.assign(getOrCreateRegistry(mat).floats, options.floats);
  }
  if (options?.vec2s !== undefined) {
    Object.assign(getOrCreateRegistry(mat).vec2s, options.vec2s);
  }
  if (options?.textures !== undefined) {
    Object.assign(getOrCreateRegistry(mat).textures, options.textures);
  }
  return mat;
}

export function registerUserDataFloats(mat: THREE.Material, keys: readonly string[]): void {
  userDataFloatKeys.set(mat, new Set(keys));
}

// `@types/three` fixes `materialReference()`'s return type to `Node<unknown>`,
// stripping its TSL scalar/color channel operators; restore the declared channel type.
export function userDataFloatRef(name: string): Node<'float'> {
  return materialReference(`userData.${name}`, 'float') as unknown as Node<'float'>;
}

export function userDataColorRef(name: string): Node<'vec3'> {
  return materialReference(`userData.${name}`, 'color') as unknown as Node<'vec3'>;
}

export function setUniformFloat(mat: THREE.Material, name: string, value: number): void {
  const uNode = uniformRegistry.get(mat)?.floats[name];
  if (uNode !== undefined) {
    uNode.value = value;
    return;
  }
  if (userDataFloatKeys.get(mat)?.has(name) === true) {
    mat.userData[name] = value;
  }
}

export function setUniformVec2(mat: THREE.Material, name: string, x: number, y: number): void {
  uniformRegistry.get(mat)?.vec2s[name]?.value.set(x, y);
}

export function setUniformTexture(mat: THREE.Material, name: string, tex: THREE.DataTexture): void {
  const tNode = uniformRegistry.get(mat)?.textures[name];
  if (tNode !== undefined) tNode.value = tex;
}

export function getUniformTexture(mat: THREE.Material, name: string): THREE.Texture | undefined {
  return uniformRegistry.get(mat)?.textures[name]?.value;
}

export function createOpticalGlassReticleMaterial(): MeshBasicNodeMaterial {
  const uTime = uniform(0);
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));
  const uAmber = uniform(new THREE.Color(HOLO_AMBER));

  const mat = createWarTableHoloMaterial({ floats: { uTime } });

  mat.colorNode = Fn(() => {
    const vPos = positionLocal.xy;
    const r = length(vPos);

    // Hoist all screen-space derivatives via .toVar() before Discard() for WGSL uniform control flow.
    const fwR = max(float(0.0005), fwidth(r)).toVar('fwR');
    const ang = atan(vPos.y, vPos.x);
    const deg72 = ang.mul(72.0 / (Math.PI * 2));
    const fwDeg72 = max(float(0.0001), fwidth(deg72)).toVar('fwDeg72');
    const deg12 = ang.mul(12.0 / (Math.PI * 2));
    const fwDeg12 = max(float(0.0001), fwidth(deg12)).toVar('fwDeg12');
    const deg4 = ang.mul(4.0 / (Math.PI * 2));
    const fwDeg4 = max(float(0.0001), fwidth(deg4)).toVar('fwDeg4');
    const fwY = max(float(0.0001), fwidth(vPos.y)).toVar('fwY');
    const fwX = max(float(0.0001), fwidth(vPos.x)).toVar('fwX');

    const ringOuter = float(1.0).sub(smoothstep(0.002, fwR.mul(1.4).add(0.002), abs(r.sub(1.02))));
    const ringMid = float(1.0).sub(smoothstep(0.0014, fwR.mul(1.3).add(0.0014), abs(r.sub(0.74))));
    const ringInner = float(1.0).sub(
      smoothstep(0.0014, fwR.mul(1.3).add(0.0014), abs(r.sub(0.42))),
    );

    const tick72 = float(1.0).sub(
      smoothstep(0.06, fwDeg72.mul(1.2).add(0.06), abs(fract(deg72).sub(0.5))),
    );
    const tick12 = float(1.0).sub(
      smoothstep(0.045, fwDeg12.mul(1.2).add(0.045), abs(fract(deg12).sub(0.5))),
    );
    const card4 = float(1.0).sub(
      smoothstep(0.03, fwDeg4.mul(1.2).add(0.03), abs(fract(deg4).sub(0.5))),
    );

    const radialGate = step(0.42, r).mul(step(r, 0.94));
    const axisX = float(1.0)
      .sub(smoothstep(0.0012, fwY.mul(1.3).add(0.0012), abs(vPos.y)))
      .mul(radialGate);
    const axisY = float(1.0)
      .sub(smoothstep(0.0012, fwX.mul(1.3).add(0.0012), abs(vPos.x)))
      .mul(radialGate);

    const minorBand = step(0.955, r).mul(step(r, 1.005));
    const majorBand = step(0.915, r).mul(step(r, 1.015));
    // Euclidean modulo via fract() so negative (ang - uTime) wraps cleanly in WGSL.
    const sweepAng = fract(ang.sub(uTime.mul(0.38)).div(TWO_PI)).mul(TWO_PI);
    const sweep = exp(sweepAng.mul(-4.8))
      .mul(smoothstep(0.24, 0.96, r))
      .mul(float(1.0).sub(smoothstep(0.96, 1.03, r)));

    const lineMask = ringOuter
      .mul(0.52)
      .add(ringMid.mul(0.22))
      .add(ringInner.mul(0.24))
      .add(tick72.mul(minorBand).mul(0.24))
      .add(tick12.mul(majorBand).mul(0.48))
      .add(axisX.add(axisY).mul(0.12));

    const cardMask = card4.mul(step(0.9, r)).mul(step(r, 1.025));
    const col = vec3(0.008, 0.024, 0.048)
      .add(uCyan.mul(lineMask.mul(0.68).add(sweep.mul(0.18))))
      .add(uAmber.mul(cardMask.mul(0.56)));

    const baseAlpha = mix(0.46, 0.34, smoothstep(0.18, 1.04, r));
    const alpha = clamp(
      baseAlpha.add(lineMask.mul(0.38)).add(cardMask.mul(0.32)).add(sweep.mul(0.12)),
      0.0,
      0.88,
    );

    const out = vec4(col, alpha).toVar('glassOut');
    Discard(r.greaterThan(1.06));
    return out;
  })();

  return mat;
}

export function createProjectionBeamMaterial(): MeshBasicNodeMaterial {
  const uTime = uniform(0);
  const uPulse = uniform(0);
  const uColor = uniform(new THREE.Color(HOLO_CYAN));

  const mat = createWarTableHoloMaterial({
    additive: true,
    side: THREE.DoubleSide,
    floats: { uTime, uPulse },
  });

  mat.colorNode = Fn(() => {
    const vUv = uv();
    const ndotv = abs(dot(normalize(normalView), normalize(positionViewDirection)));
    const edgeSoft = max(ndotv, 0.0001).pow(1.45);
    const vFade = smoothstep(0.0, 0.22, vUv.y).mul(float(1.0).sub(smoothstep(0.65, 1.0, vUv.y)));
    const scan = float(0.74).add(float(0.26).mul(sin(vUv.y.mul(28.0).sub(uTime.mul(2.4)))));
    const ribs = float(0.84).add(float(0.16).mul(sin(vUv.x.mul(50.265).add(uTime.mul(0.32)))));
    const intensity = edgeSoft
      .mul(vFade)
      .mul(scan)
      .mul(ribs)
      .mul(float(0.13).add(uPulse.mul(0.12)));
    Discard(intensity.lessThan(0.003));
    return vec4(uColor.mul(intensity), intensity);
  })();

  return mat;
}

export function createMicroEmitterBeamMaterial(): MeshBasicNodeMaterial {
  const uTime = uniform(0);
  const uColor = uniform(new THREE.Color(HOLO_CYAN));

  const mat = createWarTableHoloMaterial({
    additive: true,
    side: THREE.DoubleSide,
    floats: { uTime },
  });

  mat.colorNode = Fn(() => {
    const vUv = uv();
    const along = smoothstep(0.0, 0.14, vUv.y).mul(float(1.0).sub(smoothstep(0.35, 1.0, vUv.y)));
    const pulse = float(0.74).add(float(0.26).mul(sin(vUv.y.mul(18.0).sub(uTime.mul(3.2)))));
    const alpha = along.mul(pulse).mul(0.14);
    Discard(alpha.lessThan(0.003));
    return vec4(uColor.mul(alpha), alpha);
  })();

  return mat;
}

export function createRisingMotesSystem(software: boolean): {
  readonly points: THREE.InstancedMesh;
  readonly material: MeshBasicNodeMaterial;
  readonly geometry: THREE.BufferGeometry;
} {
  const count = software ? 44 : 112;
  const seeds = new Float32Array(count * 3);
  const pos = new Float32Array(count * 3);
  let s = 91731;
  const rand = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < count; i += 1) {
    const rad = Math.sqrt(rand()) * 0.88;
    const ang = rand() * Math.PI * 2;
    pos[i * 3] = Math.cos(ang) * rad;
    pos[i * 3 + 1] = 0.78;
    pos[i * 3 + 2] = Math.sin(ang) * rad;
    seeds[i * 3] = rand();
    seeds[i * 3 + 1] = 0.25 + rand() * 0.5;
    seeds[i * 3 + 2] = rand();
  }

  // Use an instanced billboard quad instead of THREE.Points so WebGPU renders
  // pixel-sized motes identically to WebGL2 (WebGPU locks point-list to 1px).
  const geometry = new THREE.PlaneGeometry(1, 1);
  const posAttr = new THREE.InstancedBufferAttribute(pos, 3);
  const seedAttr = new THREE.InstancedBufferAttribute(seeds, 3);
  geometry.setAttribute('aMotePos', posAttr);
  geometry.setAttribute('aSeed', seedAttr);

  const uTime = uniform(0);
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));
  const uAmber = uniform(new THREE.Color(HOLO_AMBER));

  const basePos = instancedBufferAttribute<'vec3'>(posAttr);
  const seed = instancedBufferAttribute<'vec3'>(seedAttr);
  const lifeExpr = fract(seed.x.add(uTime.mul(seed.y).mul(0.17)));
  const vLife = varying(lifeExpr, 'vMoteLife');
  const vHue = varying(seed.z, 'vMoteHue');

  const material = createWarTableHoloMaterial({
    additive: true,
    side: THREE.DoubleSide,
    floats: { uTime },
  });

  material.vertexNode = Fn(() => {
    const animPos = vec3(
      basePos.x.add(sin(uTime.mul(0.8).add(seed.x.mul(12.0))).mul(0.016)),
      basePos.y.add(lifeExpr.mul(0.52)),
      basePos.z.add(cos(uTime.mul(0.7).add(seed.y.mul(10.0))).mul(0.016)),
    );
    const mv = modelViewMatrix.mul(vec4(animPos, 1.0));
    const mvp = cameraProjectionMatrix.mul(mv);
    const pointSize = clamp(
      float(15.0)
        .add(seed.y.mul(9.0))
        .div(max(float(0.8), mv.z.negate())),
      1.5,
      5.0,
    ).mul(screenDPR);
    const offset = positionGeometry.xy.mul(pointSize).div(viewportSize.div(2.0)).mul(mvp.w);
    return mvp.add(vec4(offset, 0.0, 0.0));
  })();

  material.colorNode = Fn(() => {
    const c = uv().sub(0.5);
    const d = length(c).mul(2.0);
    const glow = exp(d.mul(d).mul(-4.4));
    const fade = smoothstep(0.0, 0.18, vLife).mul(float(1.0).sub(smoothstep(0.72, 1.0, vLife)));
    const col = select(vHue.greaterThan(0.84), uAmber, uCyan);
    const a = glow.mul(fade).mul(0.46);
    Discard(d.greaterThan(1.0));
    return vec4(col.mul(a), a);
  })();

  const points = new THREE.InstancedMesh(geometry, material, count);
  const identity = new THREE.Matrix4();
  for (let i = 0; i < count; i += 1) {
    points.setMatrixAt(i, identity);
  }
  commitInstancedMesh(points, count, { color: false });
  points.frustumCulled = false;
  points.renderOrder = HOLO_RENDER_ORDER.PROPS;
  return { points, material, geometry };
}

export function createTerrainHoloShaderMaterial(): MeshBasicNodeMaterial {
  const uTime = uniform(0);
  const uReveal = uniform(1);
  const uLayerMode = uniform(0);
  const uFocusLocal = uniform(new THREE.Vector2(0, 0));
  const uFocusStrength = uniform(0);
  const uHqLocal = uniform(new THREE.Vector2(-0.52, 0.3));
  const uSurfaceTexNode = texture(EMPTY_HOLO_SURFACE_TEX, uv());
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));
  const uAmber = uniform(new THREE.Color(HOLO_AMBER));
  const uMint = uniform(new THREE.Color(HOLO_MINT));

  const vElev = varying(attribute<'float'>('aElev', 'float'), 'vTerElev');
  const vSkirt = varying(attribute<'float'>('aSkirt', 'float'), 'vTerSkirt');

  const mat = createWarTableHoloMaterial({
    depthWrite: true,
    side: THREE.DoubleSide,
    floats: { uTime, uReveal, uLayerMode, uFocusStrength },
    vec2s: { uFocusLocal, uHqLocal },
    textures: { uSurfaceTex: uSurfaceTexNode },
  });

  mat.colorNode = Fn(() => {
    const vLocal = positionLocal;

    // Hoist all fwidth() and texture samples via .toVar() outside If() / Discard() for WGSL.
    const strata = vLocal.y.mul(48.0);
    const sLine = float(1.0)
      .sub(
        smoothstep(
          0.0,
          1.35,
          abs(fract(strata.sub(0.5)).sub(0.5)).div(max(float(0.0001), fwidth(strata))),
        ),
      )
      .toVar('terSLine');
    const cVal = vElev.mul(52.0);
    const rawContour = float(1.0)
      .sub(
        smoothstep(
          0.0,
          1.25,
          abs(fract(cVal.sub(0.5)).sub(0.5)).div(max(float(0.0001), fwidth(cVal))),
        ),
      )
      .toVar('terRawContour');
    const gCoord = vLocal.xz.mul(12.0);
    const gDist = abs(fract(gCoord.sub(0.5)).sub(0.5)).div(max(vec2(0.0001), fwidth(gCoord)));
    const gridLine = float(1.0)
      .sub(min(smoothstep(0.0, 1.15, gDist.x), smoothstep(0.0, 1.15, gDist.y)))
      .toVar('terGridLine');
    const mgCoord = vLocal.xz.mul(3.0);
    const mgDist = abs(fract(mgCoord.sub(0.5)).sub(0.5)).div(max(vec2(0.0001), fwidth(mgCoord)));
    const majorGrid = float(1.0)
      .sub(min(smoothstep(0.0, 1.25, mgDist.x), smoothstep(0.0, 1.25, mgDist.y)))
      .toVar('terMajorGrid');
    const surf = uSurfaceTexNode.toVar('terSurf');

    const n = normalize(normalView);
    const v = normalize(positionViewDirection);
    const fresBase = clamp(float(1.0).sub(abs(dot(n, v))), 0.0, 1.0);
    const fres = fresBase.mul(fresBase);
    const revealCut = mix(-0.095, 0.22, uReveal);
    const buildBand = float(1.0)
      .sub(smoothstep(0.0, 0.024, revealCut.sub(vLocal.y)))
      .mul(step(uReveal, 0.999));

    const outCol = vec4(0.0).toVar('terOutCol');

    If(vSkirt.greaterThan(0.5), () => {
      const bottomRim = float(1.0).sub(smoothstep(0.0, 0.009, abs(vLocal.y.add(0.082))));
      const vGrad = smoothstep(-0.082, 0.03, vLocal.y);
      const sCol = vec3(0.012, 0.068, 0.128)
        .mul(float(0.52).add(vGrad.mul(0.48)))
        .add(
          uCyan.mul(
            sLine.mul(0.16).add(bottomRim.mul(0.78)).add(fres.mul(0.16)).add(buildBand.mul(0.65)),
          ),
        )
        .add(uAmber.mul(buildBand.mul(0.28)));
      const sAlpha = clamp(
        float(0.42).add(sLine.mul(0.16)).add(bottomRim.mul(0.44)).add(buildBand.mul(0.3)),
        0.0,
        0.92,
      );
      outCol.assign(vec4(sCol, sAlpha));
    }).Else(() => {
      const waterVal = surf.r;
      const isForest = smoothstep(0.25, 0.75, surf.g);
      const isRock = smoothstep(0.25, 0.75, surf.b);
      const isOre = smoothstep(0.25, 0.75, surf.a);

      const waterMask = smoothstep(0.08, 0.42, waterVal);
      const deepMask = smoothstep(0.65, 0.92, waterVal);
      const shoreline = smoothstep(0.04, 0.34, waterVal).mul(
        float(1.0).sub(smoothstep(0.44, 0.82, waterVal)),
      );

      const reliefMask = smoothstep(0.008, 0.028, abs(vElev));
      const contour = rawContour.mul(float(0.12).add(reliefMask.mul(0.88)));
      // Compute terrain slope in object/local space (not view space) so camera pitch
      // never tilts flat plains into false cliff highlights.
      const nLocal = normalize(normalLocal);
      const slope = clamp(float(1.0).sub(abs(nLocal.y)), 0.0, 1.0);

      const tier1 = smoothstep(0.024, 0.06, vElev);
      const tier2 = smoothstep(0.088, 0.122, vElev);
      const baseTier = mix(vec3(0.016, 0.088, 0.155), vec3(0.048, 0.21, 0.305), tier1);
      const baseElevated = mix(
        baseTier,
        vec3(0.095, 0.33, 0.445),
        tier2.mul(float(1.0).sub(isRock)),
      );

      // Submerged seabed strata beneath translucent floating water layer.
      const bedCol = mix(vec3(0.01, 0.055, 0.125), vec3(0.005, 0.026, 0.082), deepMask);
      const baseWet = mix(baseElevated, bedCol, waterMask);
      const baseForest = mix(baseWet, vec3(0.018, 0.175, 0.142), isForest.mul(0.82));

      const rockCrest = smoothstep(0.052, 0.118, vElev);
      const rockCol = mix(vec3(0.016, 0.064, 0.118), vec3(0.052, 0.165, 0.255), rockCrest);
      const baseRock = mix(baseForest, rockCol, isRock.mul(0.94));

      const orePulse = float(0.86).add(
        float(0.14).mul(sin(uTime.mul(2.6).add(vLocal.x.mul(12.0)))),
      );
      const baseCol = mix(baseRock, uAmber.mul(orePulse.mul(0.46)), isOre.mul(0.85));

      const hqDist = length(vLocal.xz.sub(uHqLocal));
      const sweepPhase = fract(hqDist.mul(0.62).sub(uTime.mul(0.2)));
      const sweepDelta = sweepPhase.sub(0.5).mul(14.0);
      const radarWave = exp(sweepDelta.mul(sweepDelta).negate()).mul(
        smoothstep(1.35, 0.15, hqDist),
      );
      const holoScan = float(0.95).add(
        float(0.05).mul(sin(vLocal.y.mul(180.0).sub(uTime.mul(3.5)))),
      );

      const rockEdgeBoost = isRock.mul(rockCrest.mul(0.06).add(slope.mul(0.08)));
      const cyanGlow = contour
        .mul(0.28)
        .add(gridLine.mul(0.065))
        .add(majorGrid.mul(0.13))
        .add(slope.mul(0.24))
        .add(fres.mul(0.16))
        .add(radarWave.mul(0.2))
        .add(shoreline.mul(0.38))
        .add(rockEdgeBoost);

      const litCol = baseCol
        .add(uCyan.mul(cyanGlow))
        .add(uAmber.mul(isOre.mul(float(0.16).add(fres.mul(0.14)))))
        .add(uMint.mul(isForest.mul(contour).mul(0.15)))
        .mul(holoScan)
        .toVar('terLitCol');

      // Interactive tactical holo-layers (1=elevation/ramps, 2=threat, 3=resources).
      If(uLayerMode.greaterThan(0.5).and(uLayerMode.lessThan(1.5)), () => {
        const elevNorm = smoothstep(0.015, 0.115, vElev);
        litCol.assign(
          mix(
            litCol.mul(0.35),
            vec3(0.05, 0.28, 0.42).add(uCyan.mul(contour.mul(0.65).add(slope.mul(0.45)))),
            clamp(elevNorm.add(slope.mul(0.7)), 0.0, 1.0),
          ),
        );
      })
        .ElseIf(uLayerMode.greaterThanEqual(1.5).and(uLayerMode.lessThan(2.5)), () => {
          const threatPulse = float(0.5).add(
            float(0.5).mul(sin(uTime.mul(3.6).sub(hqDist.mul(14.0)))),
          );
          litCol.assign(
            litCol
              .mul(0.46)
              .add(vec3(0.28, 0.06, 0.04).mul(threatPulse.mul(0.36).add(slope.mul(0.35)))),
          );
        })
        .ElseIf(uLayerMode.greaterThanEqual(2.5), () => {
          const resHighlight = clamp(isOre.add(isForest.mul(0.72)), 0.0, 1.0);
          litCol.assign(
            mix(
              litCol.mul(0.42),
              litCol
                .mul(1.25)
                .add(uAmber.mul(isOre.mul(0.45)))
                .add(uMint.mul(isForest.mul(0.25))),
              resHighlight,
            ),
          );
        });

      If(uFocusStrength.greaterThan(0.01), () => {
        const fDist = length(vLocal.xz.sub(uFocusLocal));
        const fRingDelta = fDist.sub(0.13).mul(42.0);
        const fRing = exp(fRingDelta.mul(fRingDelta).negate());
        const fGlow = exp(fDist.mul(fDist).mul(-45.0)).mul(0.22);
        litCol.addAssign(uCyan.mul(fRing.mul(0.75).add(fGlow).mul(uFocusStrength)));
      });

      const col = min(litCol, vec3(0.76, 0.84, 0.9)).add(
        uCyan.mul(0.9).add(uAmber.mul(0.38)).mul(buildBand),
      );
      const alpha = clamp(
        float(0.76)
          .add(contour.mul(0.12))
          .add(slope.mul(0.12))
          .add(isRock.mul(0.08))
          .add(isOre.mul(0.12))
          .add(shoreline.mul(0.12))
          .add(buildBand.mul(0.22)),
        0.0,
        0.96,
      );
      outCol.assign(vec4(col, alpha));
    });

    Discard(uReveal.lessThan(0.999).and(vLocal.y.greaterThan(revealCut)));
    return outCol;
  })();

  return mat;
}
