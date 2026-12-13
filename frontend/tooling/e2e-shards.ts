import { basename } from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

// Relative cost from Linux CI (12 workflows) and software UI measurements.
// Keep estimates coarse so new tests inherit their suite's weight automatically.
function estimate(test: TestCase): number {
  switch (basename(test.location.file)) {
    case 'camera-transition.spec.ts':
    case 'command-waypoints.spec.ts':
      return 50;
    case 'smoke.spec.ts':
      return 45;
    case 'resilience.spec.ts':
      return 32;
    case 'hub.spec.ts':
      return /^(War Table hierarchy|SaveManagerModal)/.test(test.title) ? 50 : 16;
    case 'hud-and-modes.spec.ts':
    case 'system-menu.spec.ts':
      return test.title.startsWith('Restart confirmation') ? 24 : 12;
    default:
      return 30;
  }
}

export default class E2eShards implements Reporter {
  static balanceShards(weights: readonly number[], total: number): number[] {
    const loads = Array<number>(total).fill(0);
    const assignments = new Array<number>(weights.length);
    const order = weights.map((weight, index) => ({ weight, index }));
    order.sort((a, b) => b.weight - a.weight);
    for (const { weight, index } of order) {
      const min = Math.min(...loads);
      const shard = loads.indexOf(min);
      loads[shard] = min + weight;
      assignments[index] = shard + 1;
    }
    return assignments;
  }

  preprocess({
    config,
    suite,
    testRun,
  }: Parameters<NonNullable<Reporter['preprocess']>>[0]): Promise<void> {
    const shard = config.shard;
    if (shard === null) return Promise.resolve();
    const tests = suite.allTests();
    // Preserve Playwright's group semantics if a suite requires serial execution.
    if (tests.some((test) => testRun.mode(test.parent) !== 'parallel')) return Promise.resolve();
    const assignments = E2eShards.balanceShards(tests.map(estimate), shard.total);
    testRun.skipSharding();
    tests.forEach((test, index) => {
      if (assignments[index] !== shard.current) testRun.exclude(test);
    });
    return Promise.resolve();
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const phases = result.steps.filter((step) => step.category === 'test.step');
    if (phases.length === 0) return;
    const durations = phases.map((step) => `${step.title} ${step.duration}ms`);
    console.log(`[timing] ${test.title} | ${durations.join(' | ')} | total ${result.duration}ms`);
  }
}
