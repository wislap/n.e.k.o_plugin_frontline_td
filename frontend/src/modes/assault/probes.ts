// Assault probes for debug/eval telemetry (M4): stock per cargo per
// faction, units/structures alive per faction, squad launches per
// faction (shared with assault.summary so waves are tracked once), and
// the lowest core hp bp per faction. All probes read serialized sim
// state or component queries — controllers never write.
import { floorDiv, MILLI } from '../../core/index';
import type { EntityId, FactionId } from '../../core/index';
import { localName, type ContentDb } from '../../content/index';
import { healthFraction } from '../../features/combat/sim/index';
import { Core, Structure } from '../../features/construction/sim/index';
import type { LogisticsModule } from '../../features/logistics/sim/index';
import { UnitKind } from '../../features/units/sim/index';
import { Faction, InWorld } from '../../kernel/index';
import type { SimModule } from '../../kernel/index';
import type { AssaultWavesSlot } from './summary';

export function createAssaultProbesModule(
  db: ContentDb,
  logistics: LogisticsModule,
  factions: readonly FactionId[],
  wavesSlot?: AssaultWavesSlot,
): SimModule {
  return {
    id: 'frontline_td:assault.probes',
    install(builder) {
      const getWavesReader = wavesSlot?.bindConsumer();

      for (const f of factions) {
        for (const cargo of db.cargos.list) {
          builder.probe(`frontline_td:assault.stock.f${f}.${localName(cargo.id)}`, () => {
            const stock = logistics.stockOf(f);
            return floorDiv(stock[cargo.index] ?? 0, MILLI);
          });
        }
        builder.probe(`frontline_td:assault.units.f${f}`, (ctx) => {
          let n = 0;
          for (const id of ctx.query([UnitKind, Faction, InWorld])) {
            if ((ctx.read(Faction).id[id as EntityId] ?? 0) === f) {
              n += 1;
            }
          }
          return n;
        });
        builder.probe(`frontline_td:assault.structures.f${f}`, (ctx) => {
          let n = 0;
          for (const id of ctx.query([Structure, Faction, InWorld])) {
            if ((ctx.read(Faction).id[id as EntityId] ?? 0) === f) {
              n += 1;
            }
          }
          return n;
        });
        builder.probe(`frontline_td:assault.waves.f${f}`, () => getWavesReader?.()(f) ?? 0);
        // Lowest core health bp (10000 = intact, −1 = no core).
        builder.probe(`frontline_td:assault.hivehp.f${f}`, (ctx) => {
          let best = -1;
          for (const id of ctx.query([Structure, Core, Faction, InWorld])) {
            if ((ctx.read(Faction).id[id as EntityId] ?? 0) !== f) {
              continue;
            }
            const bp = healthFraction(ctx, id);
            if (best < 0 || bp < best) {
              best = bp;
            }
          }
          return best;
        });
      }
    },
  };
}
