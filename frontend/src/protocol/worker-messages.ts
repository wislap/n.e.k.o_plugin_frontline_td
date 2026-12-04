// Worker boundary messages (ADR 0004). The Snapshot/CommandEnvelope payload
// shapes come from core so the client never imports the kernel.
import type { EntityHandle, Inspection, Snapshot, Tick } from '../core/index';

// ADR 0005: index 0 is paused; indices are multipliers of base speed.
export const SPEED_STEPS = [0, 1, 2, 3] as const;

export type MainToWorker =
  | { kind: 'start'; setup: unknown; sessionId: number }
  // Tear down the current sim and resolve a fresh setup in place — the
  // play-again path (M4) so the page never reloads.
  | { kind: 'restart'; setup: unknown; sessionId: number }
  | { kind: 'stop'; sessionId: number }
  | { kind: 'command'; command: { type: string; payload: unknown } }
  | { kind: 'set_speed'; index: number; speedSeq?: number }
  | { kind: 'toggle_pause'; speedSeq?: number }
  // Selects the entity the worker inspects; null clears the target.
  | { kind: 'inspect'; handle: EntityHandle | null };

interface SystemTiming {
  id: string;
  avgMs: number;
  calls: number;
}

export interface RuntimeStats {
  tick: Tick;
  speedIndex: number;
  paused: boolean;
  // Monotonic sequence number of the last speed/pause command applied by
  // the worker for this session (0 before any speed/pause command).
  ackedSpeedSeq?: number;
  // Ticks simulated in the last wall-clock second.
  tickRate: number;
  entityCount: number;
  systems: SystemTiming[];
  // Registered sim probes (stock/units/waves/…); feeds debug/eval telemetry.
  probes: Record<string, number>;
}

export type WorkerToMain =
  | { kind: 'snapshot'; sessionId: number; snapshot: Snapshot; inspection?: Inspection | null }
  | { kind: 'inspection'; sessionId: number; inspection: Inspection | null }
  | { kind: 'stats'; sessionId: number; stats: RuntimeStats }
  | { kind: 'error'; sessionId: number; message: string; launchFailed?: boolean };
