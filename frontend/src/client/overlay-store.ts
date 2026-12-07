// Controlled modal overlay stack (ADR 0070): single source of truth for
// full-screen system overlays (pause hub, settings workspace, and future
// forced picks/dialogs), input blocking, sim pause locking, and Esc back.
import { create } from 'zustand';
import type { SettingsTabId } from '../input/intents';

const CONTEXT_LOST_OVERLAY_ID = 'context-lost' as const;

type SystemOverlayId = 'pause' | 'settings' | 'end-screen' | typeof CONTEXT_LOST_OVERLAY_ID;
export type HubOverlayId =
  | 'hub-save-manager'
  | 'hub-mail'
  | 'hub-directive-offer'
  | 'hub-foundry'
  | 'hub-academy'
  | 'hub-contracts'
  | 'hub-wardrobe';

const DISMISSIBLE_HUB_OVERLAY_IDS: readonly HubOverlayId[] = [
  'hub-mail',
  'hub-foundry',
  'hub-academy',
  'hub-contracts',
  'hub-wardrobe',
];

const MATCH_OVERLAY_IDS: ReadonlySet<OverlayEntry['id']> = new Set<OverlayEntry['id']>([
  'pause',
  'settings',
  'end-screen',
]);

const OVERLAY_BASE_Z_INDEX = 1000;
const OVERLAY_Z_STEP = 10;

export interface OverlayEntry {
  readonly id: SystemOverlayId | HubOverlayId | (string & {});
  readonly blocksInput: boolean;
  readonly pausesSim: boolean;
  readonly dismissible: boolean;
  readonly tab?: SettingsTabId;
}

export interface OverlayLayerState {
  readonly open: boolean;
  readonly zIndex: number;
  readonly isTopMost: boolean;
  readonly inert: boolean;
}

export function overlayZIndex(stack: readonly OverlayEntry[], id: OverlayEntry['id']): number {
  const index = stack.findIndex((entry) => entry.id === id);
  return index < 0 ? OVERLAY_BASE_Z_INDEX : OVERLAY_BASE_Z_INDEX + index * OVERLAY_Z_STEP;
}

export function isOverlayTopMost(stack: readonly OverlayEntry[], id: OverlayEntry['id']): boolean {
  return stack.length > 0 && stack[stack.length - 1]?.id === id;
}

export function resolveOverlayLayer(
  stack: readonly OverlayEntry[],
  id: OverlayEntry['id'],
): OverlayLayerState {
  const open = stack.some((entry) => entry.id === id);
  const isTopMost = open ? isOverlayTopMost(stack, id) : stack.length === 0;
  return {
    open,
    zIndex: overlayZIndex(stack, id),
    isTopMost,
    inert: !isTopMost,
  };
}

type EscapeInterceptor = () => boolean;
type EscapeInterceptorOwner = OverlayEntry['id'] | null;

interface EscapeInterceptorRecord {
  readonly fn: EscapeInterceptor;
  readonly ownerOverlayId: EscapeInterceptorOwner | undefined;
}

function isInterceptorActiveForTop(
  ownerOverlayId: EscapeInterceptorOwner | undefined,
  top: OverlayEntry | null,
): boolean {
  if (ownerOverlayId === undefined) {
    return true;
  }
  if (ownerOverlayId === null) {
    return top === null;
  }
  return top !== null && top.id === ownerOverlayId;
}

export interface OverlayState {
  readonly stack: readonly OverlayEntry[];
  readonly willResumeOnClose: boolean;
  readonly activeTab: SettingsTabId;
  openPause(): void;
  openSettings(tab?: SettingsTabId, options?: { standalone?: boolean }): void;
  openEndScreen(): void;
  closeEndScreen(): void;
  openContextLost(): void;
  closeContextLost(): void;
  openHubOverlay(id: HubOverlayId, opts?: { readonly dismissible?: boolean }): void;
  closeHubOverlay(id: HubOverlayId): void;
  closeHubOverlays(opts?: { readonly includeSaveManager?: boolean }): void;
  closeOverlay(id: OverlayEntry['id']): void;
  setSettingsTab(tab: SettingsTabId): void;
  pushOverlay(entry: OverlayEntry): void;
  popDismissible(): boolean;
  closeAll(force?: boolean): void;
  setWillResumeOnClose(willResume: boolean): void;
  registerEscapeInterceptor(
    fn: EscapeInterceptor,
    ownerOverlayId?: EscapeInterceptorOwner,
  ): () => void;
  hasEscapeInterceptors(): boolean;
  consumeEscape(): boolean;
  topOverlay(): OverlayEntry | null;
  hasInputBlocker(): boolean;
  hasSimPauseLock(): boolean;
  resetMatchOverlays(): void;
  reset(opts?: { readonly clearInterceptors?: boolean }): void;
}

const PAUSE_ENTRY: OverlayEntry = {
  id: 'pause',
  blocksInput: true,
  pausesSim: true,
  dismissible: true,
};

const END_SCREEN_ENTRY: OverlayEntry = {
  id: 'end-screen',
  blocksInput: true,
  pausesSim: false,
  dismissible: false,
};

const CONTEXT_LOST_ENTRY: OverlayEntry = {
  id: CONTEXT_LOST_OVERLAY_ID,
  blocksInput: true,
  pausesSim: true,
  dismissible: false,
};

function makeSettingsEntry(tab: SettingsTabId): OverlayEntry {
  return {
    id: 'settings',
    blocksInput: true,
    pausesSim: true,
    dismissible: true,
    tab,
  };
}

function upsertTop(stack: readonly OverlayEntry[], entry: OverlayEntry): readonly OverlayEntry[] {
  const withoutEntry = stack.filter((e) => e.id !== entry.id);
  if (entry.id === CONTEXT_LOST_OVERLAY_ID) {
    return [...withoutEntry, entry];
  }
  const existingContextLost = withoutEntry.find((e) => e.id === CONTEXT_LOST_OVERLAY_ID);
  if (existingContextLost === undefined) {
    return [...withoutEntry, entry];
  }
  // Pin non-dismissible GPU recovery overlay above any subsequently opened modal.
  return [
    ...withoutEntry.filter((e) => e.id !== CONTEXT_LOST_OVERLAY_ID),
    entry,
    existingContextLost,
  ];
}

export const useOverlayStore = create<OverlayState>()((set, get) => {
  const interceptors = new Set<EscapeInterceptorRecord>();

  return {
    stack: [],
    willResumeOnClose: false,
    activeTab: 'general',
    openPause: () => {
      set((s) => ({
        stack: upsertTop(
          s.stack.filter((e) => e.id !== 'settings'),
          PAUSE_ENTRY,
        ),
      }));
    },
    openSettings: (tab, options) => {
      const targetTab = tab ?? get().activeTab;
      const standalone = options?.standalone === true;
      set((s) => {
        if (standalone) {
          return {
            activeTab: targetTab,
            // Hub standalone settings: keep pause absent so Esc/Back closes straight to Hub.
            stack: upsertTop(
              s.stack.filter((e) => e.id !== 'pause'),
              makeSettingsEntry(targetTab),
            ),
          };
        }
        return {
          activeTab: targetTab,
          // Ensure pause stays underneath so Esc walks back settings -> pause -> game.
          stack: upsertTop(
            s.stack.some((e) => e.id === 'pause') ? s.stack : upsertTop(s.stack, PAUSE_ENTRY),
            makeSettingsEntry(targetTab),
          ),
        };
      });
    },
    openEndScreen: () => {
      set((s) => ({ stack: upsertTop(s.stack, END_SCREEN_ENTRY) }));
    },
    closeEndScreen: () => {
      set((s) => {
        const next = s.stack.filter((e) => e.id !== 'end-screen');
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    openContextLost: () => {
      set((s) => ({ stack: upsertTop(s.stack, CONTEXT_LOST_ENTRY) }));
    },
    closeContextLost: () => {
      set((s) => {
        const next = s.stack.filter((e) => e.id !== CONTEXT_LOST_OVERLAY_ID);
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    openHubOverlay: (id, opts) => {
      set((s) => ({
        stack: upsertTop(s.stack, {
          id,
          blocksInput: true,
          pausesSim: false,
          dismissible: opts?.dismissible ?? true,
        }),
      }));
    },
    closeHubOverlay: (id) => {
      set((s) => {
        const next = s.stack.filter((e) => e.id !== id);
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    closeHubOverlays: (opts) => {
      const ids = new Set<OverlayEntry['id']>(DISMISSIBLE_HUB_OVERLAY_IDS);
      if (opts?.includeSaveManager === true) {
        ids.add('hub-save-manager');
      }
      set((s) => {
        const next = s.stack.filter((e) => !ids.has(e.id));
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    closeOverlay: (id) => {
      set((s) => {
        const next = s.stack.filter((e) => e.id !== id);
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    setSettingsTab: (tab) => {
      set((s) => ({
        activeTab: tab,
        stack: s.stack.map((e) => (e.id === 'settings' ? { ...e, tab } : e)),
      }));
    },
    pushOverlay: (entry) => {
      set((s) => ({ stack: upsertTop(s.stack, entry) }));
    },
    popDismissible: () => {
      const stack = get().stack;
      const top = stack[stack.length - 1];
      if (top === undefined || !top.dismissible) {
        return false;
      }
      set({ stack: stack.slice(0, -1) });
      return true;
    },
    closeAll: (force = false) => {
      set((s) => {
        if (s.stack.length === 0) {
          return s;
        }
        const next = force ? [] : s.stack.filter((e) => !e.dismissible);
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    setWillResumeOnClose: (willResumeOnClose) => {
      if (get().willResumeOnClose !== willResumeOnClose) {
        set({ willResumeOnClose });
      }
    },
    registerEscapeInterceptor: (fn, ownerOverlayId) => {
      const record: EscapeInterceptorRecord = { fn, ownerOverlayId };
      interceptors.add(record);
      return () => {
        interceptors.delete(record);
      };
    },
    hasEscapeInterceptors: () => {
      const top = get().topOverlay();
      if (top !== null && top.id === CONTEXT_LOST_OVERLAY_ID) {
        return false;
      }
      for (const record of interceptors) {
        if (isInterceptorActiveForTop(record.ownerOverlayId, top)) {
          return true;
        }
      }
      return false;
    },
    consumeEscape: () => {
      const top = get().topOverlay();
      if (top !== null && top.id === CONTEXT_LOST_OVERLAY_ID) {
        // Non-dismissible GPU recovery overlay owns Esc at top of stack so
        // lower modals' and global interceptors cannot run underneath (LIFO Esc).
        return true;
      }
      for (const record of [...interceptors].reverse()) {
        if (!isInterceptorActiveForTop(record.ownerOverlayId, top)) {
          continue;
        }
        if (record.fn()) {
          return true;
        }
      }
      return get().popDismissible();
    },
    topOverlay: () => {
      const stack = get().stack;
      return stack[stack.length - 1] ?? null;
    },
    hasInputBlocker: () => get().stack.some((e) => e.blocksInput),
    hasSimPauseLock: () => get().stack.some((e) => e.pausesSim),
    resetMatchOverlays: () => {
      set((s) => {
        const next = s.stack.filter((e) => !MATCH_OVERLAY_IDS.has(e.id));
        if (next.length === s.stack.length && !s.willResumeOnClose) {
          return s;
        }
        return { stack: next, willResumeOnClose: false };
      });
      for (const record of [...interceptors]) {
        if (
          record.ownerOverlayId !== undefined &&
          record.ownerOverlayId !== null &&
          MATCH_OVERLAY_IDS.has(record.ownerOverlayId)
        ) {
          interceptors.delete(record);
        }
      }
    },
    reset: (opts) => {
      if (opts?.clearInterceptors === true) {
        interceptors.clear();
      } else {
        const closedIds = new Set(get().stack.map((e) => e.id));
        for (const record of [...interceptors]) {
          if (
            record.ownerOverlayId !== undefined &&
            record.ownerOverlayId !== null &&
            closedIds.has(record.ownerOverlayId)
          ) {
            interceptors.delete(record);
          }
        }
      }
      set({ stack: [], willResumeOnClose: false, activeTab: 'general' });
    },
  };
});
