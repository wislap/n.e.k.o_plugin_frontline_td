// Themed structure material (visual-slice item 1): FtdStandardNodeMaterial so
// structures receive light, shadow and AO, with TSL slot nodes mapping the
// geometry `aSlot` attribute (0 body, 1 trim, 2 faction accent, 3 emissive) to
// the theme palette while skipping NodeMaterial's auto instanceColor multiply.
// instanceColor still carries faction*dim (accent reads it directly); a
// per-instance `aDim` attribute carries the same dim scalar so body/trim
// darken consistently; `color` keeps the grayscale vertex shade. One material
// per theme; the caller disposes it on change.
// materials.detail > 0 adds procedural surface language: panel seams,
// hazard stripes on accent trim and a printed-code decal on top faces.
// uInfo2D dims structures into dark footprints for the tactical info view.
import * as THREE from 'three';
import {
  abs,
  attribute,
  float,
  Fn,
  fract,
  fwidth,
  instanceColor,
  max,
  min,
  mix,
  normalGeometry,
  positionGeometry,
  select,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';
import { FtdStandardNodeMaterial } from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';
import { createCodesTexture } from './decal-texture';

interface ThemedStructureUniforms {
  info2d: { value: number };
}

export interface ThemedStructureMaterial {
  material: FtdStandardNodeMaterial;
  uniforms: ThemedStructureUniforms;
  // Decal atlas when materials.detail > 0 — the caller disposes it with
  // the material on theme change/unmount.
  codes: THREE.CanvasTexture | null;
}

function hasInstanceColor(builder: NodeBuilder): boolean {
  const obj = builder.object;
  return obj instanceof THREE.InstancedMesh && obj.instanceColor !== null;
}

export function createThemedStructureMaterial(theme: RenderVisual): ThemedStructureMaterial {
  const m = theme.materials;
  const factionEmissive = m.structureEmissive === 'faction';
  const detail = m.detail > 0;
  const codes = detail ? createCodesTexture() : null;

  const uBody = uniform(new THREE.Color(m.structureBody));
  const uTrim = uniform(new THREE.Color(m.structureTrim));
  const uAccent = uniform(new THREE.Color(theme.accent));
  const uEmissive = uniform(new THREE.Color(factionEmissive ? '#ffffff' : m.structureEmissive));
  const uEmissiveIsFaction = uniform(factionEmissive ? 1 : 0);
  const uEmissiveBoost = uniform(m.emissiveBoost);
  const uDetail = uniform(m.detail);
  const uInfo2D = uniform(0);
  const uniforms: ThemedStructureUniforms = { info2d: uInfo2D };

  const vShade = attribute('color', 'vec3').toVarying('vShade');
  const vSlot = attribute('aSlot', 'float').toVarying('vSlot');
  const vDim = attribute('aDim', 'float').toVarying('vDim');
  const vLocal = positionGeometry.toVarying('vLocal');
  const vLocalN = normalGeometry.toVarying('vLocalN');

  const slotColorNode = Fn((builder: NodeBuilder) => {
    const trimM = step(0.5, vSlot).mul(float(1).sub(step(1.5, vSlot)));
    const accM = step(1.5, vSlot).mul(float(1).sub(step(2.5, vSlot)));
    let base: Node<'vec3'> = mix(uBody, uTrim, trimM);
    if (hasInstanceColor(builder)) {
      base = mix(base, instanceColor, accM);
    }

    if (detail && codes !== null) {
      // Panel seams on body surfaces: faint darker lines on a ~0.25
      // unit grid so shells read as assembled plating. Kept in uniform
      // control flow for WGSL `fwidth` and `texture` rules.
      const seamP = select(abs(vLocalN.y).greaterThan(0.5), vLocal.xz, vLocal.xy.add(vLocal.zy));
      const sw = max(fwidth(seamP), vec2(1e-4, 1e-4));
      const sg = abs(fract(seamP.mul(4).sub(0.5)).sub(0.5)).div(sw.mul(4));
      const seam = float(1)
        .sub(min(min(sg.x, sg.y), 1))
        .mul(float(1).sub(accM));
      base = base.mul(float(1).sub(seam.mul(0.1).mul(uDetail)));

      // Hazard stripes only on accent parts near the unit-box edge —
      // small warning bands at the structure's perimeter, never a
      // fully striped roof face.
      const bandM = smoothstep(0.3, 0.42, max(abs(vLocal.x), abs(vLocal.z)));
      const stripe = step(0.5, fract(vLocal.x.add(vLocal.y).mul(10)));
      base = mix(
        base,
        mix(uAccent.mul(0.22), uAccent, stripe),
        accM.mul(bandM).mul(0.6).mul(uDetail),
      );

      // Printed codes on upward body faces (stencil decals).
      const cuv = vec2(fract(vLocal.x.mul(2).add(0.5)), fract(vLocal.z.mul(2)));
      const code = texture(codes, cuv).r;
      const topMask = step(0.6, vLocalN.y);
      base = base.mul(
        float(1).sub(code.mul(0.35).mul(uDetail).mul(float(1).sub(accM)).mul(topMask)),
      );
    }

    const litColor = base.mul(vShade).mul(mix(vDim, float(1), accM));
    // Tactical info view (弱化显示): structures collapse to dark
    // graphite footprints so glyphs/markers carry the information.
    const infoColor = uTrim.mul(0.55).mul(vShade).mul(vDim);
    return vec4(mix(litColor, infoColor, uInfo2D), 1);
  })();

  const emissiveNode = Fn((builder: NodeBuilder) => {
    const emis = hasInstanceColor(builder)
      ? mix(uEmissive, instanceColor, uEmissiveIsFaction)
      : uEmissive;
    return emis.mul(step(2.5, vSlot)).mul(uEmissiveBoost).mul(vDim);
  })();

  const mat = new FtdStandardNodeMaterial({
    roughness: m.roughness,
    metalness: m.metalness,
    skipAutoInstanceColor: true,
    slotColorNode,
    emissiveNode,
  });

  return { material: mat, uniforms, codes };
}
