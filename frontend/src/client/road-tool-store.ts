// Road-tool selection state (ADR 0062 step 4b): holds road link selection and
// hover index in the shared client shell so both render layers and HUD/intent
// handlers observe one source of truth without render -> ui imports.
import { create } from 'zustand';
import { useInteractionStore } from './interaction-store';
import { registerSessionReset } from './session';

interface RoadToolLinkKey {
  readonly a: number;
  readonly b: number;
}

interface RoadToolState {
  roadSel: RoadToolLinkKey[];
  roadHover: number;
  setRoadSel(links: RoadToolLinkKey[]): void;
  toggleRoadLink(key: RoadToolLinkKey): void;
  setRoadHover(index: number): void;
  reset(): void;
}

export const useRoadToolStore = create<RoadToolState>((set) => ({
  roadSel: [],
  roadHover: -1,
  setRoadSel: (roadSel) => {
    set({ roadSel });
  },
  toggleRoadLink: (key) => {
    set((s) => ({
      roadSel: s.roadSel.some((k) => k.a === key.a && k.b === key.b)
        ? s.roadSel.filter((k) => !(k.a === key.a && k.b === key.b))
        : [...s.roadSel, key].sort((x, y) => x.a - y.a || x.b - y.b),
    }));
  },
  setRoadHover: (index) => {
    set((s) => (s.roadHover === index ? s : { roadHover: index }));
  },
  reset: () => {
    set({ roadSel: [], roadHover: -1 });
  },
}));

useInteractionStore.subscribe((state, prev) => {
  if (state.tool !== prev.tool) {
    useRoadToolStore.getState().reset();
  }
});

registerSessionReset(() => {
  useRoadToolStore.getState().reset();
});
