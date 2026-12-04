import { useEffect } from 'react';
import type { SimClient } from '../client/sim-client';
import { localName, type ContentDb, type ResolvedMap } from '../content/index';
import type { PanTracker } from '../input/pan';
import { subscribeGhostSync, usePausePlanStore } from '../features/construction/ui/index';
import { readTerrainHeights } from '../features/terrain/render/index';
import { EndScreen } from '../modes/assault/ui/EndScreen';
import { GameCanvas } from '../render/GameCanvas';
import type { EndSettlementSummary } from '../ui/hub/index';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { Hud } from '../ui/Hud';
import { CANVAS_INTENTS } from './canvas-intents';
import { HUD_PANELS } from './hud-panels';
import { SCENE_LAYERS } from './scene-layers';
import { subscribeSelectionPruning } from './selection-pruning';

export function App({
  client,
  db,
  map,
  panTracker,
  onRestart,
  onExitToHub,
  settlementSummary,
  hasPendingOffer,
  isHostile,
  isInputBlocked,
  onPointerCancelReady,
  onContextLost,
  onContextRestored,
}: {
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  panTracker: PanTracker;
  onRestart: () => void;
  onExitToHub?: (() => void) | undefined;
  settlementSummary?: EndSettlementSummary | null | undefined;
  hasPendingOffer?: boolean | undefined;
  // Hostility from the match relations (observer, faction) → bool.
  isHostile: (observer: number, faction: number) => boolean;
  isInputBlocked?: (() => boolean) | undefined;
  onPointerCancelReady?: ((cancel: (() => void) | null) => void) | undefined;
  onContextLost?: (() => void) | undefined;
  onContextRestored?: (() => void) | undefined;
}) {
  const pauseDraftCount = usePausePlanStore(
    (s) =>
      s.placements.filter((p) => !p.flushed).length +
      s.activates.length +
      s.deactivates.length +
      s.cancels.length,
  );

  useEffect(() => subscribeSelectionPruning(client), [client]);
  useEffect(() => subscribeGhostSync({ client, db, map, isHostile }), [client, db, map, isHostile]);

  return (
    <main>
      <ErrorBoundary onRestart={onRestart}>
        <GameCanvas
          client={client}
          db={db}
          map={map}
          layers={SCENE_LAYERS}
          canvasIntents={CANVAS_INTENTS}
          readHeights={readTerrainHeights}
          panTracker={panTracker}
          isHostile={isHostile}
          isInputBlocked={isInputBlocked}
          onPointerCancelReady={onPointerCancelReady}
          onContextLost={onContextLost}
          onContextRestored={onContextRestored}
        />
        <Hud
          client={client}
          db={db}
          map={map}
          isHostile={isHostile}
          modeUi={
            <EndScreen
              client={client}
              onRestart={onRestart}
              onExitToHub={onExitToHub}
              settlementSummary={settlementSummary}
              hasPendingOffer={hasPendingOffer}
            />
          }
          panels={HUD_PANELS}
          onRestart={onRestart}
          onExitToHub={onExitToHub}
          mapName={localName(map.id)}
          pauseDraftCount={pauseDraftCount}
        />
      </ErrorBoundary>
    </main>
  );
}
