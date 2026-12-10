// Construction-specific adapter wiring for `usePausePlanStore` (ADR 0069):
// connects pure placement evaluation and Cancel -> Place -> Activate -> Deactivate
// command flushing into the shared `client/pause-plan-store` instance.
import {
  configurePausePlanAdapter,
  usePausePlanStore,
  type PausedPlacement,
  type TogglePlacementValidation,
} from '../../../client/pause-plan-store';
import { ActivateCommand, CancelCommand, DeactivateCommand, PlaceCommand } from '../protocol';
import {
  evaluatePlacement,
  findOverlappingDraftIdForHandle,
  findPausedPlacementAt,
  freedHandlesForSnapshot,
} from '../rules/index';

const COMMAND_BATCH_LIMIT = 256;

configurePausePlanAdapter({
  canDirectPlace(target, state, validation) {
    const kind = validation.db.structures.byId(target.kindId);
    if (kind === undefined) {
      return false;
    }
    const observer = validation.snapshot.observer;
    const freedHandles = freedHandlesForSnapshot(
      validation.snapshot,
      observer,
      state.cancels,
      validation.db,
    );
    const otherReservations = state.placements.filter((p) => p.id !== target.id && !p.flushed);
    const isHostile = validation.isHostile;
    const evaluation = evaluatePlacement({
      db: validation.db,
      map: validation.map,
      snapshot: validation.snapshot,
      observer,
      kind,
      x: target.x,
      y: target.y,
      blueprint: false,
      ...(isHostile !== undefined ? { isHostile: (f) => isHostile(observer, f) } : {}),
      extraReservations: otherReservations,
      freedHandles,
    });
    return evaluation.code === 'ok';
  },
  submitFlushCommands(client, state) {
    for (let i = 0; i < state.cancels.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: CancelCommand.type,
        payload: { targets: state.cancels.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    for (const p of state.placements) {
      client.submit({
        type: PlaceCommand.type,
        payload: {
          kind: p.kindId,
          x: p.x,
          y: p.y,
          blueprint: p.blueprint,
          ...(p.blueprint && p.activate ? { activate: true } : {}),
        },
      });
    }
    for (let i = 0; i < state.activates.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: ActivateCommand.type,
        payload: { blueprints: state.activates.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    for (let i = 0; i < state.deactivates.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: DeactivateCommand.type,
        payload: { blueprints: state.deactivates.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
  },
});

export {
  findOverlappingDraftIdForHandle,
  findPausedPlacementAt,
  freedHandlesForSnapshot,
  usePausePlanStore,
  type PausedPlacement,
  type TogglePlacementValidation,
};
