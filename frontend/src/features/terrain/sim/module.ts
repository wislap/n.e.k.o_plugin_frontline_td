// Terrain module: writes the height/surface layers once in onStart, owns the
// dynamic blocker overlay (M3), and serializes it via builder.state. Dynamic
// blockers stay sim-internal (never broadcast as a global snapshot layer) so
// fog-of-war clients never receive unfiltered enemy structure footprints.
import type { Serializable } from '../../../core/index';
import { defineGridLayer } from '../../../kernel/index';
import type { SimModule } from '../../../kernel/index';
import type { ResolvedSurface } from '../../../content/load';
import type { TerrainGrid } from '../content';
import { TERRAIN_HEIGHT_LAYER_ID, TERRAIN_SURFACE_LAYER_ID } from '../protocol';
import { createTerrainApiWithStore, type MovementClassCapabilities } from './terrain-api';
import type { TerrainApi } from './terrain-api';

const HeightLayer = defineGridLayer(TERRAIN_HEIGHT_LAYER_ID, 'u8', {
  perFaction: false,
});
const SurfaceLayer = defineGridLayer(TERRAIN_SURFACE_LAYER_ID, 'u16', {
  perFaction: false,
});

export function createTerrainModule(
  grid: TerrainGrid,
  surfaces: readonly ResolvedSurface[],
  classes?: readonly MovementClassCapabilities[],
): { module: SimModule; api: TerrainApi } {
  const { api, blocked } = createTerrainApiWithStore(grid, surfaces, classes);
  const module: SimModule = {
    id: 'frontline_td:terrain',
    install(builder) {
      const heightWriter = builder.claimLayerWriter(HeightLayer);
      const surfaceWriter = builder.claimLayerWriter(SurfaceLayer);
      builder.state('frontline_td:terrain.blocked_overlay', {
        save(): Serializable {
          return blocked.save();
        },
        load(data: Serializable): void {
          blocked.load(data);
        },
      });
      builder.onStart((ctx) => {
        ctx.writeLayer(heightWriter).set(grid.heights);
        ctx.writeLayer(surfaceWriter).set(grid.surfaces);
      });
    },
  };
  return { module, api };
}
