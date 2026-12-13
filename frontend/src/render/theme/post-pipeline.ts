// One owner per mounted renderer/camera pair. Only a GTAO change requires
// rebuilding both halves of the pipeline.
import type * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import {
  clearRenderPipelineIfMatch,
  setRenderPipeline,
  type SceneCameras,
  type StagePipelineHandle,
} from '../composer-ref';
import { schedulePassNodeDisposal } from '../stage-renderer';
import { createOutputPasses } from './output-passes';
import type { PostLayout, PostLighting } from './post-config';
import { createScenePasses } from './scene-passes';

interface ActivePipeline {
  readonly layout: PostLayout;
  readonly scene: ReturnType<typeof createScenePasses>;
  readonly output: ReturnType<typeof createOutputPasses>;
  readonly handle: StagePipelineHandle;
}

export function createPostPipeline(renderer: WebGPURenderer, cameras: SceneCameras) {
  let active: ActivePipeline | null = null;

  function retire(previous: ActivePipeline, releaseScene: boolean): void {
    // Scheduling marks supplied targets as unavailable to queued prewarms
    // immediately. Output-only changes must leave shared targets eligible.
    schedulePassNodeDisposal(renderer, releaseScene ? previous.scene.targets : [], () => {
      previous.output.dispose();
      if (releaseScene) previous.scene.dispose();
    });
  }

  function configure(world: THREE.Scene, layout: PostLayout): StagePipelineHandle {
    const previous = active;
    const reuse = previous !== null && previous.layout.gtao === layout.gtao;
    if (
      reuse &&
      previous.layout.bloom === layout.bloom &&
      previous.layout.output === layout.output
    ) {
      previous.scene.setScene(world);
      return previous.handle;
    }
    const scene = reuse ? previous.scene : createScenePasses(renderer, world, cameras, layout.gtao);
    scene.setScene(world);
    const output = createOutputPasses(renderer, scene.inputs, layout);
    const handle: StagePipelineHandle = {
      supportsDeployPortal: output.supportsDeployPortal,
      pipeline: output.pipeline,
      scenePass: scene.scenePass,
      // AO diagnostic output bypasses scene color but keeps it available for prewarm.
      passCount: (layout.output === 'ao' ? 0 : 1) + (layout.gtao ? 2 : 0) + output.passCount,
      setCamera: scene.setCamera,
      getPrewarmTargets: () => scene.targets,
    };
    active = { layout, scene, output, handle };
    setRenderPipeline(handle, renderer);
    if (previous !== null) retire(previous, !reuse);
    return handle;
  }

  function render(
    world: THREE.Scene,
    blend: number,
    hubActive: boolean,
    lighting: PostLighting,
  ): boolean {
    if (active === null) return false;
    active.scene.setScene(world);
    active.scene.syncFrameState(blend, hubActive, lighting);
    active.output.render(blend, hubActive);
    return true;
  }

  function dispose(): void {
    if (active === null) return;
    clearRenderPipelineIfMatch(active.handle, renderer);
    retire(active, true);
    active = null;
  }

  return { configure, render, dispose };
}
