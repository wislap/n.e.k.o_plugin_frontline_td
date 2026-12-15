// Web Audio three-bus backend (ui, sfx, loop -> master -> safety limiter).
// Lazily initializes AudioContext and OfflineAudioContext pre-baking only when
// unmuted and triggered on a user gesture; provides NoopAudioBackend for ?capture= and tests.
import { bakeSoundBank, type PrebakedSoundBank } from './recipes';
import type { OfflineContextFactory } from './synth-offline';
import type {
  AudioBackend,
  AudioBusGains,
  AudioLoopId,
  LoopUpdateRequest,
  OneShotRequest,
} from './types';

interface LoopInstance {
  readonly source: AudioBufferSourceNode;
  readonly panner: StereoPannerNode;
  readonly gain: GainNode;
}

interface PendingUiOneShot {
  readonly req: OneShotRequest;
  readonly queuedAtMs: number;
}

const RAMP_SEC = 0.02;
const PENDING_UI_TTL_MS = 1500;

function defaultOfflineFactory(): OfflineContextFactory {
  return (channels, length, sampleRate) => new OfflineAudioContext(channels, length, sampleRate);
}

function sanitizeGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sanitizePan(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

function sanitizeBusGains(gains: AudioBusGains): AudioBusGains {
  return {
    master: sanitizeGain(gains.master),
    ui: sanitizeGain(gains.ui),
    sfx: sanitizeGain(gains.sfx),
    loop: sanitizeGain(gains.loop),
  };
}

// Creates a zero-overhead silent AudioBackend used in ?capture= screenshot mode and headless tests.
export function createNoopAudioBackend(): AudioBackend {
  return {
    ensureReady: () => false,
    setSuspended: () => undefined,
    setBusGains: () => undefined,
    playOneShot: () => undefined,
    setLoop: () => undefined,
    dispose: () => undefined,
  };
}

// Creates a lazy native Web Audio backend with offline recipe pre-baking and three-bus routing.
export function createWebAudioBackend(
  offlineFactory: OfflineContextFactory = defaultOfflineFactory(),
  nowMs: () => number = () => performance.now(),
): AudioBackend {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let uiGain: GainNode | null = null;
  let sfxGain: GainNode | null = null;
  let loopGain: GainNode | null = null;
  let bank: PrebakedSoundBank | null = null;
  let bakePromise: Promise<boolean> | null = null;
  let disposed = false;
  const isDisposed = (): boolean => disposed;
  let desiredSuspended = true;
  let stateTransitionPromise: Promise<void> | null = null;
  let latestGains: AudioBusGains = { master: 0, ui: 0.8, sfx: 0.85, loop: 0 };
  let appliedGains: AudioBusGains | null = null;
  let pendingUiOneShot: PendingUiOneShot | null = null;
  const desiredLoops = new Map<AudioLoopId, LoopUpdateRequest>();
  const activeLoops = new Map<AudioLoopId, LoopInstance>();

  const stopAndRemoveLoop = (loopId: AudioLoopId): void => {
    const existing = activeLoops.get(loopId);
    if (existing === undefined) return;
    activeLoops.delete(loopId);
    try {
      existing.source.stop();
    } catch {
      // Ignore already-stopped source.
    }
    existing.source.disconnect();
    existing.gain.disconnect();
    existing.panner.disconnect();
  };

  const stopAllActiveLoops = (): void => {
    for (const loopId of Array.from(activeLoops.keys())) {
      stopAndRemoveLoop(loopId);
    }
  };

  const applyRunningGains = (): void => {
    if (
      disposed ||
      desiredSuspended ||
      ctx === null ||
      ctx.state !== 'running' ||
      masterGain === null ||
      uiGain === null ||
      sfxGain === null ||
      loopGain === null
    ) {
      return;
    }
    const now = ctx.currentTime;
    if (appliedGains === null || Math.abs(latestGains.master - appliedGains.master) > 1e-6) {
      masterGain.gain.setTargetAtTime(latestGains.master, now, RAMP_SEC);
    }
    if (appliedGains === null || Math.abs(latestGains.ui - appliedGains.ui) > 1e-6) {
      uiGain.gain.setTargetAtTime(latestGains.ui, now, RAMP_SEC);
    }
    if (appliedGains === null || Math.abs(latestGains.sfx - appliedGains.sfx) > 1e-6) {
      sfxGain.gain.setTargetAtTime(latestGains.sfx, now, RAMP_SEC);
    }
    if (appliedGains === null || Math.abs(latestGains.loop - appliedGains.loop) > 1e-6) {
      loopGain.gain.setTargetAtTime(latestGains.loop, now, RAMP_SEC);
    }
    appliedGains = latestGains;
  };

  const dispatchOneShot = (req: OneShotRequest): void => {
    if (
      disposed ||
      desiredSuspended ||
      stateTransitionPromise !== null ||
      ctx === null ||
      ctx.state !== 'running' ||
      bank === null
    ) {
      return;
    }
    const variants = bank.cues.get(req.cue);
    const chosen = variants?.[req.variation] ?? variants?.[0];
    const busNode = req.bus === 'ui' ? uiGain : sfxGain;
    if (chosen === undefined || busNode === null) return;

    const gain = sanitizeGain(req.gain);
    if (gain <= 0 || !Number.isFinite(req.playbackRate) || req.playbackRate <= 0) return;

    const source = ctx.createBufferSource();
    source.buffer = chosen as unknown as AudioBuffer;
    source.playbackRate.setValueAtTime(req.playbackRate, ctx.currentTime);

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(gain, ctx.currentTime);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(sanitizePan(req.pan), ctx.currentTime);

    source.connect(gainNode);
    gainNode.connect(panner);
    panner.connect(busNode);
    source.onended = () => {
      source.disconnect();
      gainNode.disconnect();
      panner.disconnect();
    };
    source.start(0);
  };

  const applyLoopToGraph = (req: LoopUpdateRequest): void => {
    if (
      disposed ||
      desiredSuspended ||
      stateTransitionPromise !== null ||
      ctx === null ||
      ctx.state !== 'running' ||
      bank === null ||
      loopGain === null
    ) {
      return;
    }
    const gainValue = sanitizeGain(req.gain);
    if (gainValue <= 0) {
      stopAndRemoveLoop(req.loop);
      return;
    }
    const panValue = sanitizePan(req.pan);
    const existing = activeLoops.get(req.loop);
    if (existing !== undefined) {
      existing.gain.gain.setTargetAtTime(gainValue, ctx.currentTime, RAMP_SEC);
      existing.panner.pan.setTargetAtTime(panValue, ctx.currentTime, RAMP_SEC);
      return;
    }
    const buffer = bank.loops.get(req.loop);
    if (buffer === undefined) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer as unknown as AudioBuffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.setTargetAtTime(gainValue, ctx.currentTime, RAMP_SEC);
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(panValue, ctx.currentTime);
    source.connect(gain);
    gain.connect(panner);
    panner.connect(loopGain);
    source.start(0);
    activeLoops.set(req.loop, { source, gain, panner });
  };

  const flushReadyQueue = (): void => {
    if (
      disposed ||
      desiredSuspended ||
      stateTransitionPromise !== null ||
      ctx === null ||
      ctx.state !== 'running' ||
      bank === null
    ) {
      return;
    }
    applyRunningGains();
    if (pendingUiOneShot !== null) {
      const pending = pendingUiOneShot;
      pendingUiOneShot = null;
      if (nowMs() - pending.queuedAtMs <= PENDING_UI_TTL_MS) {
        dispatchOneShot(pending.req);
      }
    }
    for (const loopReq of desiredLoops.values()) {
      if (loopReq.gain > 0) {
        applyLoopToGraph(loopReq);
      }
    }
  };

  const syncContextState = (): void => {
    if (disposed || ctx === null || stateTransitionPromise !== null) {
      return;
    }
    const activeCtx = ctx;
    if (desiredSuspended) {
      if (activeCtx.state === 'running') {
        let settled = false;
        const p = activeCtx
          .suspend()
          .then(() => {
            settled = true;
          })
          .catch(() => undefined)
          .then(() => {
            if (stateTransitionPromise === p) {
              stateTransitionPromise = null;
            }
            if (disposed || ctx !== activeCtx) return;
            if (!desiredSuspended && settled) {
              syncContextState();
            }
          });
        stateTransitionPromise = p;
      }
      return;
    }

    if (activeCtx.state === 'running') {
      flushReadyQueue();
      return;
    }

    if (activeCtx.state === 'suspended' || (activeCtx.state as string) === 'interrupted') {
      let settled = false;
      const p = activeCtx
        .resume()
        .then(() => {
          settled = true;
        })
        .catch(() => undefined)
        .then(() => {
          if (stateTransitionPromise === p) {
            stateTransitionPromise = null;
          }
          if (disposed || ctx !== activeCtx) return;
          if (desiredSuspended) {
            if (activeCtx.state === 'running') {
              syncContextState();
            }
            return;
          }
          if (settled && activeCtx.state === 'running') {
            flushReadyQueue();
          }
        });
      stateTransitionPromise = p;
    }
  };

  const initGraph = (): boolean => {
    if (disposed || typeof AudioContext === 'undefined') {
      return false;
    }
    if (ctx !== null) {
      return true;
    }
    let audioCtx: AudioContext;
    try {
      audioCtx = new AudioContext();
    } catch {
      return false;
    }
    const limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(-4, audioCtx.currentTime);
    limiter.knee.setValueAtTime(6, audioCtx.currentTime);
    limiter.ratio.setValueAtTime(8, audioCtx.currentTime);
    limiter.attack.setValueAtTime(0.003, audioCtx.currentTime);
    limiter.release.setValueAtTime(0.12, audioCtx.currentTime);

    const master = audioCtx.createGain();
    const ui = audioCtx.createGain();
    const sfx = audioCtx.createGain();
    const loop = audioCtx.createGain();

    master.gain.setValueAtTime(latestGains.master, audioCtx.currentTime);
    ui.gain.setValueAtTime(latestGains.ui, audioCtx.currentTime);
    sfx.gain.setValueAtTime(latestGains.sfx, audioCtx.currentTime);
    loop.gain.setValueAtTime(latestGains.loop, audioCtx.currentTime);
    appliedGains = latestGains;

    ui.connect(master);
    sfx.connect(master);
    loop.connect(master);
    master.connect(limiter);
    limiter.connect(audioCtx.destination);

    ctx = audioCtx;
    masterGain = master;
    uiGain = ui;
    sfxGain = sfx;
    loopGain = loop;
    syncContextState();
    return true;
  };

  const ensureReady = async (): Promise<boolean> => {
    if (isDisposed() || !initGraph()) {
      return false;
    }
    syncContextState();
    const pendingTransition = stateTransitionPromise;
    if (bank === null) {
      if (bakePromise === null) {
        bakePromise = bakeSoundBank(offlineFactory)
          .then((baked) => {
            if (isDisposed()) return false;
            bank = baked;
            flushReadyQueue();
            return true;
          })
          .catch(() => false);
      }
      const bakedOk = await bakePromise;
      if (!bakedOk || isDisposed()) {
        return false;
      }
    }
    if (pendingTransition !== null) {
      await pendingTransition;
    }
    if (isDisposed()) return false;
    flushReadyQueue();
    return bank !== null;
  };

  return {
    ensureReady,
    setSuspended(suspended) {
      desiredSuspended = suspended;
      if (suspended) {
        pendingUiOneShot = null;
        stopAllActiveLoops();
      }
      syncContextState();
    },
    setBusGains(gains) {
      latestGains = sanitizeBusGains(gains);
      applyRunningGains();
    },
    playOneShot(req) {
      if (disposed || desiredSuspended) return;
      if (
        !Number.isFinite(req.gain) ||
        !Number.isFinite(req.pan) ||
        !Number.isFinite(req.playbackRate) ||
        req.gain <= 0 ||
        req.playbackRate <= 0
      ) {
        return;
      }
      if (
        stateTransitionPromise !== null ||
        ctx === null ||
        bank === null ||
        ctx.state !== 'running'
      ) {
        if (req.bus === 'ui' || req.cue.startsWith('stage.')) {
          pendingUiOneShot = { req, queuedAtMs: nowMs() };
        }
        return;
      }
      dispatchOneShot(req);
    },
    setLoop(req) {
      if (disposed) return;
      if (!Number.isFinite(req.gain) || !Number.isFinite(req.pan) || req.gain <= 0) {
        desiredLoops.delete(req.loop);
        stopAndRemoveLoop(req.loop);
        return;
      }
      const cleanReq: LoopUpdateRequest = {
        loop: req.loop,
        gain: sanitizeGain(req.gain),
        pan: sanitizePan(req.pan),
      };
      desiredLoops.set(req.loop, cleanReq);
      if (
        desiredSuspended ||
        stateTransitionPromise !== null ||
        ctx === null ||
        bank === null ||
        ctx.state !== 'running'
      ) {
        return;
      }
      applyLoopToGraph(cleanReq);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pendingUiOneShot = null;
      desiredLoops.clear();
      stopAllActiveLoops();
      if (ctx !== null) {
        void ctx.close().catch(() => undefined);
        ctx = null;
      }
      masterGain = null;
      uiGain = null;
      sfxGain = null;
      loopGain = null;
      appliedGains = null;
      bank = null;
      bakePromise = null;
    },
  };
}
