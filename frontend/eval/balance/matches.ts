// Multi-sector balance runner (ADR 0037, ADR 0078): runs N seeds x eval bots
// across campaign sectors through composeMatchSetup -> resolveSetup, recording
// MatchSummary telemetry, KPI evaluations, 60s stock samples, and tick timings.
// Usage: node eval/run.ts eval/balance/matches.ts [seeds=2] [--bots=...] [--scenarios=all|...] [--unlocks=auto|none|foundry] [--limit=30]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadContent, localName } from '../../src/content/index';
import { loadMetaCatalog } from '../../src/content/meta';
import type { ContentId } from '../../src/core/index';
import { toFactionId, toTick, type FactionId } from '../../src/core/index';
import type { MetaCatalog } from '../../src/content/meta';
import {
  composeMatchSetup,
  createDefaultProfile,
  evaluateContractKpis,
  resolveDefaultProject,
} from '../../src/meta/index';
import { AssaultChannel, assaultEnded } from '../../src/modes/assault/index';
import type { AssaultState } from '../../src/modes/assault/index';
import { MatchSummaryChannel, type MatchSummary } from '../../src/protocol/index';
import { resolveSetup } from '../../src/app/resolve-setup';
import { createBalancedBot } from '../bots/balanced';
import { createCombinedArmsBot } from '../bots/combined-arms';
import { createEconomyBot } from '../bots/economy';
import { createRushBot } from '../bots/rush';
import { createTurtleBot } from '../bots/turtle';
import type { BotOptions } from '../bots/common';

const EVAL_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLAYER = toFactionId(1);
const ENEMY = toFactionId(2);
const TICKS_PER_SECOND = 20;
const DEFAULT_LIMIT_MINUTES = 30;
const SAMPLE_EVERY = 60 * TICKS_PER_SECOND;

const BOTS: Record<string, (o: BotOptions) => ReturnType<typeof createRushBot>> = {
  rush: createRushBot,
  turtle: createTurtleBot,
  economy: createEconomyBot,
  balanced: createBalancedBot,
  combined_arms: createCombinedArmsBot,
};

export function resolveProjectIdForScenario(
  meta: MetaCatalog,
  scenarioId: string,
  explicitProjectId?: string,
): string {
  if (explicitProjectId !== undefined) {
    const normalized = explicitProjectId.includes(':')
      ? explicitProjectId
      : `frontline_td:${explicitProjectId}`;
    const project = meta.projects.byId(normalized);
    if (project === undefined) {
      throw new Error(`unknown project '${normalized}'`);
    }
    if (!project.sectors.some((s) => s.scenarioId === scenarioId)) {
      throw new Error(`project '${normalized}' does not contain scenario '${scenarioId}'`);
    }
    return normalized;
  }
  const single = meta.projects.list.find(
    (p) => p.tier === 'single_sector' && p.sectors.some((s) => s.scenarioId === scenarioId),
  );
  if (single !== undefined) {
    return single.id;
  }
  const anyContaining = meta.projects.list.find((p) =>
    p.sectors.some((s) => s.scenarioId === scenarioId),
  );
  if (anyContaining !== undefined) {
    return anyContaining.id;
  }
  const fallback = resolveDefaultProject(meta);
  if (fallback === undefined) {
    throw new Error(`no campaign project available for scenario '${scenarioId}'`);
  }
  return fallback.id;
}

interface StockSample {
  tick: number;
  material: number;
  ore: number;
  energy: number;
  ammo: number;
}

const STOCK_CARGOS = {
  material: localName('frontline_td:material'),
  ore: localName('frontline_td:ore'),
  energy: localName('frontline_td:energy'),
  ammo: localName('frontline_td:ammo'),
} as const;

export function readPlayerStockSample(
  tick: number,
  probes: Readonly<Record<string, number>>,
  playerFaction: FactionId,
): StockSample {
  const prefix = `frontline_td:assault.stock.f${Number(playerFaction)}.`;
  return {
    tick,
    material: probes[`${prefix}${STOCK_CARGOS.material}`] ?? 0,
    ore: probes[`${prefix}${STOCK_CARGOS.ore}`] ?? 0,
    energy: probes[`${prefix}${STOCK_CARGOS.energy}`] ?? 0,
    ammo: probes[`${prefix}${STOCK_CARGOS.ammo}`] ?? 0,
  };
}

interface KpiRow {
  id: string;
  metric: string;
  actual: number;
  threshold: number;
  met: boolean;
}

interface MatchRow {
  scenarioId: string;
  mapId: string;
  projectId: string;
  seed: number;
  bot: string;
  foundryUnlocked: boolean;
  winner: number;
  tick: number;
  waves: number;
  hash: string;
  tickAvg: number;
  tickP95: number;
  capturesCompleted: number | null;
  constructionsCompleted: number | null;
  powerOutEntityTicks: number | null;
  interceptedCycles: number | null;
  peakUnitsAlive: number | null;
  lowestCoreHpBp: number | null;
  kpis: KpiRow[];
  stock: StockSample[];
}

function stats(samples: number[]): { avg: number; p95: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    avg: samples.reduce((a, b) => a + b, 0) / Math.max(samples.length, 1),
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0,
  };
}

type UnlocksMode = 'auto' | 'none' | 'foundry';

export function parseArgs(args: string[]): {
  seeds: number;
  botNames: string[];
  scenarioIds: string[] | 'all';
  projectId: string | undefined;
  unlocksMode: UnlocksMode;
  limitTicks: number;
} {
  const seedsArg = args.find((a) => a.startsWith('seeds='));
  let seeds = 2;
  if (seedsArg !== undefined) {
    const raw = Number(seedsArg.slice(6));
    if (!Number.isFinite(raw) || raw < 1) {
      throw new Error(`invalid seeds value '${seedsArg.slice(6)}' (expected positive integer)`);
    }
    seeds = Math.trunc(raw);
  }

  const botsArg = args.find((a) => a.startsWith('--bots='));
  const botNames = botsArg !== undefined ? botsArg.slice(7).split(',') : Object.keys(BOTS);
  for (const name of botNames) {
    if (BOTS[name] === undefined) {
      throw new Error(`unknown bot '${name}'`);
    }
  }

  const scenariosArg = args.find((a) => a.startsWith('--scenarios='));
  const rawScenarios = scenariosArg?.slice(12) ?? 'all';
  const scenarioIds: string[] | 'all' =
    rawScenarios === 'all'
      ? 'all'
      : rawScenarios.split(',').map((s) => (s.includes(':') ? s : `frontline_td:${s}`));

  const projectArg = args.find((a) => a.startsWith('--project='));
  const projectId = projectArg !== undefined ? projectArg.slice(10) : undefined;

  const unlocksArg = args.find((a) => a.startsWith('--unlocks='));
  const unlocksRaw = unlocksArg?.slice(10) ?? 'auto';
  if (unlocksRaw !== 'auto' && unlocksRaw !== 'none' && unlocksRaw !== 'foundry') {
    throw new Error(`unknown --unlocks mode '${unlocksRaw}'`);
  }

  const limitArg = args.find((a) => a.startsWith('--limit='));
  let limitMinutes = DEFAULT_LIMIT_MINUTES;
  if (limitArg !== undefined) {
    const raw = Number(limitArg.slice(8));
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new Error(`invalid --limit value '${limitArg.slice(8)}' (expected positive number)`);
    }
    limitMinutes = raw;
  }

  return {
    seeds,
    botNames,
    scenarioIds,
    projectId,
    unlocksMode: unlocksRaw,
    limitTicks: Math.max(1, Math.trunc(limitMinutes * 60 * TICKS_PER_SECOND)),
  };
}

function shouldUnlockFoundry(mode: UnlocksMode, botName: string): boolean {
  if (mode === 'foundry') {
    return true;
  }
  if (mode === 'none') {
    return false;
  }
  return botName === 'combined_arms';
}

function summarizeScenario(
  rows: readonly MatchRow[],
  botNames: readonly string[],
): Record<string, unknown> {
  console.log(
    '\nbot            wins draws losses  mean_t(s)  waves   cap  pwrOut   int  peakU  kpi_ok  tick_avg(ms)  tick_p95(ms)',
  );
  const summary: Record<string, unknown> = {};
  for (const name of botNames) {
    const rs = rows.filter((r) => r.bot === name);
    if (rs.length === 0) {
      continue;
    }
    const n = rs.length;
    const wins = rs.filter((r) => r.winner === Number(PLAYER)).length;
    const draws = rs.filter((r) => r.winner === -1).length;
    const meanT = rs.reduce((a, r) => a + r.tick, 0) / n / TICKS_PER_SECOND;
    const meanWaves = rs.reduce((a, r) => a + r.waves, 0) / n;
    const endedRows = rs.filter((r) => r.capturesCompleted !== null);
    const meanCap =
      endedRows.length > 0
        ? endedRows.reduce((a, r) => a + (r.capturesCompleted ?? 0), 0) / endedRows.length
        : null;
    const meanPwrOut =
      endedRows.length > 0
        ? endedRows.reduce((a, r) => a + (r.powerOutEntityTicks ?? 0), 0) / endedRows.length
        : null;
    const meanInt =
      endedRows.length > 0
        ? endedRows.reduce((a, r) => a + (r.interceptedCycles ?? 0), 0) / endedRows.length
        : null;
    const meanPeak =
      endedRows.length > 0
        ? endedRows.reduce((a, r) => a + (r.peakUnitsAlive ?? 0), 0) / endedRows.length
        : null;
    const kpiTotal = rs.reduce((a, r) => a + r.kpis.length, 0);
    const kpiMet = rs.reduce((a, r) => a + r.kpis.filter((k) => k.met).length, 0);
    const meanAvg = rs.reduce((a, r) => a + r.tickAvg, 0) / n;
    const p95 = Math.max(...rs.map((r) => r.tickP95));
    const fmt = (v: number | null, w: number): string =>
      (v === null ? '-' : v.toFixed(1)).padStart(w);
    const kpiLabel = kpiTotal > 0 ? `${kpiMet}/${kpiTotal}` : '-';
    console.log(
      `${name.padEnd(14)} ${String(wins).padStart(4)} ${String(draws).padStart(5)} ${String(n - wins - draws).padStart(6)}` +
        `  ${meanT.toFixed(0).padStart(9)}  ${meanWaves.toFixed(1).padStart(5)}  ${fmt(meanCap, 4)}  ${fmt(meanPwrOut, 6)}` +
        `  ${fmt(meanInt, 4)}  ${fmt(meanPeak, 5)}  ${kpiLabel.padStart(6)}  ${meanAvg.toFixed(2).padStart(12)}  ${p95.toFixed(2).padStart(12)}`,
    );
    summary[name] = {
      wins,
      draws,
      losses: n - wins - draws,
      meanSeconds: meanT,
      meanWaves,
      meanCaptures: meanCap,
      meanPowerOutEntityTicks: meanPwrOut,
      meanInterceptedCycles: meanInt,
      meanPeakUnits: meanPeak,
      kpiMet,
      kpiTotal,
      tickAvgMs: meanAvg,
      tickP95Ms: p95,
    };
  }
  return summary;
}

/** @public eval runner entry: eval/run.ts loads it dynamically. */
export function main(args: string[]): void {
  const {
    seeds,
    botNames,
    scenarioIds: rawScenarioIds,
    projectId: explicitProjectId,
    unlocksMode,
    limitTicks,
  } = parseArgs(args);

  const db = loadContent();
  const meta = loadMetaCatalog(db);
  const scenarioIds =
    rawScenarioIds === 'all' ? meta.scenarios.list.map((s) => s.id) : rawScenarioIds;
  const allFoundryUnlocks: readonly ContentId[] = meta.foundryNodes.list.map((n) => n.unlockId);

  const rows: MatchRow[] = [];
  const summaryByScenario: Record<string, unknown> = {};

  for (const scenarioId of scenarioIds) {
    const scenario = meta.scenarios.byId(scenarioId);
    if (scenario === undefined) {
      throw new Error(`unknown scenario '${scenarioId}'`);
    }
    const map = db.maps.byId(scenario.mapId);
    if (map === undefined) {
      throw new Error(`map '${scenario.mapId}' missing for scenario '${scenarioId}'`);
    }
    const projectId = resolveProjectIdForScenario(meta, scenarioId, explicitProjectId);
    const project = meta.projects.byId(projectId);
    if (project === undefined) {
      throw new Error(`project '${projectId}' missing from meta catalog`);
    }

    console.log(`\n=== ${scenarioId} (map=${scenario.mapId}, project=${projectId}) ===`);
    const scenarioRows: MatchRow[] = [];

    for (const name of botNames) {
      const make = BOTS[name];
      if (make === undefined) {
        continue;
      }
      const foundryUnlocked = shouldUnlockFoundry(unlocksMode, name);
      const baseProfile = createDefaultProfile({ seed: 0 });
      const profile = foundryUnlocked
        ? {
            ...baseProfile,
            permanent: {
              ...baseProfile.permanent,
              simUnlocks: [...allFoundryUnlocks],
            },
          }
        : baseProfile;
      const unlockedSet = new Set<string>(profile.permanent.simUnlocks);

      for (let seed = 1; seed <= seeds; seed++) {
        const setup = composeMatchSetup(db, meta, scenario, profile, { seed });
        const resolved = resolveSetup(setup, {
          timer: () => performance.now(),
          controllerFor: (faction) =>
            Number(faction) === Number(PLAYER)
              ? make({
                  faction: PLAYER,
                  db,
                  map,
                  hostile: new Set([Number(ENEMY)]),
                  unlockedIds: unlockedSet,
                })
              : undefined,
        });
        if ('error' in resolved) {
          throw new Error(`resolveSetup failed on ${scenarioId}: ${resolved.error}`);
        }
        const sim = resolved.sim;
        let end: AssaultState | null | undefined;
        let lastSnapshot = sim.snapshot(PLAYER);
        const tickMs: number[] = [];
        let prevTotal = 0;
        const samples: { tick: number; probes: Record<string, number> }[] = [];

        while (Number(sim.tick) < limitTicks && end === undefined) {
          sim.step();
          const now = Object.values(sim.timings()).reduce((a, r) => a + r.total, 0);
          tickMs.push(now - prevTotal);
          prevTotal = now;
          const tick = Number(sim.tick);
          if (tick % SAMPLE_EVERY === 0) {
            samples.push({ tick, probes: sim.probes() });
          }
          lastSnapshot = sim.snapshot(PLAYER);
          if (assaultEnded(lastSnapshot)) {
            end = lastSnapshot.channels[AssaultChannel.id] as AssaultState;
          }
        }

        const tick = Number(sim.tick);
        const t = stats(tickMs);
        const summary = lastSnapshot.channels[MatchSummaryChannel.id] as MatchSummary | undefined;
        const playerSummary = summary?.factions.find((f) => Number(f.faction) === Number(PLAYER));
        // Always include project KPIs in kpi_ok denominator even on limitTicks
        // timeout draws (where summary.ended is false and matchWon is false).
        const evalSummary: MatchSummary =
          summary?.ended === true
            ? summary
            : {
                ended: true,
                winner: -1,
                tick: toTick(tick),
                factions: [],
              };
        const kpiResults = evaluateContractKpis(
          project.kpis ?? [],
          evalSummary,
          Number(PLAYER),
          summary?.ended === true && end?.winner === Number(PLAYER),
        );

        const row: MatchRow = {
          scenarioId,
          mapId: scenario.mapId,
          projectId,
          seed,
          bot: name,
          foundryUnlocked,
          winner: end?.winner ?? -1,
          tick,
          waves: sim.probes()[`frontline_td:assault.waves.f${Number(ENEMY)}`] ?? 0,
          hash: sim.hash(),
          tickAvg: t.avg,
          tickP95: t.p95,
          capturesCompleted: playerSummary?.capturesCompleted ?? null,
          constructionsCompleted: playerSummary?.constructionsCompleted ?? null,
          powerOutEntityTicks: playerSummary?.powerOutEntityTicks ?? null,
          interceptedCycles: playerSummary?.interceptedCycles ?? null,
          peakUnitsAlive: playerSummary?.peakUnitsAlive ?? null,
          lowestCoreHpBp: playerSummary?.lowestCoreHpBp ?? null,
          kpis: kpiResults.map((k) => ({
            id: k.kpiId,
            metric: k.metric,
            actual: k.actual,
            threshold: k.threshold,
            met: k.met,
          })),
          stock: samples.map((s) => readPlayerStockSample(s.tick, s.probes, PLAYER)),
        };
        scenarioRows.push(row);
        rows.push(row);

        const kpiText =
          row.kpis.length > 0
            ? ` kpis=[${row.kpis.map((k) => `${k.metric}:${k.actual}/${k.threshold}`).join(',')}]`
            : '';
        console.log(
          `  ${name.padEnd(13)} seed=${seed} win=${String(row.winner).padStart(2)} t=${(tick / TICKS_PER_SECOND).toFixed(0).padStart(4)}s waves=${String(row.waves).padStart(2)}${kpiText}`,
        );
      }
    }

    summaryByScenario[scenarioId] = summarizeScenario(scenarioRows, botNames);
  }

  const reportsDir = path.join(EVAL_ROOT, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const reportPath = path.join(reportsDir, `balance-${stamp}.json`);
  writeFileSync(
    reportPath,
    JSON.stringify(
      {
        seeds,
        bots: botNames,
        scenarios: scenarioIds,
        unlocksMode,
        limitTicks,
        summaryByScenario,
        matches: rows,
      },
      null,
      2,
    ),
  );
  console.log(`\nreport: ${reportPath}`);
}
