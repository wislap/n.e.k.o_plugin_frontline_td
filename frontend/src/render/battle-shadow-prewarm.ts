// r187 skips ShadowNode.updateBefore during compileAsync. Warm the real
// shadow material with the source mesh so any vertex displacement, instancing
// and alpha clipping match the first live cascade draw.
import * as THREE from 'three';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type { PassNode, WebGPURenderer } from 'three/webgpu';
import { getRenderPipeline } from './composer-ref';
import { drawWithIdlePassContext } from './stage-renderer-lifecycle';
import { readCsmShadowNodes } from './three-r187-internals';

function drawCaster(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  caster: THREE.Object3D,
  csm: CSMShadowNode,
): void {
  const previousTarget = renderer.getRenderTarget();
  const face = renderer.getActiveCubeFace();
  const mip = renderer.getActiveMipmapLevel();
  const previousMrt = renderer.getMRT();
  const previousDraw = renderer.getRenderObjectFunction();
  const { overrideMaterial } = scene;
  const { frustumCulled } = caster;
  try {
    caster.frustumCulled = false;
    renderer.setMRT(null);
    renderer.setRenderObjectFunction((object, ...args) => {
      if (object === caster) renderer.renderObject(object, ...args);
    });
    for (const node of readCsmShadowNodes(csm)) {
      const { map, camera } = node.shadow;
      if (!map) continue;
      scene.overrideMaterial = node.getShadowMaterial();
      renderer.setRenderTarget(map);
      renderer.render(scene, camera);
    }
  } finally {
    caster.frustumCulled = frustumCulled;
    scene.overrideMaterial = overrideMaterial;
    renderer.setRenderObjectFunction(previousDraw);
    renderer.setRenderTarget(previousTarget, face, mip);
    renderer.setMRT(previousMrt);
  }
}

function nextFrame(signal?: AbortSignal): Promise<void> {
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

export async function prewarmBattleShadows(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  pass: PassNode,
  cancelled: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  const casters: THREE.Object3D[] = [];
  const suns: THREE.DirectionalLight[] = [];
  scene.traverseVisible((object) => {
    if (!object.castShadow) return;
    if (object instanceof THREE.Mesh) casters.push(object);
    if (object instanceof THREE.DirectionalLight) suns.push(object);
  });

  // Spend at most one caster per frame. The active light always redraws
  // the complete map when the battle becomes visible.
  for (const sun of suns) {
    const csm = sun.shadow.shadowNode;
    if (!(csm instanceof CSMShadowNode) || csm.lights.length === 0) continue;
    for (const caster of casters) {
      await nextFrame(signal);
      if (
        cancelled() ||
        getRenderPipeline(renderer)?.scenePass !== pass ||
        sun.shadow.shadowNode !== csm
      ) {
        return;
      }
      const drawn = drawWithIdlePassContext(renderer, pass, () => {
        drawCaster(renderer, scene, caster, csm);
      });
      if (!drawn) return;
    }
  }
}
