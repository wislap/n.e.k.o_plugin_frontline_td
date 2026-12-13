import * as THREE from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer, WGSLNodeBuilder, type Node } from 'three/webgpu';
import { output, vec4 } from 'three/tsl';
import { afterEach, describe, expect, it } from 'vitest';
import { SPECTATE_PITCH_DEG } from '../client/camera-math';
import { cameraTransitionState, writeCameraTransitionState } from './camera-transition';
import { createCoverUniforms, ftdCoverApply } from './cover-uniforms';
import { applyFtdFog, createFogUniforms, FtdStandardNodeMaterial } from './shaders';
import { getSceneCameras } from './composer-ref';

describe('getSceneCameras', () => {
  it('returns a stable { persp, ortho } pair per renderer key with YXZ rotation order', () => {
    const rendererA = {};
    const rendererB = {};

    const firstA = getSceneCameras(rendererA);
    const secondA = getSceneCameras(rendererA);
    expect(secondA).toBe(firstA);
    expect(firstA.persp).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(firstA.ortho).toBeInstanceOf(THREE.OrthographicCamera);
    expect(firstA.persp.rotation.order).toBe('YXZ');
    expect(firstA.ortho.rotation.order).toBe('YXZ');

    const firstB = getSceneCameras(rendererB);
    expect(firstB).not.toBe(firstA);
    expect(firstB.persp).not.toBe(firstA.persp);
    expect(firstB.ortho).not.toBe(firstA.ortho);
    expect(firstB.persp.rotation.order).toBe('YXZ');
    expect(firstB.ortho.rotation.order).toBe('YXZ');
  });
});

describe('writeCameraTransitionState', () => {
  afterEach(() => {
    writeCameraTransitionState(0, 0, SPECTATE_PITCH_DEG);
  });

  it('updates cameraTransitionState fields in place', () => {
    const stateRef = cameraTransitionState;
    writeCameraTransitionState(0.65, 14.5, 76);

    expect(cameraTransitionState).toBe(stateRef);
    expect(cameraTransitionState.blend).toBe(0.65);
    expect(cameraTransitionState.extraDist).toBe(14.5);
    expect(cameraTransitionState.visualPitchDeg).toBe(76);
  });
});

describe('TSL fog & cover uniform foundations', () => {
  it('initializes FogUniforms with uFtdFogExtraDist = 0 and a non-null placeholder texture node', () => {
    const fog = createFogUniforms();
    expect(fog.uFtdFogExtraDist.value).toBe(0);
    expect(fog.uFtdFogHazeAmt.value).toBe(1);
    expect(fog.uFtdFogMap.value).toBeNull();
    expect(fog.uFtdFogMap.node.value).toBeInstanceOf(THREE.DataTexture);

    const liveTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    fog.uFtdFogMap.value = liveTex;
    expect(fog.uFtdFogMap.value).toBe(liveTex);
    expect(fog.uFtdFogMap.node.value).toBe(liveTex);

    fog.uFtdFogMap.value = null;
    expect(fog.uFtdFogMap.value).toBeNull();
    expect(fog.uFtdFogMap.node.value).toBeInstanceOf(THREE.DataTexture);
    liveTex.dispose();
  });

  it('initializes CoverUniforms with a non-null RedFormat placeholder and builds ftdCoverApply', () => {
    const cover = createCoverUniforms();
    expect(cover.uFtdCoverOn.value).toBe(0);
    expect(cover.uFtdCoverMap.value).toBeNull();
    expect(cover.uFtdCoverMap.node.value).toBeInstanceOf(THREE.DataTexture);

    const liveTex = new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat);
    cover.uFtdCoverMap.value = liveTex;
    expect(cover.uFtdCoverMap.node.value).toBe(liveTex);
    cover.uFtdCoverMap.value = null;
    expect(cover.uFtdCoverMap.node.value).toBeInstanceOf(THREE.DataTexture);

    const out = ftdCoverApply(output.rgb, vec4(0).xy, cover);
    expect(out).toBeDefined();
    liveTex.dispose();
  });

  it('applyFtdFog attaches outputNode and chains existing outputNode without overwriting', () => {
    const fog = createFogUniforms();
    const mat = new MeshBasicNodeMaterial();
    applyFtdFog(mat, fog);
    const firstOutput = mat.outputNode;
    expect(firstOutput).not.toBeNull();

    applyFtdFog(mat, fog);
    expect(mat.outputNode).not.toBe(firstOutput);
    mat.dispose();
  });

  it('applyFtdFog computes distance in fragment without vFtdFogDist varying and writes expMask alpha on opaque materials only', () => {
    const compileFogShader = (transparent: boolean) => {
      const fog = createFogUniforms();
      const mat = new MeshBasicNodeMaterial({ transparent, opacity: 0.5 });
      applyFtdFog(mat, fog, vec4(0.4, 0.5, 0.6, 0.42));

      const renderer = new WebGPURenderer({
        canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
      });
      Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
      Reflect.set(renderer, 'hasFeature', () => false);

      const geo = new THREE.PlaneGeometry(2, 2);
      const mesh = new THREE.Mesh(geo, mat);
      const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
        camera: THREE.Camera;
        scene: THREE.Scene;
        build(): void;
        readonly vertexShader: string;
        readonly fragmentShader: string;
      };
      builder.camera = new THREE.PerspectiveCamera();
      builder.scene = new THREE.Scene();
      builder.build();
      const result = { vertex: builder.vertexShader, fragment: builder.fragmentShader };
      geo.dispose();
      mat.dispose();
      return result;
    };

    const opaque = compileFogShader(false);
    const transp = compileFogShader(true);

    expect(opaque.vertex).not.toContain('vFtdFogDist');
    expect(transp.vertex).not.toContain('vFtdFogDist');
    expect(opaque.fragment).toContain('vFtdFoggedOut');
    // Opaque material writes fogged.w (expMask) into ScenePass alpha instead of base alpha 0.42.
    expect(opaque.fragment).toContain('vFtdFoggedOut.w');
    // Transparent material preserves base alpha instead of writing fogged.w.
    expect(transp.fragment).toContain('0.42');
    expect(transp.fragment).not.toContain('vFtdFoggedOut.w');
  });

  it('FtdStandardNodeMaterial stores preFogOutput and skipAutoInstanceColor cleanly', () => {
    const preFog = (lit: Node<'vec4'>) => lit;
    const mat = new FtdStandardNodeMaterial({
      preFogOutput: preFog,
      skipAutoInstanceColor: true,
    });
    expect(mat.preFogOutput).toBe(preFog);
    expect(mat.skipAutoInstanceColor).toBe(true);
    mat.dispose();
  });
});
