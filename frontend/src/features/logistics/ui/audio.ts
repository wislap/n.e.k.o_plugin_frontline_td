// Logistics audio contribution (ADR 0062, ADR 0085): edge-triggered power
// blackout alert driven by live own-faction operational powerOfflineCount.
import type { AudioContributionDef } from '../../../client/audio-contributions';
import type { ContentDb } from '../../../content/index';
import { readChannel } from '../../../core/index';
import { LogisticsNetworkChannel } from '../protocol';

// Creates the logistics client audio contribution for own-faction power blackout alerts.
export function createLogisticsAudioContribution(db: ContentDb): AudioContributionDef {
  const warmupTicks = db.logistics.cycleTicks;
  let wasBlackout = false;

  return {
    id: 'frontline_td:logistics.audio',
    order: 50,
    reset() {
      wasBlackout = false;
    },
    onTick(ctx) {
      if (ctx.snapshot.tick <= warmupTicks) {
        return;
      }
      const network = readChannel(ctx.snapshot, LogisticsNetworkChannel);
      if (network === null) {
        return;
      }
      const isBlackout = (network.powerOfflineCount ?? 0) > 0;
      if (isBlackout && !wasBlackout) {
        ctx.emitGlobal('alert.power_out');
      }
      wasBlackout = isBlackout;
    },
  };
}
