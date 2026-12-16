// App-level audio contribution assembly (ADR 0062, ADR 0085): collects all
// feature and mode AudioContributionDefs into stable ascending order.
import type { AudioContributionDef } from '../client/audio-contributions';
import { sortContributions } from '../client/contributions';
import type { ContentDb } from '../content/index';
import { createCaptureAudioContribution } from '../features/capture/ui/index';
import { createCombatAudioContribution } from '../features/combat/ui/index';
import { createConstructionAudioContribution } from '../features/construction/ui/index';
import { createLogisticsAudioContribution } from '../features/logistics/ui/index';
import { squadsAudioContributions } from '../features/squads/ui/index';
import { createUnitsAudioContribution } from '../features/units/ui/index';
import { assaultAudioContributions } from '../modes/assault/ui/index';

// Assembles all feature and mode client audio contributions sorted by execution order.
export function assembleAudioContributions(db: ContentDb): readonly AudioContributionDef[] {
  return sortContributions([
    createCombatAudioContribution(db),
    createConstructionAudioContribution(),
    createUnitsAudioContribution(db),
    createCaptureAudioContribution(db),
    ...squadsAudioContributions,
    createLogisticsAudioContribution(db),
    ...assaultAudioContributions,
  ]);
}
