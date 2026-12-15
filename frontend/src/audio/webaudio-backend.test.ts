import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioBufferLike,
  AudioNodeLike,
  AudioParamLike,
  OfflineContextFactory,
  OfflineContextLike,
} from './synth-offline';
import { createNoopAudioBackend, createWebAudioBackend } from './webaudio-backend';

interface AsyncGate {
  readonly promise: Promise<undefined>;
  resolve(): void;
  reject(reason?: unknown): void;
}

function createGate(): AsyncGate {
  let resolveFn: (value: undefined) => void = () => undefined;
  let rejectFn: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<undefined>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return {
    promise,
    resolve: () => {
      resolveFn(undefined);
    },
    reject: (r) => {
      rejectFn(r);
    },
  };
}

interface MockParamRecord {
  readonly setValues: { readonly value: number; readonly time: number }[];
  readonly setTargets: {
    readonly target: number;
    readonly time: number;
    readonly tau: number;
  }[];
}

function createMockParam() {
  const rec: MockParamRecord = { setValues: [], setTargets: [] };
  const param = {
    rec,
    setValueAtTime(value: number, time: number) {
      if (!Number.isFinite(value) || !Number.isFinite(time)) {
        throw new TypeError('Non-finite AudioParam value');
      }
      rec.setValues.push({ value, time });
      return param;
    },
    setTargetAtTime(target: number, time: number, tau: number) {
      if (!Number.isFinite(target) || !Number.isFinite(time) || !Number.isFinite(tau)) {
        throw new TypeError('Non-finite AudioParam target');
      }
      rec.setTargets.push({ target, time, tau });
      return param;
    },
  };
  return param;
}

interface MockBufferSource {
  buffer: unknown;
  loop: boolean;
  readonly playbackRate: ReturnType<typeof createMockParam>;
  onended: (() => void) | null;
  started: boolean;
  stopped: boolean;
  disconnected: boolean;
  connect(dest: unknown): unknown;
  disconnect(): void;
  start(when?: number): void;
  stop(): void;
}

interface MockGain {
  readonly gain: ReturnType<typeof createMockParam>;
  disconnected: boolean;
  connect(dest: unknown): unknown;
  disconnect(): void;
}

interface MockPanner {
  readonly pan: ReturnType<typeof createMockParam>;
  disconnected: boolean;
  connect(dest: unknown): unknown;
  disconnect(): void;
}

function createControllableOfflineFactory(gate?: Promise<undefined>): OfflineContextFactory {
  return (channels, length, sampleRate) => {
    const rendered: AudioBufferLike = {
      duration: length / sampleRate,
      length,
      sampleRate,
      numberOfChannels: channels,
      getChannelData: () => new Float32Array(length),
    };
    const param: AudioParamLike = {
      setValueAtTime: () => param,
      linearRampToValueAtTime: () => param,
      exponentialRampToValueAtTime: () => param,
    };
    const node: AudioNodeLike = {
      connect: (dest: AudioNodeLike | AudioParamLike): AudioNodeLike =>
        'connect' in dest ? dest : node,
    };
    const ctx: OfflineContextLike = {
      sampleRate,
      destination: node,
      createOscillator: () => ({
        ...node,
        type: 'sine',
        frequency: param,
        start: () => undefined,
        stop: () => undefined,
      }),
      createGain: () => ({ ...node, gain: param }),
      createBiquadFilter: () => ({ ...node, type: 'lowpass', frequency: param, Q: param }),
      createBufferSource: () => ({
        ...node,
        buffer: null,
        loop: false,
        start: () => undefined,
        stop: () => undefined,
      }),
      createWaveShaper: () => ({ ...node, curve: null, oversample: 'none' }),
      createBuffer: (ch, len, sr) => ({
        duration: len / sr,
        length: len,
        sampleRate: sr,
        numberOfChannels: ch,
        getChannelData: () => new Float32Array(len),
      }),
      startRendering: async () => {
        if (gate !== undefined) {
          await gate;
        }
        return rendered;
      },
    };
    return ctx;
  };
}

function installMockAudioContext(opts?: {
  readonly initialState?: 'suspended' | 'running';
  readonly onResume?: (ctx: { state: 'suspended' | 'running' | 'closed' }) => Promise<void>;
  readonly onSuspend?: (ctx: { state: 'suspended' | 'running' | 'closed' }) => Promise<void>;
}) {
  const sources: MockBufferSource[] = [];
  const gains: MockGain[] = [];
  const panners: MockPanner[] = [];
  let resumeCalls = 0;
  let suspendCalls = 0;
  let closeCalls = 0;

  class FakeAudioContext {
    state: 'suspended' | 'running' | 'closed' = opts?.initialState ?? 'suspended';
    currentTime = 0;
    readonly destination = {};

    createDynamicsCompressor() {
      return {
        threshold: createMockParam(),
        knee: createMockParam(),
        ratio: createMockParam(),
        attack: createMockParam(),
        release: createMockParam(),
        connect: (dest: unknown) => dest,
      };
    }

    createGain(): MockGain {
      const g: MockGain = {
        gain: createMockParam(),
        disconnected: false,
        connect: (dest) => dest,
        disconnect: () => {
          g.disconnected = true;
        },
      };
      gains.push(g);
      return g;
    }

    createStereoPanner(): MockPanner {
      const p: MockPanner = {
        pan: createMockParam(),
        disconnected: false,
        connect: (dest) => dest,
        disconnect: () => {
          p.disconnected = true;
        },
      };
      panners.push(p);
      return p;
    }

    createBufferSource(): MockBufferSource {
      const s: MockBufferSource = {
        buffer: null,
        loop: false,
        playbackRate: createMockParam(),
        onended: null,
        started: false,
        stopped: false,
        disconnected: false,
        connect: (dest) => dest,
        disconnect: () => {
          s.disconnected = true;
        },
        start: () => {
          s.started = true;
        },
        stop: () => {
          s.stopped = true;
        },
      };
      sources.push(s);
      return s;
    }

    resume(): Promise<void> {
      resumeCalls += 1;
      if (opts?.onResume !== undefined) {
        return opts.onResume(this);
      }
      this.state = 'running';
      return Promise.resolve();
    }

    suspend(): Promise<void> {
      suspendCalls += 1;
      if (opts?.onSuspend !== undefined) {
        return opts.onSuspend(this);
      }
      this.state = 'suspended';
      return Promise.resolve();
    }

    close(): Promise<void> {
      closeCalls += 1;
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  vi.stubGlobal('AudioContext', FakeAudioContext);
  return {
    sources,
    gains,
    panners,
    getResumeCalls: () => resumeCalls,
    getSuspendCalls: () => suspendCalls,
    getCloseCalls: () => closeCalls,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('audio backends', () => {
  it('handles noop backend calls cleanly', () => {
    const noop = createNoopAudioBackend();
    expect(noop.ensureReady()).toBe(false);
    noop.setSuspended(false);
    noop.setBusGains({ master: 0.5, ui: 0.8, sfx: 0.8, loop: 0 });
    noop.playOneShot({
      cue: 'ui.click',
      bus: 'ui',
      gain: 0.5,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });
    noop.setLoop({ loop: 'loop.capture_contested', gain: 0.2, pan: 0 });
    noop.dispose();
  });

  it('degrades safely when AudioContext is unavailable or throws on construction', async () => {
    const headless = createWebAudioBackend();
    await expect(headless.ensureReady()).resolves.toBe(false);
    headless.dispose();

    const throwingCtor = (): never => {
      throw new Error('NotSupportedError');
    };
    vi.stubGlobal('AudioContext', throwingCtor);
    const broken = createWebAudioBackend(createControllableOfflineFactory());
    await expect(broken.ensureReady()).resolves.toBe(false);
    broken.dispose();
  });

  it('never leaks AudioNodes or detonates queued SFX bursts while suspended under autoplay block', async () => {
    let allowResume = false;
    const clock = { now: 100 };
    const harness = installMockAudioContext({
      initialState: 'suspended',
      onResume: (ctx) => {
        if (!allowResume) {
          return Promise.reject(new Error('NotAllowedError'));
        }
        ctx.state = 'running';
        return Promise.resolve();
      },
    });

    const backend = createWebAudioBackend(createControllableOfflineFactory(), () => clock.now);
    backend.setSuspended(false);
    backend.setBusGains({ master: 0.6, ui: 0.8, sfx: 0.85, loop: 0.85 });
    await expect(backend.ensureReady()).resolves.toBe(true);

    // Autoplay rejected once without infinite retry loop; 4 bus GainNodes exist, 0 BufferSources.
    expect(harness.getResumeCalls()).toBe(1);
    expect(harness.sources).toHaveLength(0);

    // Repeated bus gain updates while suspended must not schedule setTargetAtTime timelines.
    for (let i = 0; i < 20; i++) {
      backend.setBusGains({ master: 0.5, ui: 0.7, sfx: 0.8, loop: 0 });
    }
    for (const g of harness.gains) {
      expect(g.gain.rec.setTargets).toHaveLength(0);
    }

    // Queue a UI cue while suspended, then fire 50 combat SFX bursts across 5 seconds.
    backend.playOneShot({
      cue: 'ui.click',
      bus: 'ui',
      gain: 0.5,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });
    for (let i = 0; i < 50; i++) {
      clock.now += 100;
      backend.playOneShot({
        cue: 'weapon.kinetic.fire',
        bus: 'sfx',
        gain: 0.4,
        pan: 0.2,
        playbackRate: 1,
        variation: 0,
      });
    }
    // Zero BufferSource nodes created while ctx.state === 'suspended'.
    expect(harness.sources).toHaveLength(0);

    // Now user clicks validly after 5 seconds (> 1500ms TTL): stale UI cue expired, zero SFX bomb!
    allowResume = true;
    await backend.ensureReady();
    await Promise.resolve();
    expect(harness.sources).toHaveLength(0);

    // Fresh one-shot while running plays and disconnects all 3 per-voice nodes on ended.
    backend.playOneShot({
      cue: 'ui.confirm',
      bus: 'ui',
      gain: 0.6,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });
    expect(harness.sources).toHaveLength(1);
    expect(harness.sources[0]?.started).toBe(true);
    harness.sources[0]?.onended?.();
    expect(harness.sources[0]?.disconnected).toBe(true);
    expect(harness.gains.at(-1)?.disconnected).toBe(true);
    expect(harness.panners.at(-1)?.disconnected).toBe(true);

    backend.dispose();
    expect(harness.getCloseCalls()).toBe(1);
  });

  it('replays first unmute ui.confirm and desired loop once async bakeSoundBank and resume finish', async () => {
    const bakeGate = createGate();
    const harness = installMockAudioContext({ initialState: 'suspended' });
    const backend = createWebAudioBackend(
      createControllableOfflineFactory(bakeGate.promise),
      () => 50,
    );

    backend.setSuspended(false);
    backend.setBusGains({ master: 0.6, ui: 0.8, sfx: 0.85, loop: 0.85 });
    const readyPromise = backend.ensureReady();

    // Synchronously fire ui.confirm + loop while pre-bake is still pending (bank === null).
    backend.playOneShot({
      cue: 'ui.confirm',
      bus: 'ui',
      gain: 0.62,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });
    backend.setLoop({ loop: 'loop.capture_contested', gain: 0.3, pan: 0.4 });
    expect(harness.sources).toHaveLength(0);

    bakeGate.resolve();
    await expect(readyPromise).resolves.toBe(true);

    // Exactly 1 one-shot source (ui.confirm) and 1 loop source started.
    expect(harness.sources).toHaveLength(2);
    expect(harness.sources[0]?.loop).toBe(false);
    expect(harness.sources[1]?.loop).toBe(true);
    expect(harness.panners[1]?.pan.rec.setValues[0]?.value).toBeCloseTo(0.4, 5);

    // Stopping loop disconnects & removes source; reactivating at new pan snaps via setValueAtTime.
    backend.setLoop({ loop: 'loop.capture_contested', gain: 0, pan: 0 });
    expect(harness.sources[1]?.stopped).toBe(true);
    expect(harness.sources[1]?.disconnected).toBe(true);

    backend.setLoop({ loop: 'loop.capture_contested', gain: 0.25, pan: -0.7 });
    expect(harness.sources).toHaveLength(3);
    expect(harness.sources[2]?.loop).toBe(true);
    expect(harness.panners[2]?.pan.rec.setValues[0]?.value).toBeCloseTo(-0.7, 5);
    expect(harness.panners[2]?.pan.rec.setTargets).toHaveLength(0);

    backend.dispose();
  });

  it('converges cleanly across overlapping async resume() and suspend() transitions', async () => {
    const resumeGate = createGate();
    const suspendGate = createGate();
    const tracked: { ctx: { state: 'suspended' | 'running' | 'closed' } | null } = { ctx: null };

    const harness = installMockAudioContext({
      initialState: 'suspended',
      onResume: async (ctx) => {
        tracked.ctx = ctx;
        await resumeGate.promise;
        ctx.state = 'running';
      },
      onSuspend: async (ctx) => {
        tracked.ctx = ctx;
        await suspendGate.promise;
        ctx.state = 'suspended';
      },
    });

    const backend = createWebAudioBackend(createControllableOfflineFactory(), () => 10);
    backend.setSuspended(false);
    const ready = backend.ensureReady();
    backend.playOneShot({
      cue: 'ui.confirm',
      bus: 'ui',
      gain: 0.6,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });

    // User mutes BEFORE in-flight resume() settles: pending UI cue must clear and context must suspend!
    backend.setSuspended(true);
    resumeGate.resolve();
    await ready;
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.sources).toHaveLength(0);
    expect(harness.getSuspendCalls()).toBe(1);

    // Now user unmutes BEFORE in-flight suspend() settles: context must immediately resume afterward!
    backend.setSuspended(false);
    suspendGate.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(harness.getResumeCalls()).toBe(2);
    expect(tracked.ctx?.state).toBe('running');
    backend.dispose();
  });

  it('replays first-gesture stage.title_enter once async pre-bake finishes while dropping combat SFX', async () => {
    const bakeGate = createGate();
    const harness = installMockAudioContext({ initialState: 'suspended' });
    const backend = createWebAudioBackend(
      createControllableOfflineFactory(bakeGate.promise),
      () => 120,
    );

    backend.setSuspended(false);
    backend.setBusGains({ master: 0.6, ui: 0.8, sfx: 0.85, loop: 0 });
    const readyPromise = backend.ensureReady();

    // First-gesture Enter Command triggers stage.title_enter (bus: 'sfx') before bank is baked.
    backend.playOneShot({
      cue: 'stage.title_enter',
      bus: 'sfx',
      gain: 0.62,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });
    // Non-stage combat SFX while pending must still be dropped so it cannot overwrite pending stage cue.
    backend.playOneShot({
      cue: 'weapon.kinetic.fire',
      bus: 'sfx',
      gain: 0.42,
      pan: 0,
      playbackRate: 1,
      variation: 0,
    });
    expect(harness.sources).toHaveLength(0);

    bakeGate.resolve();
    await expect(readyPromise).resolves.toBe(true);

    expect(harness.sources).toHaveLength(1);
    expect(harness.sources[0]?.started).toBe(true);
    expect(harness.sources[0]?.loop).toBe(false);
    backend.dispose();
  });
});
