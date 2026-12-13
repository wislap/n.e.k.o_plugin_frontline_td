import type { VrmAvatarPref } from '../../client/hub-stage-store';
import { loadCustomVrm } from '../../host/vrm-storage';
import {
  BUILTIN_VRM_URLS,
  disposeVrmAssets,
  loadVrmBundle,
  type LoadedVrmBundle,
} from './vrm-loader';

async function loadPreferredAvatar(
  pref: VrmAvatarPref,
  signal: AbortSignal,
): Promise<LoadedVrmBundle> {
  const custom = pref.source === 'custom' ? await loadCustomVrm() : null;
  signal.throwIfAborted();
  return loadVrmBundle(custom?.bytes ?? BUILTIN_VRM_URLS[pref.builtinId], signal);
}

// The stage owns at most one speculative request while the Canvas mounts.
// acquire transfers ownership, including cancellation, to the rig. A rig
// never shares a live scene or mixer with another mount.
export function createAvatarLoader(load = loadPreferredAvatar) {
  function start(pref: VrmAvatarPref, version: number) {
    const abort = new AbortController();
    return { pref, version, abort, ready: load(pref, abort.signal) };
  }

  let pending: ReturnType<typeof start> | null = null;
  let disposed = false;

  function discard() {
    if (!pending) return;
    const request = pending;
    pending = null;
    request.abort.abort();
    // Fetch/parse can finish before the rig claims the bundle.
    void request.ready.then(
      ({ vrm, mixer }) => {
        disposeVrmAssets(vrm, mixer);
      },
      () => undefined,
    );
  }

  return {
    preload(pref: VrmAvatarPref, version: number) {
      if (disposed || pending) return;
      pending = start(pref, version);
      // The rig handles failure and attaches its fallback, even if the
      // promise rejected before the Canvas committed.
      void pending.ready.catch(() => undefined);
    },
    acquire(pref: VrmAvatarPref, version: number) {
      if (pending?.pref === pref && pending.version === version) {
        const request = pending;
        pending = null;
        return request;
      }
      discard();
      return start(pref, version);
    },
    dispose() {
      disposed = true;
      discard();
    },
  };
}

export type AvatarLoader = ReturnType<typeof createAvatarLoader>;
