// Thin wrapper around the shared 4-slot industrial PBR factory for
// ground robots and air drones.
import { createSlotPbrMaterial } from '../../../render/slot-pbr-material';
import type { FogUniforms, FtdStandardNodeMaterial } from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';

export function createThemedUnitMaterial(
  theme: RenderVisual,
  fog?: FogUniforms,
): FtdStandardNodeMaterial {
  return createSlotPbrMaterial(theme, {
    kind: 'unit',
    ...(fog !== undefined ? { fog } : {}),
  });
}
