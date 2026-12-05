// The base content pack (ADR 0022). Contains strictly deterministic simulation
// registries so basePackManifest().contentHash tracks sim data only.
import { hashCanonical } from '../core/index';
import { cargos } from './frontline_td/cargos';
import { logisticsConfig } from './frontline_td/logistics-config';
import { archipelago04 } from './frontline_td/maps/archipelago_04';
import { canyon02 } from './frontline_td/maps/canyon_02';
import { citadel03 } from './frontline_td/maps/citadel_03';
import { proto01 } from './frontline_td/maps/proto_01';
import { movementClasses } from './frontline_td/movement-classes';
import { structures } from './frontline_td/structures';
import { surfaces } from './frontline_td/surfaces';
import { units } from './frontline_td/units';

const BASE_PACK_ID = 'frontline_td';
const BASE_PACK_VERSION = '0.1.0';
export const BASE_PACK_CONTENT = {
  surfaces,
  movementClasses,
  units,
  maps: [proto01, canyon02, citadel03, archipelago04],
  cargos,
  structures,
  logistics: logisticsConfig,
};

interface PackManifest {
  id: string;
  version: string;
  contentHash: string;
}

export function basePackManifest(): PackManifest {
  return {
    id: BASE_PACK_ID,
    version: BASE_PACK_VERSION,
    contentHash: hashCanonical(BASE_PACK_CONTENT),
  };
}
