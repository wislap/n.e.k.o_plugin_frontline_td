// Per-Simulation producer/consumer slot for mode-owned modules wired together
// in assaultModules(). Pairing happens eagerly during SimModule.install() so
// registration order does not matter, while reusing the same SimModule[] array
// in restoreSimulation() allocates fresh independent slots per Simulation.
export interface SharedSlot<T> {
  bindProducer(value: T): void;
  bindConsumer(): () => T;
}

export function createSharedSlot<T>(fallback: T): SharedSlot<T> {
  let waitingForConsumer: { value: T } | null = null;
  let waitingForProducer: { value: T } | null = null;
  return {
    bindProducer(value: T): void {
      if (waitingForProducer !== null) {
        waitingForProducer.value = value;
        waitingForProducer = null;
        return;
      }
      waitingForConsumer = { value };
    },
    bindConsumer(): () => T {
      if (waitingForConsumer !== null) {
        const slot = waitingForConsumer;
        waitingForConsumer = null;
        return () => slot.value;
      }
      const slot = { value: fallback };
      waitingForProducer = slot;
      return () => slot.value;
    },
  };
}
