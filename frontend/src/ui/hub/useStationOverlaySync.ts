// Synchronizes active Hub 3D station focus with the Hub overlay stack and
// binds the War Table base-surface Escape unwind (POI -> galaxy -> roam).
import { useEffect, useRef } from 'react';
import {
  WARDROBE_OVERLAY_ID,
  stationOverlayId,
  useHubStageStore,
  type HubStationId,
} from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import { useWarTableStore } from '../../client/war-table-store';

export function useStationOverlaySync(
  activeStation: HubStationId | null,
  modalOpen: boolean,
  wardrobeOpen: boolean,
  stackLen: number,
): void {
  const prevRef = useRef<{ station: HubStationId | null; modalOpen: boolean }>({
    station: activeStation,
    modalOpen: false,
  });
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { station: activeStation, modalOpen };
    if (activeStation !== prev.station && activeStation !== null) {
      const overlayId = stationOverlayId(activeStation);
      if (
        overlayId !== undefined &&
        !(overlayId === WARDROBE_OVERLAY_ID && wardrobeOpen) &&
        !useOverlayStore.getState().stack.some((e) => e.id === overlayId)
      ) {
        useOverlayStore.getState().openHubOverlay(overlayId, { dismissible: true });
      }
      return;
    }
    if (prev.modalOpen && !modalOpen && activeStation !== null && activeStation !== 'war-table') {
      useHubStageStore.getState().setActiveStation(null);
    }
  }, [activeStation, modalOpen, wardrobeOpen]);

  useEffect(() => {
    if (activeStation !== 'war-table' || stackLen > 0) return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      const wt = useWarTableStore.getState();
      if (wt.mode === 'tactical' && wt.selectedPoiId !== null) {
        wt.selectPoi(null);
        return true;
      }
      if (wt.mode === 'tactical') {
        wt.setMode('galaxy');
        return true;
      }
      useHubStageStore.getState().setActiveStation(null);
      return true;
    }, null);
  }, [activeStation, stackLen]);
}
