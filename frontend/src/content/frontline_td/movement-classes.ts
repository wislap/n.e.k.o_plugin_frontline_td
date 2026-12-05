// Base-pack movement classes (ADR 0022, ADR 0075): `air` and `ground`.
import { contentId } from '../../core/index';
import type { MovementClassContent } from '../../features/terrain/content';

export const movementClasses: readonly MovementClassContent[] = [
  {
    id: contentId('frontline_td:air'),
    ignoresBlockers: true,
    ignoresHeight: true,
    ignoresSurfaceSlow: true,
    layer: 'air',
  },
  { id: contentId('frontline_td:ground') },
];
