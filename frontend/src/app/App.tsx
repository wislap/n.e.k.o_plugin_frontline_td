import { useEffect } from 'react';
import type { SimClient } from '../client/sim-client';
import type { ContentDb, ResolvedMap } from '../content/index';
import { subscribeGhostSync } from '../features/construction/ui/index';
import { subscribeCommandPlanPruning } from '../features/squads/ui/index';
import { EndScreen } from '../ui/EndScreen';
import type { EndSettlementSummary } from '../ui/hub/index';
import { Hud } from '../ui/Hud';
import { HUD_PANELS } from './hud-panels';
import { subscribeSelectionPruning } from './selection-pruning';

export function App({
  client,
  db,
  map,
  onRestart,
  onExitToHub,
  settlementSummary,
  hasPendingOffer,
  isHostile,
}: {
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  onRestart: () => void;
  onExitToHub?: (() => void) | undefined;
  settlementSummary?: EndSettlementSummary | null | undefined;
  hasPendingOffer?: boolean | undefined;
  // Hostility from the match relations (observer, faction) → bool.
  isHostile: (observer: number, faction: number) => boolean;
}) {
  useEffect(() => subscribeSelectionPruning(client), [client]);
  useEffect(() => subscribeGhostSync({ client, db, map, isHostile }), [client, db, map, isHostile]);
  useEffect(() => subscribeCommandPlanPruning(client), [client]);

  return (
    <main>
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
