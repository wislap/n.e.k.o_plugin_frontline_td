// Stable scene inputs for one renderer and GTAO layout. Output changes
// must keep these pass identities, textures, uniforms and warmup state.
import * as THREE from 'three';
import { builtinAOContext, context, mrt, normalView, pass, uniform } from 'three/tsl';
import type { MRTNode, Node, WebGPURenderer } from 'three/webgpu';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { getBaseRendererContextNode } from '../stage-renderer';
import type { SceneCameras } from '../composer-ref';
import { buildAoAndCreaseNode, buildFilteredAoNode } from './post-grade-and-crease';
import type { PostLighting } from './post-config';
import { VISUAL } from './visual';

// RenderContexts keys on MRT identity in r187. Reuse this fixed output
// layout across GTAO rebuilds, even though the pass and targets change.
const normalMrtByRenderer = new WeakMap<WebGPURenderer, MRTNode>();

function getNormalMrt(renderer: WebGPURenderer): MRTNode {
  let layout = normalMrtByRenderer.get(renderer);
  if (layout === undefined) {
    layout = mrt({ output: normalView });
    normalMrtByRenderer.set(renderer, layout);
  }
  return layout;
}

function readCameraNearFar(camera: THREE.Camera): { near: number; far: number; isOrtho: number } {
  const isOrtho = camera instanceof THREE.OrthographicCamera ? 1 : 0;
  const near = 'near' in camera && typeof camera.near === 'number' ? camera.near : 0.1;
  const far = 'far' in camera && typeof camera.far === 'number' ? camera.far : 500;
  return { near, far, isOrtho };
}

export function createScenePasses(
  renderer: WebGPURenderer,
  initialScene: THREE.Scene,
  cameras: SceneCameras,
  gtaoEnabled: boolean,
) {
  const { post } = VISUAL;
  const initialCamera = cameras.persp;
  const initialCamInfo = readCameraNearFar(initialCamera);
  const sizeScratch = new THREE.Vector2();
  renderer.getDrawingBufferSize(sizeScratch);

  const uInvResolution = uniform(
    new THREE.Vector2(1 / Math.max(1, sizeScratch.x), 1 / Math.max(1, sizeScratch.y)),
  );
  const uInvAoResolution = uniform(
    new THREE.Vector2(2 / Math.max(1, sizeScratch.x), 2 / Math.max(1, sizeScratch.y)),
  );
  const uCamNear = uniform(initialCamInfo.near);
  const uCamFar = uniform(initialCamInfo.far);
  const uIsOrtho = uniform(initialCamInfo.isOrtho);
  // syncFrameState applies the live settings before the first draw and
  // every subsequent draw, including changes that do not replace this bundle.
  const uAoBlend = uniform(0);
  const uCreaseBlend = uniform(0);
  const uContactShadowBlend = uniform(0);
  const [sx, sy, sz] = VISUAL.lighting.sunDir;
  const worldSunDir = new THREE.Vector3(sx, sy, sz).normalize();
  const scratchViewSunDir = new THREE.Vector3();
  const uViewSunDir = uniform(
    scratchViewSunDir.copy(worldSunDir).transformDirection(initialCamera.matrixWorldInverse),
  );
  const uProjMatrix = uniform(initialCamera.projectionMatrix.clone());
  const uInvProjMatrix = uniform(initialCamera.projectionMatrixInverse.clone());
  const state = { aoActive: false, aoWarmed: false };

  const scenePass = pass(initialScene, initialCamera);
  const sceneDepth = scenePass.getTextureNode('depth');

  let prePass: ReturnType<typeof pass> | null = null;
  let aoPass: ReturnType<typeof ao> | null = null;
  let filteredAoNode: Node<'float'> | null = null;
  if (gtaoEnabled) {
    // Half-res opaque normal+depth pre-pass for true-normal GTAO without lighting/transparent overhead.
    const normalPre = pass(initialScene, initialCamera, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    normalPre.setResolutionScale(0.5);
    normalPre.transparent = false;
    normalPre.setMRT(getNormalMrt(renderer));
    // Override inherited scenePass builtinAOContext so the pre-pass never samples its own depth,
    // and tag ftdNormalPre so FtdStandardNodeMaterial skips color/fog evaluation.
    normalPre.contextNode = context({
      getAO: (inputNode: Node | null) => inputNode,
      ftdNormalPre: true,
    });
    const origPreUpdate = normalPre.updateBefore.bind(normalPre);
    normalPre.updateBefore = (frame) => {
      if (!state.aoActive) return undefined;
      // Live normals run inside the color pass. PassNode keys its context
      // on the parent identity, so inheriting builtinAOContext here would
      // discard every material graph compiled for this pass during deploy.
      const parent = renderer.contextNode;
      renderer.contextNode = getBaseRendererContextNode(renderer) ?? parent;
      try {
        return origPreUpdate(frame);
      } finally {
        renderer.contextNode = parent;
      }
    };
    prePass = normalPre;

    const preNormal = normalPre.getTextureNode('output');
    const preDepth = normalPre.getTextureNode('depth');
    const gtao = ao(preDepth, preNormal, cameras.persp);
    gtao.resolutionScale = 0.5;
    gtao.radius.value = post.aoRadius;
    gtao.thickness.value = 2.2;
    gtao.scale.value = post.aoIntensity;
    gtao.samples.value = 12;
    gtao.useTemporalFiltering = false;
    // r187 GTAONode.setup rebuilds its private quad material for every
    // consumer (including tactical prewarm). Its inputs belong to this pass,
    // independent of the mesh reading the result. Keep updateBefore live.
    const setupAo = gtao.setup.bind(gtao);
    let aoOutput: ReturnType<typeof setupAo>;
    gtao.setup = (builder) => (aoOutput ??= setupAo(builder));
    const origAoUpdate = gtao.updateBefore.bind(gtao);
    gtao.updateBefore = (frame) => {
      if (!state.aoActive && state.aoWarmed) return undefined;
      state.aoWarmed = true;
      return origAoUpdate(frame);
    };
    aoPass = gtao;

    const filteredAo = buildFilteredAoNode({
      aoTexNode: gtao.getTextureNode(),
      depthTexNode: preDepth,
      uInvAoResolution,
      uCamNear,
      uCamFar,
      uIsOrtho,
      uAoBlend,
    });
    filteredAoNode = filteredAo;
    // Indirect-only AO: PhysicalLightingModel applies ambientOcclusion solely to IBL/GI,
    // leaving direct sunlit surfaces 100% clean.
    scenePass.contextNode = builtinAOContext(filteredAo);
  }

  const sceneColor = scenePass.getTextureNode('output');
  const aoAndCreaseNode = buildAoAndCreaseNode({
    sceneColor,
    sceneDepth,
    uInvResolution,
    uCamNear,
    uCamFar,
    uIsOrtho,
    uCreaseBlend,
    uContactShadowBlend,
    uViewSunDir,
    uProjMatrix,
    uInvProjMatrix,
  });

  const syncCameraUniforms = (camera: THREE.Camera): void => {
    const info = readCameraNearFar(camera);
    uCamNear.value = info.near;
    uCamFar.value = info.far;
    uIsOrtho.value = info.isOrtho;
    uProjMatrix.value.copy(camera.projectionMatrix);
    uInvProjMatrix.value.copy(camera.projectionMatrixInverse);
    scratchViewSunDir.copy(worldSunDir).transformDirection(camera.matrixWorldInverse).normalize();
    uViewSunDir.value.copy(scratchViewSunDir);
  };

  // Color first: the Hub compiles against this pass. Even AO-only diagnostic
  // output preserves both warmup targets.
  const targets = prePass === null ? [scenePass] : [scenePass, prePass];
  return {
    scenePass,
    targets,
    inputs: { sceneColor, aoAndCreaseNode, filteredAoNode, uInvResolution },
    setCamera: (camera: THREE.Camera) => {
      scenePass.camera = camera;
      if (prePass !== null) {
        prePass.camera = camera;
      }
      syncCameraUniforms(camera);
    },
    setScene(nextScene: THREE.Scene) {
      if (scenePass.scene !== nextScene) {
        scenePass.scene = nextScene;
      }
      if (prePass !== null && prePass.scene !== nextScene) {
        prePass.scene = nextScene;
      }
    },
    syncFrameState(blend: number, hubActive: boolean, lighting: PostLighting) {
      renderer.getDrawingBufferSize(sizeScratch);
      const invW = 1 / Math.max(1, sizeScratch.x);
      const invH = 1 / Math.max(1, sizeScratch.y);
      if (
        Math.abs(uInvResolution.value.x - invW) > 1e-7 ||
        Math.abs(uInvResolution.value.y - invH) > 1e-7
      ) {
        uInvResolution.value.set(invW, invH);
        uInvAoResolution.value.set(invW * 2, invH * 2);
      }
      syncCameraUniforms(scenePass.camera);
      // Disable GTAO in the dark Orbital Bridge Hub (Decision 6A): Hub lighting is
      // studio-baked + directional, and disabling GTAO eliminates facial darkening
      // on VRM avatars while skipping the half-res normal/depth AO passes on every Hub frame.
      const aoActive = gtaoEnabled && !hubActive && blend < 1;
      state.aoActive = aoActive;
      const targetBlend = aoActive ? 1 - blend : 0;
      if (Math.abs(uAoBlend.value - targetBlend) > 1e-4) {
        uAoBlend.value = targetBlend;
      }
      const targetContact =
        lighting.contactShadows && !hubActive && uIsOrtho.value < 0.5 ? 1 - blend : 0;
      if (Math.abs(uContactShadowBlend.value - targetContact) > 1e-4) {
        uContactShadowBlend.value = targetContact;
      }
      const targetCrease = lighting.crease && !hubActive ? 1 : 0;
      if (uCreaseBlend.value !== targetCrease) {
        uCreaseBlend.value = targetCrease;
      }
    },
    dispose() {
      aoPass?.dispose();
      prePass?.dispose();
      scenePass.dispose();
    },
  };
}
