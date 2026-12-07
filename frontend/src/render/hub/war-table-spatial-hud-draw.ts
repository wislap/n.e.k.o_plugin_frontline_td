// 2D CanvasTexture drawing routines for the War Table Z2 curved spatial
// holographic displays: renders localized astrometric telemetry, enemy threat
// matrices, contract KPI audits, and orbital drop-pod starter stock.
import type {
  WarTableIntel,
  WarTableMode,
  WarTableProjectBrief,
  WarTableSectorBrief,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';

export type SpatialHudTranslateFn = (
  key: string,
  params?: Readonly<Record<string, string | number>>,
) => string;

export const SPATIAL_HUD_CANVAS_W = 1024;
export const SPATIAL_HUD_CANVAS_H = 640;

function drawPanelFrame(
  ctx: CanvasRenderingContext2D,
  kicker: string,
  title: string,
  accent: string,
): void {
  ctx.clearRect(0, 0, SPATIAL_HUD_CANVAS_W, SPATIAL_HUD_CANVAS_H);
  // Translucent obsidian-navy plate with chamfered corner
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(SPATIAL_HUD_CANVAS_W - 36, 0);
  ctx.lineTo(SPATIAL_HUD_CANVAS_W, 36);
  ctx.lineTo(SPATIAL_HUD_CANVAS_W, SPATIAL_HUD_CANVAS_H);
  ctx.lineTo(0, SPATIAL_HUD_CANVAS_H);
  ctx.closePath();
  const bg = ctx.createLinearGradient(0, 0, 0, SPATIAL_HUD_CANVAS_H);
  bg.addColorStop(0, 'rgba(5, 13, 25, 0.86)');
  bg.addColorStop(1, 'rgba(3, 9, 18, 0.93)');
  ctx.fillStyle = bg;
  ctx.fill();

  ctx.strokeStyle = 'rgba(92, 225, 255, 0.52)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Accent left vertical rail
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 10, SPATIAL_HUD_CANVAS_H);

  // Subtle horizontal scan hairline under header
  ctx.fillStyle = 'rgba(92, 225, 255, 0.28)';
  ctx.fillRect(32, 126, SPATIAL_HUD_CANVAS_W - 64, 2);

  ctx.font = '700 26px "Cascadia Mono", Consolas, monospace';
  ctx.fillStyle = accent;
  ctx.fillText(kicker, 32, 46, SPATIAL_HUD_CANVAS_W - 84);

  ctx.font = '700 50px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = '#f2f7ff';
  ctx.fillText(title, 32, 106, SPATIAL_HUD_CANVAS_W - 64);
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number,
  maxLines: number,
): number {
  let line = '';
  let cy = y;
  let count = 0;
  for (const ch of text) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxW && line.length > 0) {
      ctx.fillText(line, x, cy);
      line = ch;
      cy += lineH;
      count += 1;
      if (count >= maxLines) return cy;
    } else {
      line = test;
    }
  }
  if (line.length > 0 && count < maxLines) {
    ctx.fillText(line, x, cy);
    cy += lineH;
  }
  return cy;
}

function drawHeaderBadge(
  ctx: CanvasRenderingContext2D,
  label: string,
  fg: string,
  bg: string,
  border: string,
): void {
  ctx.font = '700 26px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
  const w = ctx.measureText(label).width + 32;
  const x = SPATIAL_HUD_CANVAS_W - 32 - w;
  const y = 62;
  const h = 44;
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = border;
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.fillText(label, x + w * 0.5, y + 31, w - 16);
  ctx.textAlign = 'left';
}

export function drawThreatLeftPanel(
  ctx: CanvasRenderingContext2D,
  mode: WarTableMode,
  intel: WarTableIntel | null,
  selectedPlanetId: ContentId | null,
  t: SpatialHudTranslateFn,
): void {
  if (mode === 'galaxy') {
    const planet =
      intel?.planets.find((p) => p.scenarioId === selectedPlanetId) ?? intel?.planets[0] ?? null;
    if (planet === null) {
      drawPanelFrame(
        ctx,
        t('hub.wartable.hud_kicker_astrometric'),
        t('hub.wartable.no_intel'),
        '#5ce1ff',
      );
      return;
    }
    const accent =
      planet.status === 'other_contract' || planet.difficulty === 'elevated'
        ? '#ffb347'
        : '#5ce1ff';
    drawPanelFrame(
      ctx,
      t('hub.wartable.hud_kicker_sector', { code: planet.mapLocalName.toUpperCase() }),
      t(planet.titleKey),
      accent,
    );

    const statusBadge =
      planet.status === 'conquered'
        ? {
            label: t('hub.sector.conquered'),
            fg: '#6bf5c2',
            bg: 'rgba(78, 245, 190, 0.18)',
            border: 'rgba(78, 245, 190, 0.65)',
          }
        : planet.status === 'available'
          ? {
              label: t('hub.wartable.planet_available'),
              fg: '#9deaff',
              bg: 'rgba(92, 225, 255, 0.18)',
              border: 'rgba(92, 225, 255, 0.65)',
            }
          : planet.status === 'other_contract'
            ? {
                label: t('hub.wartable.planet_other_contract'),
                fg: '#ffd479',
                bg: 'rgba(255, 179, 71, 0.2)',
                border: 'rgba(255, 179, 71, 0.72)',
              }
            : {
                label: t('hub.wartable.locked_short'),
                fg: '#ffb8a0',
                bg: 'rgba(255, 107, 66, 0.2)',
                border: 'rgba(255, 107, 66, 0.65)',
              };
    drawHeaderBadge(ctx, statusBadge.label, statusBadge.fg, statusBadge.bg, statusBadge.border);

    ctx.font = '600 34px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#dcecff';
    const nextY = drawWrappedText(
      ctx,
      t(planet.descKey),
      32,
      176,
      SPATIAL_HUD_CANVAS_W - 64,
      48,
      3,
    );

    const pills = [
      `${t('hub.wartable.garrison_total')}: ${planet.totalEnemies}`,
      planet.hasAirThreat ? t('hub.wartable.air_alert') : t('hub.wartable.ground_only'),
      `${t('hub.wartable.ruins_count')}: ${planet.ruinCount}`,
    ];
    let px = 32;
    let py = Math.max(nextY + 30, 340);
    for (let i = 0; i < pills.length; i += 1) {
      const label = pills[i] ?? '';
      ctx.font = '700 30px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      const w = ctx.measureText(label).width + 36;
      if (px > 32 && px + w > SPATIAL_HUD_CANVAS_W - 32) {
        px = 32;
        py += 76;
      }
      ctx.fillStyle =
        i === 1 && planet.hasAirThreat ? 'rgba(255, 107, 66, 0.24)' : 'rgba(92, 225, 255, 0.16)';
      ctx.fillRect(px, py, w, 62);
      ctx.strokeStyle = i === 1 && planet.hasAirThreat ? '#ff6b42' : 'rgba(92, 225, 255, 0.58)';
      ctx.lineWidth = 2;
      ctx.strokeRect(px, py, w, 62);
      ctx.fillStyle = i === 1 && planet.hasAirThreat ? '#ffad92' : '#c0f2ff';
      ctx.fillText(label, px + 18, py + 41, Math.min(w - 20, SPATIAL_HUD_CANVAS_W - 84));
      px += w + 16;
    }

    ctx.fillStyle = 'rgba(92, 225, 255, 0.24)';
    ctx.fillRect(32, 528, SPATIAL_HUD_CANVAS_W - 64, 2);

    if (planet.status === 'other_contract' && planet.contractTitleKey !== null) {
      ctx.font = '700 28px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#ffd479';
      ctx.fillText(
        t('hub.wartable.contract_owner_hint', { contract: t(planet.contractTitleKey) }),
        32,
        582,
        SPATIAL_HUD_CANVAS_W - 64,
      );
    } else {
      ctx.font = '700 28px "Noto Sans SC", "Microsoft YaHei UI", "Cascadia Mono", monospace';
      ctx.fillStyle = '#9cc0e0';
      ctx.fillText(
        t('hub.wartable.hud_threat_biome', {
          difficulty: t(`hub.wartable.difficulty_${planet.difficulty}`),
          biome: t(`hub.wartable.biome_${planet.biome}`),
        }),
        32,
        582,
        SPATIAL_HUD_CANVAS_W - 64,
      );
    }
    return;
  }

  const tac = intel?.tactical ?? null;
  if (tac === null) {
    drawPanelFrame(
      ctx,
      t('hub.wartable.hud_kicker_threat_matrix'),
      t('hub.wartable.no_intel'),
      '#ff6b42',
    );
    return;
  }
  const accent = tac.hasAirThreat ? '#ff8b4b' : '#5ce1ff';
  drawPanelFrame(
    ctx,
    t('hub.wartable.hud_kicker_threat_topology'),
    t('hub.wartable.hud_threat_title'),
    accent,
  );

  const maxCount = Math.max(1, tac.enemyBreakdown[0]?.count ?? 1);
  let rowY = 152;
  for (const u of tac.enemyBreakdown.slice(0, 5)) {
    const ratio = u.count / maxCount;
    ctx.font = '700 32px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = u.isAir ? '#ffb347' : u.isHeavy ? '#ff886a' : '#e6f2ff';
    ctx.fillText(t(u.titleKey), 32, rowY + 32, 240);

    const barX = 284;
    const barW = 592;
    ctx.fillStyle = 'rgba(20, 34, 52, 0.9)';
    ctx.fillRect(barX, rowY + 8, barW, 30);
    ctx.fillStyle = u.isAir ? '#ffb347' : u.isHeavy ? '#ff6b42' : '#5ce1ff';
    ctx.fillRect(barX, rowY + 8, Math.max(20, barW * ratio), 30);

    ctx.font = '700 36px "Cascadia Mono", Consolas, monospace';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(u.count).padStart(2, '0'), barX + barW + 24, rowY + 35);
    rowY += 74;
  }

  ctx.fillStyle = 'rgba(92, 225, 255, 0.24)';
  ctx.fillRect(32, 536, SPATIAL_HUD_CANVAS_W - 64, 2);

  ctx.font = '700 28px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = '#a8d2f2';
  const topoSummary = `${t('hub.wartable.topo_grid', { w: tac.gridWidth, h: tac.gridHeight })}  ·  ${t('hub.wartable.topo_elev', { lvl: tac.maxElevation })}  ·  ${t('hub.wartable.topo_water', { pct: tac.waterPct })}`;
  ctx.fillText(topoSummary, 32, 590, SPATIAL_HUD_CANVAS_W - 64);
}

export function drawLogisticsRightPanel(
  ctx: CanvasRenderingContext2D,
  mode: WarTableMode,
  intel: WarTableIntel | null,
  activeProject: WarTableProjectBrief | null,
  selectedSector: WarTableSectorBrief | null,
  t: SpatialHudTranslateFn,
): void {
  const kpis = activeProject?.kpis ?? [];

  if (mode === 'galaxy') {
    drawPanelFrame(
      ctx,
      t('hub.wartable.hud_kicker_contract_kpi'),
      activeProject !== null ? t(activeProject.titleKey) : t('hub.wartable.hud_contract_title'),
      '#4ef5be',
    );
    if (activeProject !== null) {
      drawHeaderBadge(
        ctx,
        `${activeProject.conqueredCount}/${activeProject.totalSectors}`,
        '#5affca',
        'rgba(78, 245, 190, 0.16)',
        'rgba(78, 245, 190, 0.65)',
      );
    }

    if (kpis.length === 0) {
      ctx.font = '600 32px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#9bb2c9';
      ctx.fillText(t('hub.wartable.no_kpis'), 32, 200, SPATIAL_HUD_CANVAS_W - 64);
      return;
    }

    let cardY = 148;
    const cardH = 142;
    for (const kpi of kpis.slice(0, 3)) {
      ctx.fillStyle = 'rgba(10, 22, 38, 0.9)';
      ctx.fillRect(32, cardY, SPATIAL_HUD_CANVAS_W - 64, cardH);
      ctx.strokeStyle = 'rgba(78, 245, 190, 0.42)';
      ctx.lineWidth = 2;
      ctx.strokeRect(32, cardY, SPATIAL_HUD_CANVAS_W - 64, cardH);
      ctx.fillStyle = '#4ef5be';
      ctx.fillRect(32, cardY, 6, cardH);

      ctx.font = '700 30px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#f2f7ff';
      ctx.fillText(t(kpi.titleKey), 54, cardY + 42, 500);

      ctx.font = '700 25px "Noto Sans SC", "Microsoft YaHei UI", "Cascadia Mono", monospace';
      ctx.fillStyle = '#ffbe5c';
      ctx.textAlign = 'right';
      ctx.fillText(
        t('hub.contracts.kpi_reward', {
          credits: kpi.rewardCredits,
          research: kpi.rewardResearch,
          practice: kpi.rewardPractice,
        }),
        SPATIAL_HUD_CANVAS_W - 48,
        cardY + 42,
        400,
      );
      ctx.textAlign = 'left';

      ctx.font = '500 25px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#b9d4ee';
      drawWrappedText(
        ctx,
        t(kpi.descKey, { threshold: kpi.threshold }),
        54,
        cardY + 84,
        SPATIAL_HUD_CANVAS_W - 104,
        34,
        2,
      );
      cardY += cardH + 14;
    }
    return;
  }

  drawPanelFrame(
    ctx,
    t('hub.wartable.hud_kicker_logistics_kpi'),
    t('hub.wartable.hud_logistics_title'),
    '#5ce1ff',
  );

  const tac = intel?.tactical ?? null;
  if (tac !== null) {
    ctx.font = '700 28px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#98eeff';
    ctx.fillText(t('hub.wartable.drop_stock_label'), 32, 182, SPATIAL_HUD_CANVAS_W - 64);

    let sx = 32;
    const boxW = 228;
    for (const s of tac.allyStock.slice(0, 4)) {
      ctx.fillStyle = 'rgba(11, 22, 36, 0.94)';
      ctx.fillRect(sx, 204, boxW, 110);
      ctx.strokeStyle = 'rgba(92, 225, 255, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx, 204, boxW, 110);
      ctx.font = '700 24px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#a9c7e4';
      ctx.fillText(
        t(`cargo.${s.cargoLocal}`, { defaultValue: s.cargoLocal.toUpperCase() }),
        sx + 16,
        242,
        boxW - 32,
      );
      ctx.font = '700 42px "Cascadia Mono", Consolas, monospace';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(s.amount), sx + 16, 296, boxW - 32);
      sx += boxW + 16;
    }
  }

  ctx.fillStyle = 'rgba(92, 225, 255, 0.28)';
  ctx.fillRect(32, 338, SPATIAL_HUD_CANVAS_W - 64, 2);

  let cy = 388;
  if (kpis.length === 0) {
    ctx.font = '600 30px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#9bb2c9';
    ctx.fillText(t('hub.wartable.no_kpis'), 32, cy, SPATIAL_HUD_CANVAS_W - 64);
  } else {
    for (const kpi of kpis.slice(0, 3)) {
      ctx.fillStyle = '#4ef5be';
      ctx.fillRect(32, cy - 18, 12, 12);
      ctx.font = '700 29px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#f2f7ff';
      ctx.fillText(t(kpi.titleKey), 58, cy, 520);

      ctx.font = '700 24px "Noto Sans SC", "Microsoft YaHei UI", "Cascadia Mono", monospace';
      ctx.fillStyle = '#ffbe5c';
      ctx.textAlign = 'right';
      ctx.fillText(
        t('hub.contracts.kpi_reward', {
          credits: kpi.rewardCredits,
          research: kpi.rewardResearch,
          practice: kpi.rewardPractice,
        }),
        SPATIAL_HUD_CANVAS_W - 32,
        cy,
        400,
      );
      ctx.textAlign = 'left';
      cy += 48;
    }
  }

  const bonusCount = selectedSector?.borderBonuses.length ?? 0;
  if (bonusCount > 0) {
    ctx.fillStyle = 'rgba(78, 245, 190, 0.22)';
    ctx.fillRect(32, 536, SPATIAL_HUD_CANVAS_W - 64, 2);
    ctx.font = '700 28px "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#5affca';
    ctx.fillText(
      t('hub.wartable.border_bonus_ready', { count: bonusCount }),
      32,
      590,
      SPATIAL_HUD_CANVAS_W - 64,
    );
  }
}
