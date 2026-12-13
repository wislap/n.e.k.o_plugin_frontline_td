import { expect, it } from 'vitest';
import E2eShards from './e2e-shards.ts';

it('separates slow tests and fills the least loaded shard first', () => {
  expect(E2eShards.balanceShards([10, 40, 10, 30, 10], 2)).toEqual([2, 1, 1, 2, 2]);
});

it('keeps assignment deterministic for equal costs and uneven counts', () => {
  expect(E2eShards.balanceShards([12, 12, 12, 12, 12], 3)).toEqual([1, 2, 3, 1, 2]);
  expect(E2eShards.balanceShards([50, 10], 1)).toEqual([1, 1]);
});
