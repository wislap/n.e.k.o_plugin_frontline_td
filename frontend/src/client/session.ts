// Match-domain client state reset (deploy / play-again / exit-to-hub):
// explicitly isolates the three client state domains:
// - App / User persistent domain (preferences, keybindings, graphics prefs,
//   'context-lost' recovery overlay): NEVER wiped by match reset.
// - Stage / Hub shell domain (hubStage, warTable, preload, 'hub-*' overlays):
//   NEVER wiped by match reset.
// - Match transient domain (match overlays, selection, inspector, interaction,
//   box, match HUD toggles + renderer telemetry, camera, runtime, cursor,
//   pause undo seq, and registered match callbacks): cleanly reset here.
import { useBoxStore } from './box-store';
import { useCameraStore } from './camera-store';
import { cursorState } from './cursor';
import { useInspectorStore } from './inspector-store';
import { useInteractionStore } from './interaction-store';
import { useOverlayStore } from './overlay-store';
import { resetPauseUndoSeq } from './pause-undo';
import { useRuntimeStore } from './runtime-store';
import { useSelectionStore } from './selection-store';
import { useUiStore } from './ui-store';

const resetCallbacks = new Set<() => void>();

export function registerSessionReset(fn: () => void): () => void {
  resetCallbacks.add(fn);
  return () => {
    resetCallbacks.delete(fn);
  };
}

export function resetClientState(): void {
  // Overlay match slice only: closes 'pause' / 'settings' / 'end-screen' and
  // clears willResumeOnClose without destroying App ('context-lost'), Hub
  // ('hub-*') overlays, or mounted React components' Escape interceptors.
  useOverlayStore.getState().resetMatchOverlays();

  // Match interaction, selection, inspection, camera, HUD toggles & telemetry.
  useSelectionStore.getState().reset();
  useInspectorStore.getState().reset();
  useInteractionStore.getState().reset();
  useBoxStore.getState().reset();
  useUiStore.getState().reset();
  useCameraStore.getState().reset();
  useRuntimeStore.getState().reset();
  cursorState.reset();
  resetPauseUndoSeq();

  // Feature-local match session resets (pause plans, road tool, build menu, link flow, toasts).
  for (const fn of resetCallbacks) {
    fn();
  }
}
