// One preparation and mount sequence per BattleSceneContent (keyed by match).
// Keep the final layer commit, hidden seed frames and warmup in the same owner.
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useThree } from '@react-three/fiber';
import { isCaptureMode } from '../client/capture-mode';
import { useHubStageStore } from '../client/hub-stage-store';
import { prepareBattleDetails } from './micro-detail-atlas';
import { scheduleTacticalPrewarm } from './battle-prewarm';
import { isDeployingMatch, mountBattleLayers, startBattlePrewarm } from './deploy-prewarm';
import {
  prepareSceneLayers,
  SCENE_ORDER,
  type PreparedSceneLayer,
  type SceneContext,
  type SceneLayerDef,
} from './scene';
import { isSoftwareRenderer } from './theme/index';

interface BattleLayerOptions {
  readonly layers: readonly SceneLayerDef[];
  readonly ctx: SceneContext;
  readonly snapshotReady: boolean;
  readonly matchKey: number;
  readonly visible: boolean;
  readonly contextLost: boolean;
}

export function useBattleLayers({
  layers,
  ctx,
  snapshotReady,
  matchKey,
  visible,
  contextLost,
}: BattleLayerOptions): readonly PreparedSceneLayer[] | null {
  const gl = useThree((s) => s.gl);
  const mountedScene = useThree((s) => s.scene);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const grid = ctx.map.grid;
  const [preparedLayers, setPreparedLayers] = useState<readonly PreparedSceneLayer[] | null>(null);
  useEffect(() => {
    if (!snapshotReady || contextLost || preparedLayers !== null) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Page-owned detail maps can finish after a cancellation. Only the scene
    // for the current match may consume the results of either job.
    void Promise.all([
      prepareSceneLayers(layers, ctx, software, signal),
      prepareBattleDetails(),
    ]).then(
      ([resolved]) => {
        if (!signal.aborted) setPreparedLayers(resolved);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        setPreparedLayers(() => {
          throw error;
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, [snapshotReady, contextLost, preparedLayers, layers, ctx, software]);

  const deploying = useHubStageStore((stage) => isDeployingMatch(stage, matchKey));
  const inMatch = useHubStageStore(
    (stage) => stage.screen === 'match' && stage.transition.kind === 'idle',
  );
  const stagger = deploying && !visible && !software && !isCaptureMode();
  // The atlas and mesh bytes are ready now. Mount ground and entities
  // together, then overlays, then fog, preserving registry and draw order.
  const [limit, setLimit] = useState<number>(SCENE_ORDER.overlay);
  const mounted =
    stagger && preparedLayers !== null
      ? preparedLayers.filter((layer) => layer.order < limit)
      : preparedLayers;
  const allMounted = mounted?.length === layers.length;
  useEffect(() => {
    if (!stagger || !preparedLayers || allMounted || contextLost) return;
    const frame = requestAnimationFrame(() => {
      setLimit(limit === SCENE_ORDER.overlay ? SCENE_ORDER.fog : Infinity);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [stagger, preparedLayers, allMounted, contextLost, limit]);

  // One owner for readiness. During a hardware dive the two hidden seed frames
  // precede publication. A direct restart is already visible at mount time.
  useLayoutEffect(() => {
    if (!allMounted || contextLost) return;
    if (!stagger) return mountBattleLayers(gl, matchKey);
    return startBattlePrewarm({
      gl,
      scene: mountedScene,
      matchKey,
      width: grid.width,
      height: grid.height,
    });
  }, [stagger, allMounted, contextLost, gl, mountedScene, matchKey, grid.width, grid.height]);

  // Visible becomes true after the first battle draw. Keep this job alive
  // across touchdown so Tab can use the remaining flight time without gating it.
  const warmTactical = visible && (deploying || inMatch) && allMounted && !contextLost && !software;
  useEffect(() => {
    if (!warmTactical || isCaptureMode()) return;
    return scheduleTacticalPrewarm(gl, mountedScene);
  }, [warmTactical, gl, mountedScene]);
  return mounted;
}
