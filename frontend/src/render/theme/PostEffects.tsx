// Postprocessing chain: N8AO + bloom + SMAA, parameterized by the render
// visual. N8AO and bloom are too expensive for software rasterizers
// (SwiftShader/llvmpipe), so they are skipped there.
//
// The look is calibrated without tone mapping: EffectComposer forces
// gl.toneMapping = NoToneMapping, so any renderer-level tone-mapping
// setting is dead — keep it that way.
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  EffectComposer,
  Bloom,
  BrightnessContrast,
  HueSaturation,
  SMAA,
} from '@react-three/postprocessing';
import { N8AOPostPass } from 'n8ao';
import type * as THREE from 'three';
import { isCaptureMode } from '../../client/capture-mode';
import { useUiStore } from '../../client/ui-store';
import { cameraTransitionState } from '../camera-transition';
import { getSceneCameras, resyncActiveSceneCamera, setEffectComposer } from '../composer-ref';
import { DeployPortalPass } from './deploy-portal-pass';
import { isSoftwareRenderer } from './software-gl';
import { VISUAL } from './visual';

function syncAoPassForTransition(pass: N8AOPostPass, baseIntensity: number, blend: number): void {
  const shouldEnable = blend < 1;
  if (pass.enabled !== shouldEnable) {
    pass.enabled = shouldEnable;
  }
  if (shouldEnable) {
    const target = baseIntensity * (1 - blend);
    if (Math.abs(pass.configuration.intensity - target) > 1e-4) {
      pass.configuration.intensity = target;
    }
  }
}

// Ambient occlusion as a plain <primitive> pass instead of the <N8AO>
// wrapper component: the wrapper registers its pass in the library's
// groupPasses set, which makes EffectComposer append a trailing CopyPass
// that only blits the finished frame to screen (~0.7 ms on iGPU).
function AoPass({
  camera,
  aoRadius,
  intensity,
}: {
  readonly camera: THREE.Camera;
  readonly aoRadius: number;
  readonly intensity: number;
}) {
  const scene = useThree((s) => s.scene);
  const pass = useMemo(() => {
    const p = new N8AOPostPass(scene, camera);
    const c = p.configuration;
    c.aoRadius = aoRadius;
    c.intensity = intensity;
    c.halfRes = true;
    c.depthAwareUpsampling = true;
    c.denoiseIterations = 1;
    p.setQualityMode('Medium');
    // RenderPass has already updated the directional shadow map for this frame;
    // suppress shadowMap.autoUpdate inside N8AO's renderTransparency() sub-renders
    // so Three.js does not render the shadow map a second time (and overwrite it
    // with the cannotReceiveAO subset).
    const origRender = p.render.bind(p);
    p.render = (...args: Parameters<N8AOPostPass['render']>) => {
      const [renderer] = args;
      const prevAutoUpdate = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      try {
        origRender(...args);
      } finally {
        renderer.shadowMap.autoUpdate = prevAutoUpdate;
      }
    };
    return p;
  }, [scene, camera, aoRadius, intensity]);
  useEffect(() => {
    return () => {
      pass.dispose();
    };
  }, [pass]);
  useFrame(() => {
    syncAoPassForTransition(pass, intensity, cameraTransitionState.blend);
  });
  return <primitive object={pass} />;
}

function DeployPortalPassBridge() {
  const pass = useMemo(() => new DeployPortalPass(), []);
  useEffect(() => {
    return () => {
      pass.dispose();
    };
  }, [pass]);
  return <primitive object={pass} />;
}

export function PostEffects() {
  const gl = useThree((s) => s.gl);
  const cameras = useMemo(() => getSceneCameras(gl), [gl]);
  const { post } = VISUAL;
  // Capture mode forces the full post chain on software rasterizers so
  // screenshot diffs cover every pass. Live interactive sessions skip
  // EffectComposer + SMAA completely on software rasterizers to avoid
  // starving 4-vCPU CI runners.
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl.getContext()), [gl]);
  useEffect(() => {
    if (software) {
      setEffectComposer(null);
    }
  }, [software]);
  // Debug-panel render-cost toggles (all on by default).
  const cost = useUiStore((s) => s.renderCost);
  // EffectComposer's pass-rebuild useLayoutEffect runs before this parent
  // useLayoutEffect and passes `cameras.persp` to new EffectPasses; resync
  // immediately so 2D tactical mode never falls back to the perspective camera.
  useLayoutEffect(() => {
    if (!software) {
      resyncActiveSceneCamera();
    }
  }, [software, cost.n8ao, cost.bloom, cost.smaa]);
  if (software) {
    return null;
  }
  return (
    <EffectComposer camera={cameras.persp} multisampling={0} ref={setEffectComposer}>
      {cost.n8ao ? (
        <AoPass camera={cameras.persp} aoRadius={post.aoRadius} intensity={post.aoIntensity} />
      ) : (
        <></>
      )}
      {cost.bloom ? (
        <Bloom
          intensity={post.bloomIntensity}
          luminanceThreshold={post.bloomThreshold}
          luminanceSmoothing={0.15}
          mipmapBlur
        />
      ) : (
        <></>
      )}
      <BrightnessContrast contrast={post.contrast - 1} />
      <HueSaturation saturation={post.saturation - 1} />
      {cost.smaa ? <SMAA /> : <></>}
      <DeployPortalPassBridge />
    </EffectComposer>
  );
}
