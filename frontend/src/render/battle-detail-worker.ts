import { bakeBattleDetails } from './battle-detail-data';

globalThis.onmessage = () => {
  const result = bakeBattleDetails();
  globalThis.postMessage(result, {
    transfer: [result.industrial.buffer, result.clouds.buffer, result.mist.buffer],
  });
};
