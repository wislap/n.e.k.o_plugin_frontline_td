// Integrate system: apply velocity with passability checks (axis slide,
// wall/corner footprint margin clamping) and write the effective velocity.
import type { ComponentWriter, SystemContext } from '../../../kernel/index';
import { clearanceAnchorCell } from '../../terrain/rules/index';
import type { TerrainApi } from '../../terrain/sim/index';
import { Mover, Position, Velocity } from './components';
import { canStep } from './line';

// Footprint margin: fraction of the mover radius, capped inside a 1x1 cell.
const MARGIN_RADIUS = 0.75;
const MARGIN_MAX = 0.3;

function clampCornerMargin(
  marginScratch: { x: number; y: number },
  terrain: TerrainApi,
  cls: number,
  acx: number,
  acy: number,
  ox: number,
  oy: number,
  cxCorner: number,
  cyCorner: number,
  margin: number,
  marginSq: number,
): void {
  const dx = marginScratch.x - cxCorner;
  const dy = marginScratch.y - cyCorner;
  const d2 = dx * dx + dy * dy;
  if (d2 < marginSq && d2 > 1e-12 && terrain.stepCost(acx, acy, acx + ox, acy + oy, cls) < 0) {
    const d = Math.sqrt(d2);
    marginScratch.x = cxCorner + (dx / d) * margin;
    marginScratch.y = cyCorner + (dy / d) * margin;
  }
}

// Allocation-free wall and convex-corner margin clamping.
// Writes into the caller-provided marginScratch; read .x/.y immediately.
function clampFootprintMargin(
  marginScratch: { x: number; y: number },
  terrain: TerrainApi,
  cls: number,
  radius: number,
  x: number,
  y: number,
): { x: number; y: number } {
  let nx = x;
  let ny = y;
  const margin = Math.min(radius * MARGIN_RADIUS, MARGIN_MAX);
  if (margin <= 0) {
    marginScratch.x = nx;
    marginScratch.y = ny;
    return marginScratch;
  }
  const acx = clearanceAnchorCell(nx);
  const acy = clearanceAnchorCell(ny);
  const nearW = nx < acx + margin;
  const nearE = nx > acx + 1 - margin;
  const nearN = ny < acy + margin;
  const nearS = ny > acy + 1 - margin;
  if (!nearW && !nearE && !nearN && !nearS) {
    marginScratch.x = nx;
    marginScratch.y = ny;
    return marginScratch;
  }
  if (!terrain.passable(acx, acy, cls)) {
    marginScratch.x = nx;
    marginScratch.y = ny;
    return marginScratch;
  }
  const wClosed = nearW && terrain.stepCost(acx, acy, acx - 1, acy, cls) < 0;
  if (wClosed) {
    nx = acx + margin;
  }
  const eClosed = nearE && terrain.stepCost(acx, acy, acx + 1, acy, cls) < 0;
  if (eClosed) {
    nx = acx + 1 - margin;
  }
  const nClosed = nearN && terrain.stepCost(acx, acy, acx, acy - 1, cls) < 0;
  if (nClosed) {
    ny = acy + margin;
  }
  const sClosed = nearS && terrain.stepCost(acx, acy, acx, acy + 1, cls) < 0;
  if (sClosed) {
    ny = acy + 1 - margin;
  }
  marginScratch.x = nx;
  marginScratch.y = ny;
  const marginSq = margin * margin;
  if (nearW && nearN && !wClosed && !nClosed) {
    clampCornerMargin(marginScratch, terrain, cls, acx, acy, -1, -1, acx, acy, margin, marginSq);
  }
  if (nearE && nearN && !eClosed && !nClosed) {
    clampCornerMargin(marginScratch, terrain, cls, acx, acy, 1, -1, acx + 1, acy, margin, marginSq);
  }
  if (nearW && nearS && !wClosed && !sClosed) {
    clampCornerMargin(marginScratch, terrain, cls, acx, acy, -1, 1, acx, acy + 1, margin, marginSq);
  }
  if (nearE && nearS && !eClosed && !sClosed) {
    clampCornerMargin(
      marginScratch,
      terrain,
      cls,
      acx,
      acy,
      1,
      1,
      acx + 1,
      acy + 1,
      margin,
      marginSq,
    );
  }
  return marginScratch;
}

export function makeIntegrate(
  terrain: TerrainApi,
  writers: {
    pos(): ComponentWriter<{ x: 'f64'; y: 'f64' }>;
    vel(): ComponentWriter<{ x: 'f64'; y: 'f64' }>;
  },
): (ctx: SystemContext) => void {
  const marginScratch = { x: 0, y: 0 };
  return function integrate(ctx: SystemContext): void {
    const ids = ctx.query([Position, Velocity, Mover]);
    const pos = ctx.read(Position);
    const vel = ctx.read(Velocity);
    const mover = ctx.read(Mover);
    const out = ctx.write(writers.pos());
    const velOut = ctx.write(writers.vel());
    const posX = pos.x;
    const posY = pos.y;
    const velX = vel.x;
    const velY = vel.y;
    const moverRadius = mover.radius;
    const moverCls = mover.cls;
    const outX = out.x;
    const outY = out.y;
    const velOutX = velOut.x;
    const velOutY = velOut.y;
    const maxX = terrain.width - 1e-9;
    const maxY = terrain.height - 1e-9;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] ?? 0;
      const px = posX[id] ?? 0;
      const py = posY[id] ?? 0;
      const vx = velX[id] ?? 0;
      const vy = velY[id] ?? 0;
      if (vx === 0 && vy === 0) {
        outX[id] = px;
        outY[id] = py;
        velOutX[id] = 0;
        velOutY[id] = 0;
        continue;
      }
      const radius = moverRadius[id] ?? 0;
      const cls = moverCls[id] ?? 0;
      const ccx = clearanceAnchorCell(px);
      const ccy = clearanceAnchorCell(py);
      let nx = px + vx;
      let ny = py + vy;
      if (!canStep(terrain, cls, ccx, ccy, nx, ny)) {
        if (canStep(terrain, cls, ccx, ccy, nx, py)) {
          ny = py;
        } else if (canStep(terrain, cls, ccx, ccy, px, ny)) {
          nx = px;
        } else {
          nx = px;
          ny = py;
        }
      }
      const clamped = clampFootprintMargin(marginScratch, terrain, cls, radius, nx, ny);
      const finalX = Math.min(Math.max(clamped.x, 0), maxX);
      const finalY = Math.min(Math.max(clamped.y, 0), maxY);
      outX[id] = finalX;
      outY[id] = finalY;
      velOutX[id] = finalX - px;
      velOutY[id] = finalY - py;
    }
  };
}
