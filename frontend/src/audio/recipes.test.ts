import { describe, expect, it } from 'vitest';
import { CUE_SPECS } from './director';
import { bakeSoundBank } from './recipes';
import { STEREO_CUES } from './recipes-ui';
import type {
  AudioBufferLike,
  AudioNodeLike,
  AudioParamLike,
  OfflineContextFactory,
  OfflineContextLike,
} from './synth-offline';
import type { AudioCueId } from './types';

interface ParamEvent {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

interface SimParam {
  readonly param: AudioParamLike;
  readonly events: ParamEvent[];
  readonly modInputs: SimNode[];
}

interface SimNode {
  readonly node: AudioNodeLike;
  render(length: number, sampleRate: number): [Float32Array, Float32Array];
}

interface RecordedOscillator {
  type: OscillatorType;
  readonly freqEvents: readonly ParamEvent[];
  start: number;
  stop: number;
}

interface RecordedFilter {
  type: BiquadFilterType;
  readonly freqEvents: readonly ParamEvent[];
}

interface RecordedRender {
  readonly channels: number;
  readonly sampleRate: number;
  readonly duration: number;
  readonly oscillators: readonly RecordedOscillator[];
  readonly filters: readonly RecordedFilter[];
  readonly freqParams: readonly (readonly ParamEvent[])[];
  readonly gainParams: readonly (readonly ParamEvent[])[];
  readonly panParams: readonly (readonly ParamEvent[])[];
  readonly startStops: readonly { readonly start: number; readonly stop: number }[];
  readonly noiseBuffers: readonly Float32Array[];
  readonly shaperCurves: readonly Float32Array[];
}

function evalParamCurve(
  simParam: SimParam,
  length: number,
  sampleRate: number,
  fallback: number,
): Float32Array {
  const out = new Float32Array(length);
  const events = simParam.events;
  if (events.length === 0) {
    out.fill(fallback);
  } else {
    let idx = 0;
    let curVal = events[0]?.value ?? fallback;
    let curTime = events[0]?.time ?? 0;
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      while (idx + 1 < events.length && t >= (events[idx + 1]?.time ?? 0)) {
        idx += 1;
        curVal = events[idx]?.value ?? curVal;
        curTime = events[idx]?.time ?? curTime;
      }
      const next = events[idx + 1];
      if (next === undefined || next.kind === 'set' || next.time <= curTime + 1e-9) {
        out[i] = curVal;
      } else {
        const u = Math.max(0, Math.min(1, (t - curTime) / (next.time - curTime)));
        if (next.kind === 'linear') {
          out[i] = curVal + (next.value - curVal) * u;
        } else {
          const safeV0 = Math.max(1e-7, curVal);
          const safeV1 = Math.max(1e-7, next.value);
          out[i] = safeV0 * Math.pow(safeV1 / safeV0, u);
        }
      }
    }
  }
  for (const modNode of simParam.modInputs) {
    const [modL] = modNode.render(length, sampleRate);
    for (let i = 0; i < length; i++) {
      out[i] = (out[i] ?? 0) + (modL[i] ?? 0);
    }
  }
  return out;
}

function sumInputs(
  inputs: readonly SimNode[],
  length: number,
  sampleRate: number,
): [Float32Array, Float32Array] {
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (const inp of inputs) {
    const [inL, inR] = inp.render(length, sampleRate);
    for (let i = 0; i < length; i++) {
      left[i] = (left[i] ?? 0) + (inL[i] ?? 0);
      right[i] = (right[i] ?? 0) + (inR[i] ?? 0);
    }
  }
  return [left, right];
}

function runBiquadChannel(
  input: Float32Array,
  type: BiquadFilterType,
  freqCurve: Float32Array,
  qCurve: Float32Array,
  sampleRate: number,
): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const maxHz = sampleRate * 0.48;
  for (let i = 0; i < input.length; i++) {
    const f = Math.max(20, Math.min(maxHz, freqCurve[i] ?? 1000));
    const qRaw = qCurve[i] ?? 1;
    const w0 = (2 * Math.PI * f) / sampleRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);

    let b0: number;
    let b1: number;
    let b2: number;
    let a0: number;
    let a1: number;
    let a2: number;

    if (type === 'lowpass') {
      const alpha = sinW0 / (2 * Math.pow(10, qRaw / 20));
      b1 = 1 - cosW0;
      b0 = b1 * 0.5;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    } else if (type === 'highpass') {
      const alpha = sinW0 / (2 * Math.pow(10, qRaw / 20));
      const onePlusCos = 1 + cosW0;
      b0 = onePlusCos * 0.5;
      b1 = -onePlusCos;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    } else {
      const alpha = sinW0 / (2 * Math.max(0.1, qRaw));
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    }

    const x0 = input[i] ?? 0;
    const y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    out[i] = y0;
  }
  return out;
}

function createSynthesizingOfflineFactory(records: RecordedRender[]): OfflineContextFactory {
  return (channels, length, sampleRate) => {
    const duration = length / sampleRate;
    const oscillators: RecordedOscillator[] = [];
    const filters: RecordedFilter[] = [];
    const freqParams: ParamEvent[][] = [];
    const gainParams: ParamEvent[][] = [];
    const panParams: ParamEvent[][] = [];
    const startStops: { start: number; stop: number }[] = [];
    const noiseBuffers: Float32Array[] = [];
    const shaperCurves: Float32Array[] = [];

    const nodeByRef = new Map<AudioNodeLike, SimNode>();
    const paramByRef = new Map<AudioParamLike, SimParam>();
    const inputsByNode = new Map<SimNode, SimNode[]>();
    const memoRender = new Map<SimNode, [Float32Array, Float32Array]>();

    const makeParam = (bucket?: ParamEvent[][]): SimParam => {
      const events: ParamEvent[] = [];
      bucket?.push(events);
      const param: AudioParamLike = {
        setValueAtTime: (value, startTime) => {
          events.push({ kind: 'set', value, time: startTime });
          return param;
        },
        linearRampToValueAtTime: (value, endTime) => {
          events.push({ kind: 'linear', value, time: endTime });
          return param;
        },
        exponentialRampToValueAtTime: (value, endTime) => {
          events.push({ kind: 'exp', value, time: endTime });
          return param;
        },
      };
      const simParam: SimParam = { param, events, modInputs: [] };
      paramByRef.set(param, simParam);
      return simParam;
    };

    const registerSimNode = (
      compute: (inputs: readonly SimNode[]) => [Float32Array, Float32Array],
    ): {
      simNode: SimNode;
      bind<T extends object>(extra: T): T & AudioNodeLike;
    } => {
      const inputs: SimNode[] = [];
      let boundRef: AudioNodeLike | null = null;
      const connect = (dest: AudioNodeLike | AudioParamLike): AudioNodeLike => {
        const selfSim = boundRef !== null ? nodeByRef.get(boundRef) : undefined;
        if ('connect' in dest) {
          const targetSim = nodeByRef.get(dest);
          if (targetSim !== undefined && selfSim !== undefined) {
            inputsByNode.get(targetSim)?.push(selfSim);
          }
          return dest;
        }
        const targetParam = paramByRef.get(dest);
        if (targetParam !== undefined && selfSim !== undefined) {
          targetParam.modInputs.push(selfSim);
        }
        return boundRef ?? destRegNode;
      };
      const simNode: SimNode = {
        node: { connect },
        render: () => {
          const cached = memoRender.get(simNode);
          if (cached !== undefined) return cached;
          const res = compute(inputs);
          memoRender.set(simNode, res);
          return res;
        },
      };
      inputsByNode.set(simNode, inputs);
      return {
        simNode,
        bind<T extends object>(extra: T): T & AudioNodeLike {
          const full = Object.assign(extra, { connect });
          boundRef = full;
          nodeByRef.set(full, simNode);
          return full;
        },
      };
    };

    const destReg = registerSimNode((inputs) => sumInputs(inputs, length, sampleRate));
    const destRegNode = destReg.bind({});

    const ctx: OfflineContextLike = {
      sampleRate,
      destination: destRegNode,
      createOscillator: () => {
        const freq = makeParam(freqParams);
        const recOsc: RecordedOscillator = {
          type: 'sine',
          freqEvents: freq.events,
          start: -1,
          stop: -1,
        };
        oscillators.push(recOsc);
        startStops.push(recOsc);
        const reg = registerSimNode(() => {
          const fCurve = evalParamCurve(freq, length, sampleRate, 440);
          const out = new Float32Array(length);
          let phase = 0;
          for (let i = 0; i < length; i++) {
            const t = i / sampleRate;
            if (t >= recOsc.start && t < recOsc.stop) {
              const f = fCurve[i] ?? 440;
              let sample: number;
              if (recOsc.type === 'sine') {
                sample = Math.sin(phase);
              } else if (recOsc.type === 'triangle') {
                sample = (2 / Math.PI) * Math.asin(Math.sin(phase));
              } else if (recOsc.type === 'sawtooth') {
                const u = phase / (2 * Math.PI);
                sample = 2 * (u - Math.floor(u + 0.5));
              } else {
                sample = Math.sin(phase) >= 0 ? 1 : -1;
              }
              out[i] = sample;
              phase += (2 * Math.PI * f) / sampleRate;
            }
          }
          return [out, out];
        });
        return reg.bind({
          get type() {
            return recOsc.type;
          },
          set type(val: OscillatorType) {
            recOsc.type = val;
          },
          frequency: freq.param,
          start: (when: number = 0) => {
            recOsc.start = when;
          },
          stop: (when: number = 0) => {
            recOsc.stop = when;
          },
        });
      },
      createGain: () => {
        const gParam = makeParam(gainParams);
        const reg = registerSimNode((inputs) => {
          const [inL, inR] = sumInputs(inputs, length, sampleRate);
          const gCurve = evalParamCurve(gParam, length, sampleRate, 1);
          const outL = new Float32Array(length);
          const outR = new Float32Array(length);
          for (let i = 0; i < length; i++) {
            const g = gCurve[i] ?? 1;
            outL[i] = (inL[i] ?? 0) * g;
            outR[i] = (inR[i] ?? 0) * g;
          }
          return [outL, outR];
        });
        return reg.bind({ gain: gParam.param });
      },
      createBiquadFilter: () => {
        const freq = makeParam(freqParams);
        const q = makeParam();
        const recFilter: RecordedFilter = { type: 'lowpass', freqEvents: freq.events };
        filters.push(recFilter);
        const reg = registerSimNode((inputs) => {
          const [inL, inR] = sumInputs(inputs, length, sampleRate);
          const fCurve = evalParamCurve(freq, length, sampleRate, 1000);
          const qCurve = evalParamCurve(q, length, sampleRate, 1);
          return [
            runBiquadChannel(inL, recFilter.type, fCurve, qCurve, sampleRate),
            runBiquadChannel(inR, recFilter.type, fCurve, qCurve, sampleRate),
          ];
        });
        return reg.bind({
          get type() {
            return recFilter.type;
          },
          set type(val: BiquadFilterType) {
            recFilter.type = val;
          },
          frequency: freq.param,
          Q: q.param,
        });
      },
      createBufferSource: () => {
        const span = { start: -1, stop: -1 };
        startStops.push(span);
        let assignedBuffer: AudioBufferLike | null = null;
        let loopEnabled = false;
        const reg = registerSimNode(() => {
          const out = new Float32Array(length);
          if (assignedBuffer !== null && assignedBuffer.length > 0) {
            const srcData = assignedBuffer.getChannelData(0);
            const startFrame = Math.max(0, Math.round(span.start * sampleRate));
            const stopFrame = Math.min(length, Math.round(span.stop * sampleRate));
            for (let i = startFrame; i < stopFrame; i++) {
              const offset = i - startFrame;
              if (loopEnabled) {
                out[i] = srcData[offset % srcData.length] ?? 0;
              } else if (offset < srcData.length) {
                out[i] = srcData[offset] ?? 0;
              }
            }
          }
          return [out, out];
        });
        return reg.bind({
          get buffer() {
            return assignedBuffer;
          },
          set buffer(val: AudioBufferLike | null) {
            assignedBuffer = val;
          },
          get loop() {
            return loopEnabled;
          },
          set loop(val: boolean) {
            loopEnabled = val;
          },
          start: (when: number = 0) => {
            span.start = when;
          },
          stop: (when: number = 0) => {
            span.stop = when;
          },
        });
      },
      createWaveShaper: () => {
        let currentCurve: Float32Array<ArrayBuffer> | null = null;
        const reg = registerSimNode((inputs) => {
          const [inL, inR] = sumInputs(inputs, length, sampleRate);
          if (currentCurve === null || currentCurve.length < 2) return [inL, inR];
          const curve = currentCurve;
          const shape = (src: Float32Array): Float32Array => {
            const dst = new Float32Array(src.length);
            const maxIdx = curve.length - 1;
            for (let i = 0; i < src.length; i++) {
              const x = Math.max(-1, Math.min(1, src[i] ?? 0));
              const pos = (x + 1) * 0.5 * maxIdx;
              const lo = Math.floor(pos);
              const hi = Math.min(maxIdx, lo + 1);
              const frac = pos - lo;
              dst[i] = (curve[lo] ?? 0) * (1 - frac) + (curve[hi] ?? 0) * frac;
            }
            return dst;
          };
          return [shape(inL), shape(inR)];
        });
        let currentOversample: OverSampleType = 'none';
        return reg.bind({
          get curve() {
            return currentCurve;
          },
          set curve(val: Float32Array<ArrayBuffer> | null) {
            currentCurve = val;
            if (val !== null) shaperCurves.push(val);
          },
          get oversample() {
            return currentOversample;
          },
          set oversample(val: OverSampleType) {
            currentOversample = val;
          },
        });
      },
      createStereoPanner: () => {
        const pParam = makeParam(panParams);
        const reg = registerSimNode((inputs) => {
          const [inL, inR] = sumInputs(inputs, length, sampleRate);
          const pCurve = evalParamCurve(pParam, length, sampleRate, 0);
          const outL = new Float32Array(length);
          const outR = new Float32Array(length);
          for (let i = 0; i < length; i++) {
            const mono = ((inL[i] ?? 0) + (inR[i] ?? 0)) * 0.5;
            const pan = Math.max(-1, Math.min(1, pCurve[i] ?? 0));
            const angle = (pan + 1) * 0.25 * Math.PI;
            outL[i] = mono * Math.cos(angle);
            outR[i] = mono * Math.sin(angle);
          }
          return [outL, outR];
        });
        return reg.bind({ pan: pParam.param });
      },
      createBuffer: (ch, len, sr) => {
        const chBuffers = Array.from({ length: Math.max(1, ch) }, () => new Float32Array(len));
        const first = chBuffers[0];
        if (first !== undefined) noiseBuffers.push(first);
        return {
          duration: len / sr,
          length: len,
          sampleRate: sr,
          numberOfChannels: ch,
          getChannelData: (c) => chBuffers[c] ?? chBuffers[0] ?? new Float32Array(len),
        };
      },
      startRendering: () => {
        const [outL, outR] = destReg.simNode.render(length, sampleRate);
        const chData = channels === 2 ? [outL, outR] : [outL];
        const rendered: AudioBufferLike = {
          duration,
          length,
          sampleRate,
          numberOfChannels: channels,
          getChannelData: (c) => chData[c] ?? outL,
        };
        records.push({
          channels,
          sampleRate,
          duration,
          oscillators,
          filters,
          freqParams,
          gainParams,
          panParams,
          startStops,
          noiseBuffers,
          shaperCurves,
        });
        return Promise.resolve(rendered);
      },
    };
    return ctx;
  };
}

function measureBufferStats(buf: AudioBufferLike) {
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
  let sumSq = 0;
  let monoSumSq = 0;
  let peak = 0;
  let maxStereoDiff = 0;
  for (let i = 0; i < buf.length; i++) {
    const l = ch0[i] ?? 0;
    const r = ch1[i] ?? 0;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    const diff = Math.abs(l - r);
    if (diff > maxStereoDiff) maxStereoDiff = diff;
    sumSq += (l * l + r * r) * 0.5;
    const m = (l + r) * 0.5;
    monoSumSq += m * m;
  }
  const tailSamples = Math.min(8, buf.length);
  let tailPeak = 0;
  for (let i = buf.length - tailSamples; i < buf.length; i++) {
    const m = Math.max(Math.abs(ch0[i] ?? 0), Math.abs(ch1[i] ?? 0));
    if (m > tailPeak) tailPeak = m;
  }
  // Energy-weighted zero-crossing rate in Hz as a deterministic tonal centroid proxy.
  let weightedCrossings = 0;
  let prevM = ((ch0[0] ?? 0) + (ch1[0] ?? 0)) * 0.5;
  for (let i = 1; i < buf.length; i++) {
    const m = ((ch0[i] ?? 0) + (ch1[i] ?? 0)) * 0.5;
    if ((prevM <= 0 && m > 0) || (prevM >= 0 && m < 0)) {
      weightedCrossings += 1;
    }
    prevM = m;
  }
  const zcrHz = (weightedCrossings * 0.5) / Math.max(1e-4, buf.duration);
  return {
    rms: Math.sqrt(sumSq / Math.max(1, buf.length)),
    monoRms: Math.sqrt(monoSumSq / Math.max(1, buf.length)),
    peak,
    tailPeak,
    maxStereoDiff,
    zcrHz,
  };
}

describe('bakeSoundBank', () => {
  it('bakes all 51 cues + loop with non-zero RMS, peak <= 0.98, anti-click tail <= 1e-3, stereo spread, and distinct tonal separation', async () => {
    const recordsA: RecordedRender[] = [];
    const bankA = await bakeSoundBank(createSynthesizingOfflineFactory(recordsA));
    const cueIds = Object.keys(CUE_SPECS) as AudioCueId[];
    expect(cueIds).toHaveLength(51);

    const uiBusCues = cueIds.filter((id) => CUE_SPECS[id].bus === 'ui');
    expect(uiBusCues).toHaveLength(24);

    const renderByCue = new Map<AudioCueId, RecordedRender[]>();
    const statsByCue = new Map<AudioCueId, ReturnType<typeof measureBufferStats>>();
    let cursor = 0;

    for (const id of cueIds) {
      const spec = CUE_SPECS[id];
      const buffers = bankA.cues.get(id);
      expect(buffers).toBeDefined();
      expect(buffers).toHaveLength(spec.variations);
      const expectedChannels = STEREO_CUES.has(id) ? 2 : 1;

      for (let v = 0; v < (buffers?.length ?? 0); v++) {
        const buf = buffers?.[v];
        expect(buf).toBeDefined();
        if (buf === undefined) continue;
        expect(buf.numberOfChannels).toBe(expectedChannels);
        const st = measureBufferStats(buf);
        if (v === 0) statsByCue.set(id, st);

        expect(st.rms, `${id}[${v}] RMS`).toBeGreaterThan(0.008);
        expect(st.peak, `${id}[${v}] peak`).toBeLessThanOrEqual(0.98);
        expect(st.tailPeak, `${id}[${v}] anti-click tail`).toBeLessThanOrEqual(1e-3);

        if (expectedChannels === 2) {
          expect(st.maxStereoDiff, `${id}[${v}] stereo spread`).toBeGreaterThan(0.015);
          expect(st.monoRms / st.rms, `${id}[${v}] mono compatibility`).toBeGreaterThan(0.65);
        }
      }
      renderByCue.set(id, recordsA.slice(cursor, cursor + spec.variations));
      cursor += spec.variations;
    }

    const loopBuf = bankA.loops.get('loop.capture_contested');
    expect(loopBuf).toBeDefined();
    expect(loopBuf?.duration).toBeCloseTo(1.6, 2);
    if (loopBuf !== undefined) {
      const loopStats = measureBufferStats(loopBuf);
      expect(loopStats.rms).toBeGreaterThan(0.01);
      expect(loopStats.peak).toBeLessThanOrEqual(0.98);
      expect(loopStats.tailPeak).toBeLessThanOrEqual(1e-3);
    }

    // Parameter & timeline invariants across every offline render.
    for (const rec of recordsA) {
      const nyquist = rec.sampleRate * 0.5;
      for (const span of rec.startStops) {
        expect(span.start).toBeGreaterThanOrEqual(0);
        expect(span.stop).toBeGreaterThan(span.start);
        expect(span.stop).toBeLessThanOrEqual(rec.duration + 1e-6);
      }
      for (const events of [...rec.freqParams, ...rec.gainParams, ...rec.panParams]) {
        let prevTime = 0;
        for (const ev of events) {
          expect(Number.isFinite(ev.value)).toBe(true);
          expect(Number.isFinite(ev.time)).toBe(true);
          expect(ev.time).toBeGreaterThanOrEqual(prevTime - 1e-9);
          expect(ev.time).toBeLessThanOrEqual(rec.duration + 1e-6);
          if (ev.kind === 'exp') expect(ev.value).toBeGreaterThan(0);
          prevTime = ev.time;
        }
      }
      for (const events of rec.freqParams) {
        for (const ev of events) {
          expect(ev.value).toBeGreaterThanOrEqual(20);
          expect(ev.value).toBeLessThan(nyquist);
        }
      }
      for (const events of rec.gainParams) {
        if (events.length > 1) {
          expect(events.at(-1)?.value).toBe(0);
        }
      }
    }

    // UI-bus acoustic guardrails across all 24 UI-bus cues (ui.*, hub.*, order.*, squad.*, build.*).
    for (const uiId of uiBusCues) {
      const specSec = CUE_SPECS[uiId].durationMs / 1000;
      for (const rec of renderByCue.get(uiId) ?? []) {
        expect(rec.duration).toBeCloseTo(specSec, 3);
        for (const osc of rec.oscillators) {
          expect(osc.type).not.toBe('sawtooth');
          const spanSec = osc.stop - osc.start;
          const freqs = osc.freqEvents.map((e) => e.value);
          if (spanSec >= 0.018) {
            expect(Math.max(...freqs) / Math.min(...freqs)).toBeLessThanOrEqual(1.12);
          } else {
            expect(Math.max(...freqs)).toBeLessThanOrEqual(450);
          }
        }
        for (const flt of rec.filters) {
          expect(flt.type).not.toBe('highpass');
          for (const ev of flt.freqEvents) {
            expect(ev.value).toBeLessThanOrEqual(3800);
          }
        }
      }
    }

    // Distinct tonal separation across semantic cue pairs.
    const zcr = (id: AudioCueId): number => statsByCue.get(id)?.zcrHz ?? 0;
    expect(zcr('ui.toggle_on')).toBeGreaterThan(zcr('ui.toggle_off') * 1.15);
    expect(zcr('order.move')).toBeGreaterThan(zcr('order.guard') * 1.35);
    expect(zcr('build.blueprint')).toBeGreaterThan(zcr('ui.draft_place') * 1.2);
    expect(zcr('ui.confirm')).toBeGreaterThan(zcr('ui.reject') * 1.6);
    expect(zcr('hub.unlock')).toBeGreaterThan(zcr('ui.confirm') * 1.12);
    expect(zcr('ui.resume')).toBeGreaterThan(zcr('ui.pause') * 1.15);

    // Deterministic noise across independent bakes.
    const recordsB: RecordedRender[] = [];
    await bakeSoundBank(createSynthesizingOfflineFactory(recordsB));
    expect(recordsB[0]?.noiseBuffers[0]).toEqual(recordsA[0]?.noiseBuffers[0]);
  });
});
