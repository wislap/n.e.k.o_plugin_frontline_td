// Thin wrapper around the shared 4-slot industrial PBR factory for
// structure silhouettes, preserving the construction render module boundary.
import { createSlotPbrMaterial } from '../../../render/slot-pbr-material';
import type { FogUniforms, FtdStandardNodeMaterial } from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';

export function createThemedStructureMaterial(
  theme: RenderVisual,
  fog?: FogUniforms,
): FtdStandardNodeMaterial {
  return createSlotPbrMaterial(theme, {
    kind: 'structure',
    ...(fog !== undefined ? { fog } : {}),
  });
}
