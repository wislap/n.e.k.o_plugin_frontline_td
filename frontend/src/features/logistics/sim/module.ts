// Logistics module (ADR 0025): per-tick intent resolution + site
// conversion, and the per-cycle allocation (rates, outbound, reserves,
// inbound, supply-state modifiers, utilization — see cycle.ts). Topology
// is derived state, rebuilt lazily when the completed node set changes,
// when terrain blockers change (wired by the app) or on load.
import type { ContentDb } from '../../../content/index';
import type { EntityId, FactionId, Serializable } from '../../../core/index';
import { MILLI, floorDiv } from '../../../core/index';
import { defineGridLayer, UnderConstruction } from '../../../kernel/index';
import type {
  ComponentWriter,
  GridLayerWriter,
  SimModule,
  SystemContext,
} from '../../../kernel/index';
import type { TerrainApi } from '../../terrain/sim/index';
import {
  ADJUSTABLE_CLASSES,
  CargoCapacity,
  LOGISTICS_INSPECTOR_ID,
  LogisticsLoad,
  LogisticsNetworkChannel,
  SERVICE_LAYER_ID,
  SetPrioritiesCommand,
  SupplyUpkeep,
  UNMET_REASONS,
  cargoClassCode,
} from '../protocol';
import type { CargoClassName } from '../protocol';
import {
  attachOf,
  bestSiteLink,
  collectNodeHandles,
  collectNodeIds,
  handlesEqual,
  nodeListOf,
  writeServiceLayerIfChanged,
} from './attach';
import { runCycle } from './cycle';
import { registerResolve } from './resolve';
import {
  RoadLayer,
  linkPath as linkPathQuery,
  loadRoads,
  mirrorRoads,
  paveRoads,
  refreshMultipliers,
  saveRoads,
} from './roads';
import type { LinkPath } from './roads';
import {
  CARGO_SLOTS,
  CargoStore,
  EnergyEmptyModifier,
  EnergyLowModifier,
  FixedAttach,
  Interceptor,
  LogisticsNode,
  PowerOffline,
  PowerOutModifier,
  SiteStore,
} from './components';
import { isCellResupplyLive } from './cascade';
import { buildFactionTopo } from './topology';
import type { FactionState, LogisticsEnv } from './env';
import type { ProducerFlowFn } from './flow-rates';
import type { CargoFields, ModWriter, TagWriter } from './slots';
import { sget } from './slots';
import type { FactionTopo, TopoNode } from './topology';
import { inspectLogistics, networkSnapshot } from './views';

const ServiceLayer = defineGridLayer(SERVICE_LAYER_ID, 'u8', { perFaction: true });

const GROUND_CLASS_ID = 'frontline_td:ground';
const ENERGY_ID = 'frontline_td:energy';
const UNMET_COUNT = UNMET_REASONS.length;

export interface LogisticsStart {
  faction: FactionId;
  // cargo index -> stock in units (converted to milli on start).
  stock?: ReadonlyMap<number, number>;
}

export interface LogisticsOptions {
  // Injected health-band source (combat wires it in batch C).
  healthBp?: (ctx: SystemContext, id: EntityId) => number;
  // Injected weapon presence check (sim-registry wires combat's Weapon;
  // logistics must never import combat directly).
  hasWeapon?: (ctx: SystemContext, id: EntityId) => boolean;
  producerFlow?: ProducerFlowFn;
  starts?: readonly LogisticsStart[];
}

export interface LogisticsModule extends SimModule {
  // Wired by the app to terrain.onBlockedChange (ADR 0030): unblocking
  // dirties every faction; blocking dirties only factions whose
  // sensitive set (link polylines + node rings) intersects the cells.
  blockersChanged(cells: readonly { x: number; y: number }[], blocked: boolean): void;
  // Read-only queries for other features (safe inside commands).
  // True when cell x,y is inside the faction's service coverage.
  covered(ctx: SystemContext, faction: FactionId, x: number, y: number): boolean;
  // True when cell x,y is covered by at least one node that is either
  // linked to the faction warehouse or holding local energy reserve.
  resupplyCovered(ctx: SystemContext, faction: FactionId, x: number, y: number): boolean;
  // Would a node with this top-left footprint/connect link to a
  // completed own node (same ring-distance rule as topology links)?
  connectsToNetwork(
    ctx: SystemContext,
    faction: FactionId,
    footprint: { x: number; y: number; w: number; h: number },
    connect: number,
  ): boolean;
  // Energy fill bp across the entity's CargoStore (−1 = no energy slot).
  energyBp(ctx: SystemContext, id: EntityId): number;
  // Warehouse stock in milli by cargo index (module state, not a component).
  stockOf(faction: FactionId): readonly number[];
  // True when any logistics link of `faction` suffered interception (> 0 bp)
  // in the most recent allocation cycle.
  hadInterceptedLink(faction: FactionId): boolean;
  // Pave cells at `level` in the road layer (never lowers a level).
  pave(cells: readonly { x: number; y: number }[], level: number): void;
  // Current road level at flat cell index (live, immediately updated on pave).
  roadLevel(cell: number): number;
  // The link between two node handles, oriented upstream -> downstream
  // with per-cell cumulative cost (null when not linked).
  linkPath(ctx: SystemContext, faction: FactionId, a: number, b: number): LinkPath | null;
}

export function createLogisticsModule(
  db: ContentDb,
  terrain: TerrainApi,
  options: LogisticsOptions = {},
): LogisticsModule {
  const cargoCount = db.cargos.list.length;
  // Content integrity: the ground class and the energy cargo are load-
  // bearing for movement costing and resupply — fail at module creation
  // instead of degrading silently on a bogus index.
  const groundCls = db.movementClasses.byId(GROUND_CLASS_ID)?.index;
  if (groundCls === undefined) {
    throw new Error(`logistics: content db is missing movement class '${GROUND_CLASS_ID}'`);
  }
  const energyIdx = db.cargos.byId(ENERGY_ID)?.index;
  if (energyIdx === undefined) {
    throw new Error(`logistics: content db is missing cargo '${ENERGY_ID}'`);
  }
  const states = new Map<number, FactionState>();
  function createEmptyState(): FactionState {
    return {
      stock: new Array<number>(cargoCount).fill(0),
      priorities: ADJUSTABLE_CLASSES.map((c) => cargoClassCode(c)),
      unmet: new Array<number>(UNMET_COUNT).fill(0),
      unmetExport: new Array<number>(UNMET_COUNT).fill(0),
      outBp: [],
      inBp: [],
      outSat: [],
      inSat: [],
      quotaOut: [],
      quotaIn: [],
      volOut: [],
      volIn: [],
      intercept: [],
    };
  }
  function stateOf(faction: number): FactionState {
    let s = states.get(faction);
    if (s === undefined) {
      s = createEmptyState();
      states.set(faction, s);
    }
    return s;
  }
  function peekState(faction: number): FactionState {
    return states.get(faction) ?? createEmptyState();
  }

  interface TopoEntry {
    topo: FactionTopo;
    handles: number[];
    blockerVer: number;
    dirty: boolean;
  }

  interface FactionTopoSlot {
    cycle?: TopoEntry | undefined;
    live?: TopoEntry | undefined;
    serviceHandles?: number[] | undefined;
  }

  class TopoCache {
    private readonly slots = new Map<number, FactionTopoSlot>();
    private blockerVer = 0;
    private needsPostRestoreHydrate = false;

    private slotOf(faction: number): FactionTopoSlot {
      let slot = this.slots.get(faction);
      if (slot === undefined) {
        slot = {};
        this.slots.set(faction, slot);
      }
      return slot;
    }

    private isClean(entry: TopoEntry | undefined, handles: readonly number[]): entry is TopoEntry {
      return (
        entry !== undefined &&
        !entry.dirty &&
        entry.blockerVer === this.blockerVer &&
        handlesEqual(entry.handles, handles)
      );
    }

    private build(ctx: SystemContext, ids: readonly number[]): FactionTopo {
      return buildFactionTopo(
        nodeListOf(ctx, ids),
        terrain,
        env.groundCls,
        env.roads,
        env.roadMult,
        env.roadVersion,
      );
    }

    reset(markRestore: boolean): void {
      this.slots.clear();
      this.blockerVer += 1;
      this.needsPostRestoreHydrate = markRestore;
    }

    onBlockersChanged(cells: readonly { x: number; y: number }[], blocked: boolean): void {
      if (!blocked) {
        this.blockerVer += 1;
        for (const slot of this.slots.values()) {
          if (slot.cycle !== undefined) {
            slot.cycle.dirty = true;
          }
          slot.live = undefined;
        }
        return;
      }
      const w = terrain.width;
      for (const slot of this.slots.values()) {
        if (slot.cycle !== undefined && !slot.cycle.dirty) {
          for (const c of cells) {
            if ((slot.cycle.topo.sensitive[c.y * w + c.x] ?? 0) !== 0) {
              slot.cycle.dirty = true;
              break;
            }
          }
        }
        if (slot.live !== undefined) {
          for (const c of cells) {
            if ((slot.live.topo.sensitive[c.y * w + c.x] ?? 0) !== 0) {
              slot.live = undefined;
              break;
            }
          }
        }
      }
    }

    cycleTopo(faction: number): FactionTopo | undefined {
      return this.slots.get(faction)?.cycle?.topo;
    }

    ensureHydrated(ctx: SystemContext): void {
      if (!this.needsPostRestoreHydrate) {
        return;
      }
      this.needsPostRestoreHydrate = false;
      this.slots.clear();
      for (const f of ctx.factions()) {
        const ids = collectNodeIds(ctx, f);
        const handles = collectNodeHandles(ctx, ids);
        const topo = this.build(ctx, ids);
        refreshMultipliers(env, topo);
        this.slots.set(f, {
          cycle: { topo, handles, blockerVer: this.blockerVer, dirty: false },
        });
      }
    }

    // Pure read-only up-to-date topology for mid-cycle queries: never mutates
    // `slot.cycle` or writes `ServiceLayer` so orders/inspections cannot perturb
    // cycle-aligned snapshot stats or layer change tracking.
    liveTopo(ctx: SystemContext, faction: number): FactionTopo | undefined {
      this.ensureHydrated(ctx);
      const slot = this.slotOf(faction);
      const ids = collectNodeIds(ctx, faction);
      const handles = collectNodeHandles(ctx, ids);
      if (this.isClean(slot.cycle, handles)) {
        return slot.cycle.topo;
      }
      if (this.isClean(slot.live, handles)) {
        return slot.live.topo;
      }
      const topo = this.build(ctx, ids);
      slot.live = { topo, handles, blockerVer: this.blockerVer, dirty: false };
      return topo;
    }

    syncServiceLayer(ctx: SystemContext): void {
      this.ensureHydrated(ctx);
      for (const f of ctx.factions()) {
        const slot = this.slotOf(f);
        const ids = collectNodeIds(ctx, f);
        const handles = collectNodeHandles(ctx, ids);
        if (handlesEqual(slot.serviceHandles, handles)) {
          continue;
        }
        const topo = this.liveTopo(ctx, f);
        if (topo !== undefined) {
          writeServiceLayerIfChanged(env, ctx, f, topo.covered);
          slot.serviceHandles = handles;
        }
      }
    }

    rebuildAllForCycle(ctx: SystemContext): void {
      this.needsPostRestoreHydrate = false;
      for (const f of ctx.factions()) {
        const slot = this.slotOf(f);
        const ids = collectNodeIds(ctx, f);
        const handles = collectNodeHandles(ctx, ids);
        if (!this.isClean(slot.cycle, handles)) {
          const entry: TopoEntry = this.isClean(slot.live, handles)
            ? slot.live
            : { topo: this.build(ctx, ids), handles, blockerVer: this.blockerVer, dirty: false };
          slot.cycle = entry;
          writeServiceLayerIfChanged(env, ctx, f, entry.topo.covered);
          slot.serviceHandles = handles;
        }
        slot.live = undefined;
      }
      for (const slot of this.slots.values()) {
        if (slot.cycle !== undefined) {
          refreshMultipliers(env, slot.cycle.topo);
        }
      }
    }
  }

  const topoCache = new TopoCache();

  let env: LogisticsEnv;

  return {
    id: 'frontline_td:logistics',
    blockersChanged(cells, blocked) {
      topoCache.onBlockersChanged(cells, blocked);
    },
    covered(ctx, faction, x, y) {
      if (!terrain.inBounds(x, y)) {
        return false;
      }
      const topo = topoCache.liveTopo(ctx, faction);
      if (topo === undefined) {
        return false;
      }
      const cell = Math.floor(y) * terrain.width + Math.floor(x);
      return (topo.covered[cell] ?? 0) !== 0;
    },
    resupplyCovered(ctx, faction, x, y) {
      if (!terrain.inBounds(x, y)) {
        return false;
      }
      const topo = topoCache.liveTopo(ctx, faction);
      if (topo === undefined) {
        return false;
      }
      return isCellResupplyLive(env, ctx, topo, x, y);
    },
    connectsToNetwork(ctx, faction, footprint, connect) {
      const ids = collectNodeIds(ctx, faction);
      if (ids.length === 0) {
        return false;
      }
      const site: TopoNode = {
        id: -1,
        x: footprint.x + footprint.w / 2,
        y: footprint.y + footprint.h / 2,
        connect,
        service: 0,
        vehicles: 0,
        warehouse: false,
        w: footprint.w,
        h: footprint.h,
      };
      return bestSiteLink(nodeListOf(ctx, ids), site, terrain, env.groundCls) !== null;
    },
    energyBp(ctx, id) {
      if (!ctx.has(CargoStore, id)) {
        return -1;
      }
      const store = ctx.read(CargoStore);
      let amt = 0;
      let cap = 0;
      for (let i = 0; i < CARGO_SLOTS; i++) {
        if (sget(store, 'cargo', i, id) === env.energyIdx) {
          amt += sget(store, 'amt', i, id);
          cap += sget(store, 'cap', i, id);
        }
      }
      if (cap === 0) {
        return -1;
      }
      return Math.min(10000, floorDiv(amt * 10000, cap));
    },
    stockOf(faction) {
      return peekState(faction).stock;
    },
    hadInterceptedLink(faction) {
      return peekState(faction).intercept.some((bp) => bp > 0);
    },
    pave(cells, level) {
      paveRoads(env, cells, level);
    },
    roadLevel(cell) {
      return env.roads[cell] ?? 0;
    },
    linkPath(ctx, faction, a, b) {
      return linkPathQuery(env, ctx, faction, a, b);
    },
    install(builder) {
      states.clear();
      topoCache.reset(false);
      const cargoW: ComponentWriter<CargoFields> = builder.claimWriter(CargoStore);
      const siteW: ComponentWriter<{ kind: 'u16'; converted: 'u8' }> =
        builder.claimWriter(SiteStore);
      const lowW: ModWriter = builder.claimWriter(EnergyLowModifier);
      const emptyW: ModWriter = builder.claimWriter(EnergyEmptyModifier);
      const powerOutW: ModWriter = builder.claimWriter(PowerOutModifier);
      const powerOfflineW: TagWriter = builder.claimWriter(PowerOffline);
      const layerW: GridLayerWriter = builder.claimLayerWriter(ServiceLayer);
      const roadW: GridLayerWriter = builder.claimLayerWriter(RoadLayer);
      // Spawn-time attach only (road segment parts); no system writes it.
      builder.ownComponent(FixedAttach);
      builder.ownComponent(LogisticsNode);
      builder.ownComponent(Interceptor);
      builder.bindStat(
        LogisticsLoad,
        (ctx, id) =>
          ctx.has(LogisticsNode, id) &&
          !ctx.has(UnderConstruction, id) &&
          (ctx.read(LogisticsNode).vehicles[id] ?? 0) > 0,
      );
      builder.bindStat(CargoCapacity, (ctx, id) => {
        if (!ctx.has(CargoStore, id) || ctx.has(UnderConstruction, id)) {
          return false;
        }
        const s = ctx.read(CargoStore);
        for (let k = 0; k < CARGO_SLOTS; k++) {
          if (sget(s, 'baseCap', k, id) > 0) {
            return true;
          }
        }
        return false;
      });
      builder.bindStat(SupplyUpkeep, (ctx, id) => {
        if (!ctx.has(CargoStore, id) || ctx.has(UnderConstruction, id)) {
          return false;
        }
        const s = ctx.read(CargoStore);
        for (let k = 0; k < CARGO_SLOTS; k++) {
          if (sget(s, 'rate', k, id) < 0) {
            return true;
          }
        }
        return false;
      });

      env = {
        db,
        cfg: db.logistics,
        groundCls,
        energyIdx,
        dirt: db.logistics.roadLevels[0]?.multiplierBp ?? 10000,
        terrain,
        healthBp: options.healthBp ?? (() => 10000),
        hasWeapon: options.hasWeapon ?? (() => false),
        producerFlow: options.producerFlow ?? (() => undefined),
        cargoW,
        siteW,
        lowW,
        emptyW,
        powerOutW,
        powerOfflineW,
        layerW,
        cycleTopo: (faction) => topoCache.cycleTopo(faction),
        ensureToposHydrated: (ctx) => {
          topoCache.ensureHydrated(ctx);
        },
        freshTopo: (ctx, faction) => topoCache.liveTopo(ctx, faction),
        syncServiceLayer: (ctx) => {
          topoCache.syncServiceLayer(ctx);
        },
        stateOf,
        peekState,
        attachOf: (ctx, topo, id, px, py) => attachOf(env, ctx, topo, id, px, py),
        roads: new Uint8Array(terrain.width * terrain.height),
        roadVersion: 0,
        roadDirty: false,
        roadW,
        roadMult: db.logistics.roadLevels.map((l) => l.multiplierBp),
      };

      builder.onStart(() => {
        for (const start of options.starts ?? []) {
          const s = stateOf(start.faction);
          for (const [cargo, units] of start.stock ?? new Map<number, number>()) {
            s.stock[cargo] = units * MILLI;
          }
        }
      });

      builder.state('frontline_td:logistics.state', {
        save() {
          const out: Record<string, unknown> = {};
          for (const [fid, s] of [...states.entries()].sort((a, b) => a[0] - b[0])) {
            out[String(fid)] = {
              stock: s.stock,
              priorities: s.priorities,
              unmet: s.unmet,
              unmetExport: s.unmetExport,
              outBp: s.outBp,
              inBp: s.inBp,
              outSat: s.outSat,
              inSat: s.inSat,
              quotaOut: s.quotaOut,
              quotaIn: s.quotaIn,
              volOut: s.volOut,
              volIn: s.volIn,
              intercept: s.intercept,
            };
          }
          return out as Serializable;
        },
        load(data) {
          states.clear();
          const record = data as unknown as Record<string, FactionState>;
          for (const [fid, raw] of Object.entries(record)) {
            states.set(Number(fid), {
              stock: [...raw.stock],
              priorities: [...raw.priorities],
              unmet: [...raw.unmet],
              unmetExport: [...raw.unmetExport],
              outBp: [...raw.outBp],
              inBp: [...raw.inBp],
              outSat: [...raw.outSat],
              inSat: [...raw.inSat],
              quotaOut: [...raw.quotaOut],
              quotaIn: [...raw.quotaIn],
              volOut: [...raw.volOut],
              volIn: [...raw.volIn],
              intercept: [...raw.intercept],
            });
          }
          topoCache.reset(true);
        },
      });

      builder.state('frontline_td:logistics.roads', {
        save: () => saveRoads(env),
        load: (data) => {
          loadRoads(env, data);
          topoCache.reset(true);
        },
      });

      // Road changes may land in any phase (construction runs late), so
      // the layer mirror runs in the last phase — same reason as terrain.
      builder.system({
        id: 'frontline_td:logistics.mirror_roads',
        phase: 'capture_fog',
        run(ctx) {
          mirrorRoads(env, ctx);
        },
      });

      // Per-tick resolution first: consume/deposit intents, then site
      // conversion. Registered before the cycle system so it runs first in
      // the logistics phase.
      registerResolve(builder, env, db);

      builder.system({
        id: 'frontline_td:logistics.allocate',
        phase: 'logistics',
        everyTicks: env.cfg.cycleTicks,
        offset: 0,
        run(ctx) {
          topoCache.rebuildAllForCycle(ctx);
          for (const f of ctx.factions()) {
            runCycle(env, ctx, f);
          }
        },
      });

      builder.command(SetPrioritiesCommand, (ctx, payload, issuer) => {
        const want: readonly string[] = payload.order;
        const all = new Set<string>(ADJUSTABLE_CLASSES);
        const seen = new Set<string>();
        let ok = want.length === all.size;
        for (const c of want) {
          if (!all.has(c) || seen.has(c)) {
            ok = false;
          }
          seen.add(c);
        }
        if (!ok || seen.size !== all.size) {
          ctx.reject('invalid_order');
          return;
        }
        stateOf(issuer).priorities = want.map((c) => cargoClassCode(c as CargoClassName));
      });

      builder.inspector(LOGISTICS_INSPECTOR_ID, (ctx, id) => inspectLogistics(env, ctx, id));

      builder.snapshotChannel(LogisticsNetworkChannel, (ctx, observer) =>
        networkSnapshot(env, ctx, observer),
      );
    },
  };
}
