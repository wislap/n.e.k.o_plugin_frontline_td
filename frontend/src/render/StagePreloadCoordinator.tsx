// Boot owns the visible hub pass. Only after the overlay exits can optional
// hidden War Table work use the same renderer queue.
import { useEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { useHubStageStore } from '../client/hub-stage-store';
import { areBootAssetsReady, canPrewarmAfterBoot, usePreloadStore } from '../client/preload-store';
import { getSceneCameras } from './composer-ref';
import { waitForSceneFrame } from './scene';
import { isHubIdle, prewarmHubSceneAsync } from './hub/hub-prewarm';
import { getRendererBackendKind, isRendererContextLost } from './stage-renderer';
import { isSoftwareRenderer } from './theme/index';

export function StagePreloadCoordinator({ contextLost }: { readonly contextLost: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const software = useMemo(() => isSoftwareRenderer(gl), [gl]);
  const sessionId = usePreloadStore((s) => s.sessionId);
  const needsShaders = usePreloadStore(
    (s) =>
      s.phase === 'loading' &&
      areBootAssetsReady(s.tasks) &&
      s.tasks['hub_shaders']?.status === 'active',
  );
  const settled = usePreloadStore(canPrewarmAfterBoot);
  const idle = useHubStageStore(isHubIdle);
  const warmedSession = useRef<number | null>(null);

  useEffect(() => {
    if (contextLost || !needsShaders) return;
    const preload = usePreloadStore.getState();
    if (software || getRendererBackendKind(gl) === 'webgl-fallback') {
      preload.completeTask('hub_shaders', false, sessionId);
      return;
    }
    const abort = new AbortController();
    preload.setTaskProgress('hub_shaders', 0.25, sessionId);
    const finish = (degraded: boolean): void => {
      if (!abort.signal.aborted) preload.completeTask('hub_shaders', degraded, sessionId);
    };
    void prewarmHubSceneAsync(gl, scene, getSceneCameras(gl).persp, {
      software,
      includeHiddenWarTable: false,
      signal: abort.signal,
    }).then(
      (compiled) => {
        finish(!compiled);
      },
      () => {
        finish(true);
      },
    );
    return () => {
      abort.abort();
    };
  }, [contextLost, gl, needsShaders, scene, sessionId, software]);

  useEffect(() => {
    if (
      contextLost ||
      software ||
      !settled ||
      !idle ||
      warmedSession.current === sessionId ||
      getRendererBackendKind(gl) !== 'webgpu'
    )
      return;
    const abort = new AbortController();
    const cancelled = (): boolean =>
      abort.signal.aborted || !isHubIdle() || isRendererContextLost(gl);
    const warm = async (): Promise<void> => {
      if (cancelled()) return;
      // PMREMGenerator.fromScene compiles synchronously. Leave the cached sky
      // to SceneLighting when the detached battle scene mounts.
      const compiled = await prewarmHubSceneAsync(gl, scene, getSceneCameras(gl).persp, {
        software,
        includeHiddenWarTable: true,
        signal: abort.signal,
      });
      if (compiled && !cancelled()) warmedSession.current = sessionId;
    };
    // The player can enter the bridge and select a different sector before
    // a wall-clock timer fires. Yield one frame after the boot gate opens.
    void waitForSceneFrame(abort.signal)
      .then(warm)
      .catch(() => undefined);
    return () => {
      abort.abort();
    };
  }, [contextLost, gl, idle, scene, sessionId, settled, software]);

  return null;
}
