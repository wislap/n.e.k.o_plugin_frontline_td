// Shared UI state for the build bar: active category tab (synced between
// BuildMenu and F2 1-9 slot hotkeys) and hovered build card (feeding
// BuildPreviewPanel in bottomLeft).
import { create } from 'zustand';
import { useInteractionStore } from '../../../client/interaction-store';
import { registerSessionReset } from '../../../client/session';
import type { ContentDb } from '../../../content/index';
import type { Snapshot } from '../../../core/index';
import { listBuildMenuStructures, type BuildCategoryFilter } from './structure-catalog';

export interface BuildMenuState {
  readonly category: BuildCategoryFilter;
  readonly hoveredKindId: string | null;
  setCategory(category: BuildCategoryFilter): void;
  setHoveredKindId(kindId: string | null): void;
  reset(): void;
}

export const useBuildMenuStore = create<BuildMenuState>((set) => ({
  category: 'all',
  hoveredKindId: null,
  setCategory: (category) => {
    set((s) => (s.category === category ? s : { category, hoveredKindId: null }));
  },
  setHoveredKindId: (hoveredKindId) => {
    set((s) => (s.hoveredKindId === hoveredKindId ? s : { hoveredKindId }));
  },
  reset: () => {
    set({ category: 'all', hoveredKindId: null });
  },
}));

useInteractionStore.subscribe((state) => {
  if (state.mode !== 'build' && useBuildMenuStore.getState().hoveredKindId !== null) {
    useBuildMenuStore.getState().setHoveredKindId(null);
  }
});

registerSessionReset(() => {
  useBuildMenuStore.getState().reset();
});

export function selectBuildDigitSlot(
  db: ContentDb,
  snapshot: Snapshot | null,
  slot: number,
): boolean {
  const interaction = useInteractionStore.getState();
  if (interaction.mode !== 'build' || slot < 1 || slot > 9) {
    return false;
  }
  const list = listBuildMenuStructures(db, snapshot, useBuildMenuStore.getState().category);
  const target = list[slot - 1];
  if (target === undefined) {
    return false;
  }
  if (interaction.tool.kind === 'place' && interaction.tool.structureKindId === target.id) {
    interaction.exitTool();
  } else {
    interaction.enterPlace(target.id);
  }
  return true;
}
