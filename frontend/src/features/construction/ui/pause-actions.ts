// Construction pause-plan & bulk blueprint actions (ADR 0069): keeps
// construction state classification, overlapping-draft guards, and 256-handle
// command chunking out of the global app intent router.
import i18n from 'i18next';
import { targetKeyForHandles, useInteractionStore } from '../../../client/interaction-store';
import { nextPauseUndoSeq } from '../../../client/pause-undo';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSelectionStore } from '../../../client/selection-store';
import type { SimClient } from '../../../client/sim-client';
import type { ContentDb } from '../../../content/index';
import { readChannel } from '../../../core/index';
import { useToastStore } from '../../../ui/toast-store';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  RoadWorksChannel,
  STATE_BLUEPRINT,
  STATE_WAITING,
  STRUCT_FLAG_REBUILD,
  StructuresChannel,
  type ConstructionStructures,
} from '../protocol';
import { classifyCancelSelection } from '../rules/index';
import { findOverlappingDraftIdForHandle, usePausePlanStore } from './pause-plan';

const MAX_HANDLES_PER_COMMAND = 256;
const MAX_HISTORY = 128;

function mergeUniqueHandles(
  base: readonly number[],
  added: readonly number[],
): { readonly next: readonly number[]; readonly count: number } {
  const seen = new Set(base);
  const out = [...base];
  let count = 0;
  for (const h of added) {
    if (!seen.has(h)) {
      seen.add(h);
      out.push(h);
      count += 1;
    }
  }
  return { next: out, count };
}

function applyPauseBlueprintBatch(input: {
  readonly addActivates?: readonly number[];
  readonly removeActivates?: ReadonlySet<number>;
  readonly addDeactivates?: readonly number[];
  readonly removeDeactivates?: ReadonlySet<number>;
}): boolean {
  let changed = false;
  usePausePlanStore.setState((s) => {
    let nextActivates = s.activates;
    let nextDeactivates = s.deactivates;
    let nextCancels = s.cancels;

    if (input.removeActivates !== undefined && input.removeActivates.size > 0) {
      const rem = input.removeActivates;
      nextActivates = nextActivates.filter((h) => !rem.has(h));
    }
    if (input.removeDeactivates !== undefined && input.removeDeactivates.size > 0) {
      const rem = input.removeDeactivates;
      nextDeactivates = nextDeactivates.filter((h) => !rem.has(h));
    }
    if (input.addActivates !== undefined && input.addActivates.length > 0) {
      const merged = mergeUniqueHandles(nextActivates, input.addActivates);
      nextActivates = merged.next;
      if (merged.count > 0) {
        const setH = new Set(nextActivates);
        nextDeactivates = nextDeactivates.filter((h) => !setH.has(h));
        nextCancels = nextCancels.filter((h) => !setH.has(h));
      }
    }
    if (input.addDeactivates !== undefined && input.addDeactivates.length > 0) {
      const merged = mergeUniqueHandles(nextDeactivates, input.addDeactivates);
      nextDeactivates = merged.next;
      if (merged.count > 0) {
        const setH = new Set(nextDeactivates);
        nextActivates = nextActivates.filter((h) => !setH.has(h));
        nextCancels = nextCancels.filter((h) => !setH.has(h));
      }
    }

    const sameList = (a: readonly number[], b: readonly number[]): boolean =>
      a.length === b.length && a.every((v, i) => v === b[i]);

    if (
      sameList(nextActivates, s.activates) &&
      sameList(nextDeactivates, s.deactivates) &&
      sameList(nextCancels, s.cancels)
    ) {
      return s;
    }

    changed = true;
    const nextHistory = [
      ...s.history,
      {
        seq: nextPauseUndoSeq(),
        kind: 'patch_handles' as const,
        prevCancels: s.cancels,
        prevActivates: s.activates,
        prevDeactivates: s.deactivates,
      },
    ];
    return {
      revision: s.revision + 1,
      cancels: nextCancels,
      activates: nextActivates,
      deactivates: nextDeactivates,
      history:
        nextHistory.length > MAX_HISTORY
          ? nextHistory.slice(nextHistory.length - MAX_HISTORY)
          : nextHistory,
    };
  });
  return changed;
}

function isPaused(): boolean {
  return useRuntimeStore.getState().stats?.paused === true;
}

function submitChunkedBlueprints(
  client: SimClient,
  commandType: string,
  blueprints: readonly number[],
): void {
  for (let i = 0; i < blueprints.length; i += MAX_HANDLES_PER_COMMAND) {
    client.submit({
      type: commandType,
      payload: { blueprints: blueprints.slice(i, i + MAX_HANDLES_PER_COMMAND) },
    });
  }
}

export function submitOrQueueCancel(client: SimClient, targets: readonly number[]): void {
  if (isPaused()) {
    const added = usePausePlanStore.getState().queueCancels(targets);
    if (added > 0) {
      useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
    }
    return;
  }
  for (let i = 0; i < targets.length; i += MAX_HANDLES_PER_COMMAND) {
    client.submit({
      type: CancelCommand.type,
      payload: { targets: targets.slice(i, i + MAX_HANDLES_PER_COMMAND) },
    });
  }
}

export function handleDemolishPress(client: SimClient, db: ContentDb): void {
  const interaction = useInteractionStore.getState();
  if (interaction.mode !== 'build') {
    return;
  }
  const latest = client.snapshots().latest;
  const observer = latest?.observer ?? -1;
  const roadWorks = readChannel(latest, RoadWorksChannel);
  const selected = useSelectionStore.getState().selected;
  const { cancellable, operational } = classifyCancelSelection(
    db,
    readChannel(latest, StructuresChannel),
    roadWorks,
    observer,
    selected,
  );
  if (cancellable.length === 0) {
    if (interaction.tool.kind === 'demolish') {
      interaction.exitTool();
    } else {
      interaction.enterDemolish();
    }
    return;
  }
  if (operational.length === 0) {
    submitOrQueueCancel(client, cancellable);
    interaction.clearDemolishConfirm();
    return;
  }
  const now = performance.now();
  const key = targetKeyForHandles(cancellable);
  const confirm = interaction.demolishConfirm;
  if (confirm !== null && now <= confirm.expiresAt && confirm.targetKey === key) {
    submitOrQueueCancel(client, cancellable);
    interaction.clearDemolishConfirm();
  } else {
    interaction.armDemolishConfirm(cancellable, now);
  }
}

function ownStructureStates(
  structures: ConstructionStructures,
  observer: number,
): Map<number, number> {
  const stateByHandle = new Map<number, number>();
  for (let i = 0; i < structures.handles.length; i++) {
    if ((structures.faction[i] ?? 0) === observer) {
      const h = structures.handles[i];
      if (h !== undefined) {
        stateByHandle.set(h, structures.state[i] ?? 0);
      }
    }
  }
  return stateByHandle;
}

export function activateSelectedBlueprints(client: SimClient, db: ContentDb): void {
  const selected = [...useSelectionStore.getState().selected];
  if (selected.length === 0) {
    return;
  }
  const latest = client.snapshots().latest;
  const observer = latest?.observer ?? -1;
  const structures = readChannel(latest, StructuresChannel);
  if (structures === null) {
    return;
  }
  const stateByHandle = ownStructureStates(structures, observer);
  if (isPaused()) {
    const plan = usePausePlanStore.getState();
    const deactivateSet = new Set(plan.deactivates);
    const cancelSet = new Set(plan.cancels);
    const removeDeactivates = new Set<number>();
    const toActivate: number[] = [];
    for (const h of selected) {
      const st = stateByHandle.get(h);
      if (st === STATE_WAITING && deactivateSet.has(h)) {
        removeDeactivates.add(h);
      } else if (st === STATE_BLUEPRINT) {
        if (
          cancelSet.has(h) &&
          findOverlappingDraftIdForHandle(latest, db, plan.placements, h) !== null
        ) {
          continue;
        }
        toActivate.push(h);
      }
    }
    if (applyPauseBlueprintBatch({ addActivates: toActivate, removeDeactivates })) {
      useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
    }
  } else {
    const blueprints = selected.filter((h) => stateByHandle.get(h) === STATE_BLUEPRINT);
    submitChunkedBlueprints(client, ActivateCommand.type, blueprints);
  }
}

export function deactivateSelectedBlueprints(client: SimClient, db: ContentDb): void {
  const selected = [...useSelectionStore.getState().selected];
  if (selected.length === 0) {
    return;
  }
  const latest = client.snapshots().latest;
  const observer = latest?.observer ?? -1;
  const structures = readChannel(latest, StructuresChannel);
  if (structures === null) {
    return;
  }
  const stateByHandle = ownStructureStates(structures, observer);
  if (isPaused()) {
    const plan = usePausePlanStore.getState();
    const activateSet = new Set(plan.activates);
    const cancelSet = new Set(plan.cancels);
    const removeActivates = new Set<number>();
    const toDeactivate: number[] = [];
    for (const h of selected) {
      const st = stateByHandle.get(h);
      if (st === STATE_BLUEPRINT && activateSet.has(h)) {
        removeActivates.add(h);
      } else if (st === STATE_WAITING) {
        if (
          cancelSet.has(h) &&
          findOverlappingDraftIdForHandle(latest, db, plan.placements, h) !== null
        ) {
          continue;
        }
        toDeactivate.push(h);
      }
    }
    if (applyPauseBlueprintBatch({ addDeactivates: toDeactivate, removeActivates })) {
      useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
    }
  } else {
    const blueprints = selected.filter((h) => stateByHandle.get(h) === STATE_WAITING);
    submitChunkedBlueprints(client, DeactivateCommand.type, blueprints);
  }
}

export function rebuildAllBlueprints(client: SimClient): void {
  const latest = client.snapshots().latest;
  const observer = latest?.observer ?? -1;
  const structures = readChannel(latest, StructuresChannel);
  if (structures === null) {
    return;
  }
  const paused = isPaused();
  const plan = usePausePlanStore.getState();
  const skip = paused ? new Set([...plan.cancels, ...plan.activates]) : null;
  const targets: number[] = [];
  for (let i = 0; i < structures.handles.length; i++) {
    if (
      (structures.faction[i] ?? 0) === observer &&
      (structures.state[i] ?? 0) === STATE_BLUEPRINT &&
      ((structures.flags?.[i] ?? 0) & STRUCT_FLAG_REBUILD) !== 0
    ) {
      const h = structures.handles[i];
      if (h !== undefined && (skip === null || !skip.has(h))) {
        targets.push(h);
      }
    }
  }
  if (targets.length === 0) {
    return;
  }
  if (paused) {
    if (plan.queueActivates(targets) > 0) {
      useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
    }
  } else {
    submitChunkedBlueprints(client, ActivateCommand.type, targets);
  }
}
