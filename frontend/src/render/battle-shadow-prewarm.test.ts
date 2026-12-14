import * as THREE from 'three';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { context, pass } from 'three/tsl';
import { WebGPURenderer, type NodeBuilder, type RenderPipeline } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prewarmBattleGroupAsync } from './battle-prewarm';
import { clearRenderPipelineIfMatch, setRenderPipeline } from './composer-ref';
import { disposeCsmShadowNode } from './three-r187-internals';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('detached cascade prewarm', () => {
  it.each(['active', 'cancel', 'replace', 'retire', 'throw'] as const)(
    'isolates shadow targets between frames (%s)',
    async (mode) => {
      const renderer = new WebGPURenderer({
        canvas: { width: 64, height: 64, style: {} } as unknown as HTMLCanvasElement,
      });
      vi.spyOn(renderer, 'hasInitialized').mockReturnValue(true);
      const compile = vi.spyOn(renderer, 'compileAsync').mockResolvedValue(undefined);
      const camera = new THREE.PerspectiveCamera();
      const scene = new THREE.Scene();
      const scenePass = pass(scene, camera);
      scenePass.contextNode = context({ battle: true });
      const pipeline = {
        scenePass,
        pipeline: {} as RenderPipeline,
        setCamera: vi.fn(),
        passCount: 1,
      };
      setRenderPipeline(pipeline, renderer);

      const sun = new THREE.DirectionalLight();
      sun.castShadow = true;
      const cascades = new CSMShadowNode(sun, { cascades: 2 });
      sun.shadow.shadowNode = cascades;
      cascades.setup({ camera, renderer } as unknown as NodeBuilder);
      const targets = cascades.lights.map((light) => {
        if (!light.shadow) throw new Error('missing cascade');
        light.shadow.map = new THREE.RenderTarget(16, 16);
        return light.shadow.map;
      });
      const caster = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
      caster.castShadow = true;
      const other = caster.clone();
      const hidden = caster.clone();
      hidden.visible = false;
      scene.add(sun, caster, other, hidden);

      const base = renderer.contextNode;
      const background = new THREE.Color('red');
      scene.background = background;
      const original = vi.fn();
      renderer.setRenderObjectFunction(original);
      const controller = new AbortController();
      let frames = 0;
      const draws: (THREE.RenderTarget | null)[] = [];
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames++;
        queueMicrotask(() => {
          if (mode === 'cancel') controller.abort();
          if (mode === 'replace') clearRenderPipelineIfMatch(pipeline, renderer);
          if (mode === 'retire') Reflect.deleteProperty(sun.shadow, 'shadowNode');
          callback(0);
        });
        return frames;
      });
      vi.spyOn(renderer, 'render').mockImplementation((world) => {
        expect(world).toBe(scene);
        expect(scene.overrideMaterial?.name).toBe('ShadowMaterial');
        expect(scene.background).toBe(background);
        expect(renderer.contextNode).not.toBe(base);
        expect(renderer.getRenderObjectFunction()).not.toBe(original);
        expect(hidden.visible).toBe(false);
        expect([caster, other].filter((m) => !m.frustumCulled)).toHaveLength(1);
        draws.push(renderer.getRenderTarget());
        if (mode === 'throw') throw new Error('shadow failure');
      });

      try {
        const prewarm = prewarmBattleGroupAsync(renderer, scene, camera, {
          software: false,
          signal: controller.signal,
        });
        if (mode === 'throw') await expect(prewarm).rejects.toThrow('shadow failure');
        else if (mode === 'cancel') await expect(prewarm).resolves.toBe('cancelled');
        else await prewarm;
        expect(compile).toHaveBeenCalledOnce();
        expect(frames).toBe(mode === 'active' ? 2 : 1);
        expect(draws).toEqual(
          mode === 'active' ? [...targets, ...targets] : mode === 'throw' ? [targets[0]] : [],
        );
        expect(renderer.contextNode).toBe(base);
        expect(renderer.getRenderTarget()).toBeNull();
        expect(renderer.getRenderObjectFunction()).toBe(original);
        expect(scene.background).toBe(background);
        expect(scene.overrideMaterial).toBeNull();
        expect(caster.frustumCulled && other.frustumCulled).toBe(true);
      } finally {
        clearRenderPipelineIfMatch(pipeline, renderer);
        for (const target of targets) target.dispose();
        disposeCsmShadowNode(cascades);
        scenePass.dispose();
        caster.material.dispose();
        caster.geometry.dispose();
      }
    },
  );
});
