import { useEffect } from 'react';
import type { SimClient } from '../client/sim-client';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { PanTracker } from '../input/pan';
import { subscribeGhostSync } from '../features/construction/ui/index';
import { subscribeCommandPlanPruning } from '../features/squads/ui/index';
import { readTerrainHeights } from '../features/terrain/render/index';
import { GameCanvas } from '../render/GameCanvas';
import { EndScreen } from '../ui/EndScreen';
import type { EndSettlementSummary } from '../ui/hub/index';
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
  useEffect(() => subscribeSelectionPruning(client), [client]);
  useEffect(() => subscribeGhostSync({ client, db, map, isHostile }), [client, db, map, isHostile]);
  useEffect(() => subscribeCommandPlanPruning(client), [client]);

  return (
    <main>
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
      />
    </main>
  );
}
