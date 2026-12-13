// Scene layer registry (ADR 0062): features declare SceneLayerDef lists,
// app assembles them, GameCanvas maps the sorted list to components.
// The shell owns only cross-feature plumbing (lighting, background,
// camera, input, selection highlights, post). This module must not
// import features/*.
import type { ComponentType } from 'react';
import type { SimClient } from '../client/sim-client';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { CoverUniforms } from './cover-uniforms';
import type { FogUniforms } from './shaders';

// Shared read-only dependencies every scene layer may need. Width and
// height come from map.grid — callers never plumb them separately.
export interface SceneContext {
  readonly client: SimClient;
  readonly db: ContentDb;
  readonly map: ResolvedMap;
  readonly heights: ArrayLike<number>;
  // Hostility from the match relations (observer, faction) → bool.
  readonly isHostile: (observer: number, faction: number) => boolean;
  readonly fog: FogUniforms;
  readonly cover: CoverUniforms;
}

export interface SceneLayerProps {
  readonly ctx: SceneContext;
}

interface LayerIdentity {
  readonly id: string;
  readonly order: number;
}

export interface PreparedSceneLayer extends LayerIdentity {
  readonly Component: ComponentType<SceneLayerProps>;
}

// A layer may bind static match data before it mounts. Dynamic frame inputs
// still arrive through SceneLayerProps. Resolve in registration order.
export type SceneLayerDef =
  | PreparedSceneLayer
  | (LayerIdentity & {
      readonly prepare: (
        ctx: SceneContext,
        software: boolean,
        signal: AbortSignal,
      ) => Promise<ComponentType<SceneLayerProps>>;
    });

// Yield scene preparation until the next display frame or cancellation.
// The caller owns cancellation and rechecks its match before doing work.
export function waitForSceneFrame(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const frame = requestAnimationFrame(finish);
    signal?.addEventListener('abort', finish, { once: true });
    function finish() {
      cancelAnimationFrame(frame);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
  });
}

export function prepareSceneLayers(
  layers: readonly SceneLayerDef[],
  ctx: SceneContext,
  software: boolean,
  signal: AbortSignal,
): Promise<PreparedSceneLayer[]> {
  return Promise.all(
    layers.map(async (layer) => {
      if ('Component' in layer) return layer;
      const Component = await layer.prepare(ctx, software, signal);
      return { id: layer.id, order: layer.order, Component };
    }),
  );
}

// Named order segments (ADR 0062 §4). Transparent-layer draw order
// follows `order`; mount order across the whole sorted list must
// reproduce the pre-registry JSX order so three's id tie-breaks are
// unchanged.
export const SCENE_ORDER = {
  ground: 100,
  entities: 200,
  overlay: 300,
  fog: 400,
} as const;
