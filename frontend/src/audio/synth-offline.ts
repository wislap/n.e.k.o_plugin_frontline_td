// Layered OfflineAudioContext synthesis primitives: deterministic xorshift32
// micro-transients, 2-operator FM modal resonators, soft-clip saturation curves,
// optional binaural stereo rendering, and zero-click envelopes.

// Minimal AudioBuffer contract shared by browser OfflineAudioContext and unit tests.
export interface AudioBufferLike {
  readonly duration: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

// Automation timeline subset of Web Audio AudioParam.
export interface AudioParamLike {
  setValueAtTime(value: number, startTime: number): AudioParamLike;
  linearRampToValueAtTime(value: number, endTime: number): AudioParamLike;
  exponentialRampToValueAtTime(value: number, endTime: number): AudioParamLike;
}

// Connectable Web Audio node supporting both node-to-node and node-to-AudioParam FM routing.
export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike;
  connect(destination: AudioParamLike): void;
}

interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType;
  readonly frequency: AudioParamLike;
  start(when?: number): void;
  stop(when?: number): void;
}

interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
}

interface BufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  start(when?: number): void;
  stop(when?: number): void;
}

interface WaveShaperNodeLike extends AudioNodeLike {
  curve: Float32Array<ArrayBuffer> | null;
  oversample: OverSampleType;
}

interface StereoPannerNodeLike extends AudioNodeLike {
  readonly pan: AudioParamLike;
}

// Testable structural subset of browser OfflineAudioContext.
export interface OfflineContextLike {
  readonly sampleRate: number;
  readonly destination: AudioNodeLike;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createBufferSource(): BufferSourceNodeLike;
  createWaveShaper(): WaveShaperNodeLike;
  createStereoPanner?(): StereoPannerNodeLike;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
  startRendering(): Promise<AudioBufferLike>;
}

// Factory signature for creating mono or stereo OfflineAudioContext instances.
export type OfflineContextFactory = (
  channels: number,
  length: number,
  sampleRate: number,
) => OfflineContextLike;

const SYNTH_SAMPLE_RATE = 44_100;

function createDeterministicNoiseBuffer(
  ctx: OfflineContextLike,
  durationSec: number,
  seed: number,
): AudioBufferLike {
  const length = Math.max(1, Math.round(durationSec * ctx.sampleRate));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let s = seed === 0 ? 0x6d2b79f5 : seed >>> 0;
  for (let i = 0; i < length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    data[i] = (s >>> 0) / 0x80000000 - 1;
  }
  return buffer;
}

function createContactImpulseBuffer(
  ctx: OfflineContextLike,
  burstSec: number,
  totalSec: number,
  seed: number,
): AudioBufferLike {
  const totalFrames = Math.max(2, Math.round(totalSec * ctx.sampleRate));
  const burstFrames = Math.max(2, Math.min(totalFrames, Math.round(burstSec * ctx.sampleRate)));
  const buffer = ctx.createBuffer(1, totalFrames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let s = seed === 0 ? 0x9e3779b9 : seed >>> 0;
  for (let i = 0; i < burstFrames; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const noise = (s >>> 0) / 0x80000000 - 1;
    const u = i / Math.max(1, burstFrames - 1);
    const onset = u < 0.16 ? 0.5 * (1 - Math.cos(Math.PI * (u / 0.16))) : 1;
    const hannTail = 0.5 * (1 + Math.cos(Math.PI * u));
    const window = onset * hannTail * Math.exp(-3.2 * u);
    const impact = Math.sin(2 * Math.PI * 1.35 * u);
    const sample = (0.52 * impact + 0.48 * noise) * window * 1.35;
    data[i] = Math.max(-1, Math.min(1, sample));
  }
  return buffer;
}

function createSoftClipCurve(drive: number, samples = 256): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = Math.max(1, drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / Math.max(1, samples - 1) - 1;
    curve[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return curve;
}

function clampFrequency(freq: number, minHz: number, sampleRate: number): number {
  const maxHz = Math.max(minHz, sampleRate * 0.49);
  if (!Number.isFinite(freq)) return minHz;
  return Math.max(minHz, Math.min(maxHz, freq));
}

function connectWithOptionalPan(
  ctx: OfflineContextLike,
  node: AudioNodeLike,
  out: AudioNodeLike,
  pan: number | undefined,
  t0: number,
): void {
  if (
    pan !== undefined &&
    Number.isFinite(pan) &&
    Math.abs(pan) > 1e-4 &&
    ctx.createStereoPanner !== undefined
  ) {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), t0);
    node.connect(panner);
    panner.connect(out);
    return;
  }
  node.connect(out);
}

// Adds a single-oscillator tonal/sub layer with an anti-click zero-crossing tail.
export function addToneLayer(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  opts: {
    readonly type: OscillatorType;
    readonly f0: number;
    readonly f1: number;
    readonly gain: number;
    readonly start?: number;
    readonly duration: number;
    readonly attack?: number;
    readonly pan?: number;
  },
): void {
  const t0 = Math.max(0, opts.start ?? 0);
  const duration = Math.max(0.002, opts.duration);
  const t1 = t0 + duration;
  const guardSec = Math.min(0.0004, duration * 0.05);
  const tZero = t1 - guardSec;
  const activeSpan = tZero - t0;
  const attack = Math.max(0.0005, Math.min(activeSpan * 0.35, opts.attack ?? 0.004));
  const tAttack = t0 + attack;
  const decaySpan = tZero - tAttack;
  const tailLinear = Math.min(decaySpan * 0.45, Math.min(0.003, decaySpan * 0.3));
  const tTailStart = tZero - tailLinear;

  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = opts.type;
  const f0 = clampFrequency(opts.f0, 20, ctx.sampleRate);
  const f1 = clampFrequency(opts.f1, 20, ctx.sampleRate);
  osc.frequency.setValueAtTime(f0, t0);
  if (Math.abs(f1 - f0) > 1e-4) {
    osc.frequency.exponentialRampToValueAtTime(f1, t1);
  }

  const peak = Math.max(0.0003, opts.gain);
  const floor = Math.min(peak * 0.25, 0.00015);
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(peak, tAttack);
  env.gain.exponentialRampToValueAtTime(floor, tTailStart);
  env.gain.linearRampToValueAtTime(0, tZero);

  osc.connect(env);
  connectWithOptionalPan(ctx, env, out, opts.pan, t0);
  osc.start(t0);
  osc.stop(t1);
}

// Adds a filtered deterministic noise layer with optional tanh soft-clip saturation.
export function addNoiseLayer(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  opts: {
    readonly seed: number;
    readonly filterType: BiquadFilterType;
    readonly freq0: number;
    readonly freq1: number;
    readonly q?: number;
    readonly gain: number;
    readonly start?: number;
    readonly duration: number;
    readonly attack?: number;
    readonly drive?: number;
    readonly pan?: number;
  },
): void {
  const t0 = Math.max(0, opts.start ?? 0);
  const duration = Math.max(0.002, opts.duration);
  const t1 = t0 + duration;
  const guardSec = Math.min(0.0004, duration * 0.05);
  const tZero = t1 - guardSec;
  const activeSpan = tZero - t0;
  const attack = Math.max(0.0005, Math.min(activeSpan * 0.35, opts.attack ?? 0.004));
  const tAttack = t0 + attack;
  const decaySpan = tZero - tAttack;
  const tailLinear = Math.min(decaySpan * 0.45, Math.min(0.003, decaySpan * 0.3));
  const tTailStart = tZero - tailLinear;

  const src = ctx.createBufferSource();
  src.buffer = createDeterministicNoiseBuffer(ctx, duration, opts.seed);

  const filter = ctx.createBiquadFilter();
  filter.type = opts.filterType;
  const f0 = clampFrequency(opts.freq0, 40, ctx.sampleRate);
  const f1 = clampFrequency(opts.freq1, 40, ctx.sampleRate);
  filter.frequency.setValueAtTime(f0, t0);
  if (Math.abs(f1 - f0) > 1e-4) {
    filter.frequency.exponentialRampToValueAtTime(f1, t1);
  }
  filter.Q.setValueAtTime(opts.q ?? 1.2, t0);

  const env = ctx.createGain();
  const peak = Math.max(0.0003, opts.gain);
  const floor = Math.min(peak * 0.25, 0.00015);
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(peak, tAttack);
  env.gain.exponentialRampToValueAtTime(floor, tTailStart);
  env.gain.linearRampToValueAtTime(0, tZero);

  if (opts.drive !== undefined && opts.drive > 1) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = createSoftClipCurve(opts.drive);
    shaper.oversample = '2x';
    src.connect(filter);
    filter.connect(shaper);
    shaper.connect(env);
  } else {
    src.connect(filter);
    filter.connect(env);
  }
  connectWithOptionalPan(ctx, env, out, opts.pan, t0);
  src.start(t0);
  src.stop(t1);
}

// Adds a 1.0–3.2 ms Hann/exponentially-windowed tactile contact transient through resonant bandpass + warm lowpass.
export function addContactTransient(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  opts: {
    readonly seed: number;
    readonly centerHz: number;
    readonly q?: number;
    readonly lowpassHz?: number;
    readonly gain: number;
    readonly start?: number;
    readonly duration?: number;
    readonly ringOut?: number;
    readonly pan?: number;
  },
): void {
  const t0 = Math.max(0, opts.start ?? 0);
  const burstDur = Math.max(0.001, Math.min(0.0032, opts.duration ?? 0.0018));
  const ringOut = Math.max(0.002, Math.min(0.006, opts.ringOut ?? 0.0035));
  const totalDur = burstDur + ringOut;
  const t1 = t0 + totalDur;
  const tZero = t1 - 0.0003;
  const tAttack = t0 + 0.00035;
  const tBurstEnd = t0 + burstDur;

  const src = ctx.createBufferSource();
  src.buffer = createContactImpulseBuffer(ctx, burstDur, totalDur, opts.seed);

  const bandpass = ctx.createBiquadFilter();
  bandpass.type = 'bandpass';
  bandpass.frequency.setValueAtTime(clampFrequency(opts.centerHz, 120, ctx.sampleRate), t0);
  bandpass.Q.setValueAtTime(Math.max(2.5, Math.min(5.0, opts.q ?? 3.5)), t0);

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  const lpHz = Math.min(3800, opts.lowpassHz ?? 3400);
  lowpass.frequency.setValueAtTime(clampFrequency(lpHz, 200, ctx.sampleRate), t0);
  lowpass.Q.setValueAtTime(0.707, t0);

  const env = ctx.createGain();
  const peak = Math.max(0.0005, opts.gain);
  const knee = Math.max(0.00015, peak * 0.22);
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(peak, tAttack);
  env.gain.exponentialRampToValueAtTime(knee, tBurstEnd);
  env.gain.linearRampToValueAtTime(0, tZero);

  src.connect(bandpass);
  bandpass.connect(lowpass);
  lowpass.connect(env);
  connectWithOptionalPan(ctx, env, out, opts.pan, t0);
  src.start(t0);
  src.stop(t1);
}

// Adds a 2-operator FM modal resonator with fast-decaying modulation index, sweeping lowpass filter, and two-stage zero-click percussion envelope.
export function addFmModalLayer(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  opts: {
    readonly carrierType?: 'sine' | 'triangle';
    readonly modType?: 'sine' | 'triangle';
    readonly fCarrier: number;
    readonly pitchSnapRatio?: number;
    readonly pitchSnapSec?: number;
    readonly modRatio: number;
    readonly modIndexHz: number;
    readonly modDecaySec?: number;
    readonly cutoff0: number;
    readonly cutoff1: number;
    readonly filterQ?: number;
    readonly drive?: number;
    readonly gain: number;
    readonly kneeRatio?: number;
    readonly attackSec?: number;
    readonly decay1Sec?: number;
    readonly start?: number;
    readonly duration: number;
    readonly pan?: number;
  },
): void {
  const t0 = Math.max(0, opts.start ?? 0);
  const duration = Math.max(0.008, opts.duration);
  const t1 = t0 + duration;
  const guardSec = Math.min(0.0005, duration * 0.05);
  const tZero = t1 - guardSec;
  const activeSpan = tZero - t0;

  const attack = Math.max(0.0008, Math.min(activeSpan * 0.2, opts.attackSec ?? 0.0014));
  const tAttack = t0 + attack;
  const tailLinear = Math.max(0.0012, Math.min(0.003, activeSpan * 0.18));
  const tTailStart = tZero - tailLinear;
  const bodySpan = tTailStart - tAttack;
  const decay1 = Math.max(0.001, Math.min(bodySpan * 0.55, opts.decay1Sec ?? 0.014));
  const tKnee = tAttack + decay1;

  const carrierOsc = ctx.createOscillator();
  carrierOsc.type = opts.carrierType ?? 'sine';
  const fBase = clampFrequency(opts.fCarrier, 20, ctx.sampleRate);
  if (opts.pitchSnapRatio !== undefined && Math.abs(opts.pitchSnapRatio - 1) > 1e-4) {
    const snapRatio = Math.max(0.93, Math.min(1.08, opts.pitchSnapRatio));
    const snapDur = Math.max(
      0.0012,
      Math.min(0.004, Math.min(activeSpan * 0.25, opts.pitchSnapSec ?? 0.003)),
    );
    carrierOsc.frequency.setValueAtTime(clampFrequency(fBase * snapRatio, 20, ctx.sampleRate), t0);
    carrierOsc.frequency.exponentialRampToValueAtTime(fBase, t0 + snapDur);
  } else {
    carrierOsc.frequency.setValueAtTime(fBase, t0);
  }

  let modOsc: OscillatorNodeLike | null = null;
  if (opts.modIndexHz > 0) {
    modOsc = ctx.createOscillator();
    modOsc.type = opts.modType ?? 'sine';
    const fMod = clampFrequency(fBase * Math.max(0.25, opts.modRatio), 20, ctx.sampleRate);
    modOsc.frequency.setValueAtTime(fMod, t0);

    const modGain = ctx.createGain();
    const maxModSpan = Math.max(0.003, activeSpan);
    const modDecay = Math.max(0.003, Math.min(maxModSpan * 0.78, opts.modDecaySec ?? 0.015));
    const tModExp = t0 + modDecay;
    const tModZero = Math.min(
      tZero,
      tModExp + Math.max(0.0008, Math.min(0.003, maxModSpan - modDecay)),
    );
    modGain.gain.setValueAtTime(opts.modIndexHz, t0);
    modGain.gain.exponentialRampToValueAtTime(Math.max(0.01, opts.modIndexHz * 0.008), tModExp);
    modGain.gain.linearRampToValueAtTime(0, tModZero);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
  }

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  const c0 = clampFrequency(opts.cutoff0, 60, ctx.sampleRate);
  const c1 = clampFrequency(opts.cutoff1, 60, ctx.sampleRate);
  lowpass.frequency.setValueAtTime(c0, t0);
  if (Math.abs(c1 - c0) > 1e-4) {
    lowpass.frequency.exponentialRampToValueAtTime(c1, tZero);
  }
  lowpass.Q.setValueAtTime(Math.max(0.5, Math.min(4.0, opts.filterQ ?? 0.85)), t0);

  const ampEnv = ctx.createGain();
  const peak = Math.max(0.0005, opts.gain);
  const knee = Math.max(0.0002, peak * Math.max(0.1, Math.min(0.85, opts.kneeRatio ?? 0.38)));
  const floor = Math.min(knee * 0.45, 0.00015);
  ampEnv.gain.setValueAtTime(0, t0);
  ampEnv.gain.linearRampToValueAtTime(peak, tAttack);
  ampEnv.gain.exponentialRampToValueAtTime(knee, tKnee);
  ampEnv.gain.exponentialRampToValueAtTime(floor, tTailStart);
  ampEnv.gain.linearRampToValueAtTime(0, tZero);

  carrierOsc.connect(lowpass);
  if (opts.drive !== undefined && opts.drive > 1) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = createSoftClipCurve(opts.drive);
    shaper.oversample = '2x';
    lowpass.connect(shaper);
    shaper.connect(ampEnv);
  } else {
    lowpass.connect(ampEnv);
  }
  connectWithOptionalPan(ctx, ampEnv, out, opts.pan, t0);

  if (modOsc !== null) {
    modOsc.start(t0);
    modOsc.stop(t1);
  }
  carrierOsc.start(t0);
  carrierOsc.stop(t1);
}

// Renders a procedural recipe into an immutable mono or stereo AudioBuffer via OfflineAudioContext.
export async function renderOfflineRecipe(
  factory: OfflineContextFactory,
  durationSec: number,
  build: (ctx: OfflineContextLike, out: AudioNodeLike) => void,
  channels: 1 | 2 = 1,
  sampleRate = SYNTH_SAMPLE_RATE,
): Promise<AudioBufferLike> {
  const frames = Math.max(1, Math.ceil(durationSec * sampleRate));
  const ctx = factory(channels, frames, sampleRate);
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.92, 0);
  master.connect(ctx.destination);
  build(ctx, master);
  return ctx.startRendering();
}
