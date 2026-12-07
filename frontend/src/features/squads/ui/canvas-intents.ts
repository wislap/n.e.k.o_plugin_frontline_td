// Squads canvas intent handlers (ADR 0062 step 4b): command.move_to
// resolves the ground cell and routes the order — squads with selected
// members get the squad order, loose units get a plain MoveCommand.
// Moved verbatim from render/input-dispatch.ts.
import { cursorState } from '../../../client/cursor';
import { useInteractionStore } from '../../../client/interaction-store';
import { useSelectionStore } from '../../../client/selection-store';
import {
  defineCanvasIntentHandler,
  type CanvasIntentHandlerDef,
} from '../../../client/canvas-input';
import { submitMoveOrder } from './squad-controls';

const MIN_FACING_DRAG_CELLS = 0.35;

function resolveFacing(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { hx: number; hy: number } | undefined {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len <= MIN_FACING_DRAG_CELLS) {
    return undefined;
  }
  return { hx: dx / len, hy: dy / len };
}

const commandMoveTo = defineCanvasIntentHandler({
  id: 'squads.command_move_to',
  kind: 'command.move_to',
  handle(intent, env, nowMs) {
    cursorState.setFacingDrag(null);
    const interaction = useInteractionStore.getState();
    if (interaction.mode !== 'command' || interaction.tool.kind !== 'none') {
      return;
    }
    const ground = env.groundAt(intent.x, intent.y);
    if (ground === null) {
      return;
    }
    const selected = [...useSelectionStore.getState().selected];
    if (selected.length === 0) {
      return;
    }
    const facingGround =
      intent.facingX !== undefined && intent.facingY !== undefined
        ? env.groundAt(intent.facingX, intent.facingY)
        : null;
    const facing =
      facingGround !== null
        ? resolveFacing(ground.x, ground.y, facingGround.x, facingGround.y)
        : undefined;
    submitMoveOrder(
      env.client,
      env.client.snapshots().latest,
      selected,
      Math.floor(ground.x),
      Math.floor(ground.y),
      intent.guard,
      intent.append,
      facing,
    );
    useSelectionStore.getState().markMoveTarget(ground.x, ground.y, nowMs);
  },
});

const commandMoveDragUpdate = defineCanvasIntentHandler({
  id: 'squads.command_move_drag_update',
  kind: 'command.move_drag_update',
  handle(intent, env) {
    const interaction = useInteractionStore.getState();
    if (interaction.mode !== 'command' || interaction.tool.kind !== 'none') {
      cursorState.setFacingDrag(null);
      return;
    }
    const anchor = env.groundAt(intent.anchorX, intent.anchorY);
    const cur = env.groundAt(intent.curX, intent.curY);
    if (anchor === null || cur === null) {
      cursorState.setFacingDrag(null);
      return;
    }
    const facing = resolveFacing(anchor.x, anchor.y, cur.x, cur.y);
    if (facing === undefined) {
      cursorState.setFacingDrag(null);
      return;
    }
    cursorState.setFacingDrag({
      anchorX: Math.floor(anchor.x) + 0.5,
      anchorY: Math.floor(anchor.y) + 0.5,
      hx: facing.hx,
      hy: facing.hy,
      guard: intent.guard,
      append: intent.append,
    });
  },
});

const commandMoveDragCancel = defineCanvasIntentHandler({
  id: 'squads.command_move_drag_cancel',
  kind: 'command.move_drag_cancel',
  handle() {
    cursorState.setFacingDrag(null);
  },
});

export const squadsCanvasIntents: readonly CanvasIntentHandlerDef[] = [
  commandMoveTo,
  commandMoveDragUpdate,
  commandMoveDragCancel,
];
