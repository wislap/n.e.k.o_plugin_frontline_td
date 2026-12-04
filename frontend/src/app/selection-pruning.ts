// Match-level selection & inspector pruning (ADR 0048, ADR 0062, P1-14):
// subscribes to SimClient snapshots and drops handles that no longer exist in
// any selectable channel (units, structures, salvage, road segments) as well as
// dead pinned/hovered entity handles, stale vision memories, and empty multi_own
// pins, clearing on restart (snapshot === null).
import { useInspectorStore, type HoverSubject } from '../client/inspector-store';
import { pruneSelected, useSelectionStore } from '../client/selection-store';
import type { SimClient } from '../client/sim-client';
import { readChannel, type Snapshot } from '../core/index';
import {
  RoadWorksChannel,
  SalvageChannel,
  StructuresChannel,
} from '../features/construction/protocol';
import { DenseUnitsChannel } from '../features/units/protocol';
import { VisionMemoryChannel } from '../features/vision/protocol';

function isEntityHandleSubject(
  subject: HoverSubject | null,
): subject is Extract<HoverSubject, { handle: number }> {
  if (subject === null) {
    return false;
  }
  switch (subject.kind) {
    case 'own_unit':
    case 'hostile_unit':
    case 'own_structure':
    case 'hostile_structure':
    case 'ruin':
    case 'salvage':
    case 'road_segment':
      return true;
    case 'memory':
    case 'paused_placement':
    case 'multi_own':
    case 'cell':
      return false;
  }
}

function collectValidHandles(snapshot: Snapshot): Set<number> {
  const valid = new Set<number>();
  const units = readChannel(snapshot, DenseUnitsChannel);
  if (units !== null) {
    for (let i = 0; i < units.handles.length; i++) {
      valid.add(units.handles[i] ?? 0);
    }
  }
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      valid.add(structures.handles[i] ?? 0);
    }
  }
  const salvage = readChannel(snapshot, SalvageChannel);
  if (salvage !== null) {
    for (let i = 0; i < salvage.handles.length; i++) {
      valid.add(salvage.handles[i] ?? 0);
    }
  }
  const roadWorks = readChannel(snapshot, RoadWorksChannel);
  if (roadWorks !== null) {
    for (let i = 0; i < roadWorks.segments.handles.length; i++) {
      valid.add(roadWorks.segments.handles[i] ?? 0);
    }
  }
  return valid;
}

function collectMemoryHandles(snapshot: Snapshot): Set<number> {
  const handles = new Set<number>();
  const memory = readChannel(snapshot, VisionMemoryChannel);
  if (memory !== null) {
    for (let i = 0; i < memory.handles.length; i++) {
      handles.add(memory.handles[i] ?? 0);
    }
  }
  return handles;
}

export function pruneSelectionFromSnapshot(snapshot: Snapshot | null): void {
  const selectionStore = useSelectionStore.getState();
  const inspectorStore = useInspectorStore.getState();
  const hasSelection = selectionStore.selected.size > 0;
  const { pinned, hovered } = inspectorStore;

  if (!hasSelection && pinned === null && hovered === null) {
    return;
  }

  if (snapshot === null) {
    if (hasSelection) {
      selectionStore.clear();
    }
    if (pinned !== null || hovered !== null) {
      inspectorStore.reset();
    }
    return;
  }

  const needsEntityHandles =
    hasSelection || isEntityHandleSubject(pinned) || isEntityHandleSubject(hovered);
  const valid = needsEntityHandles ? collectValidHandles(snapshot) : null;

  let nextSelectedSize = selectionStore.selected.size;
  if (hasSelection && valid !== null) {
    const pruned = pruneSelected(selectionStore.selected, valid);
    nextSelectedSize = pruned.size;
    if (pruned.size !== selectionStore.selected.size) {
      useSelectionStore.setState({ selected: pruned });
    }
  }

  const needsMemoryHandles = pinned?.kind === 'memory' || hovered?.kind === 'memory';
  const memoryHandles = needsMemoryHandles ? collectMemoryHandles(snapshot) : null;

  if (pinned !== null) {
    if (pinned.kind === 'multi_own') {
      if (nextSelectedSize === 0) {
        inspectorStore.unpin();
      } else if (nextSelectedSize !== pinned.count) {
        inspectorStore.pin({ kind: 'multi_own', count: nextSelectedSize });
      }
    } else if (isEntityHandleSubject(pinned) && valid !== null && !valid.has(pinned.handle)) {
      inspectorStore.unpin();
    } else if (
      pinned.kind === 'memory' &&
      memoryHandles !== null &&
      !memoryHandles.has(pinned.handle)
    ) {
      inspectorStore.unpin();
    }
  }

  if (hovered !== null) {
    if (hovered.kind === 'multi_own') {
      if (nextSelectedSize === 0) {
        inspectorStore.setHovered(null);
      }
    } else if (isEntityHandleSubject(hovered) && valid !== null && !valid.has(hovered.handle)) {
      inspectorStore.setHovered(null);
    } else if (
      hovered.kind === 'memory' &&
      memoryHandles !== null &&
      !memoryHandles.has(hovered.handle)
    ) {
      inspectorStore.setHovered(null);
    }
  }
}

export function subscribeSelectionPruning(client: SimClient): () => void {
  pruneSelectionFromSnapshot(client.snapshots().latest);
  return client.subscribe(() => {
    pruneSelectionFromSnapshot(client.snapshots().latest);
  });
}
