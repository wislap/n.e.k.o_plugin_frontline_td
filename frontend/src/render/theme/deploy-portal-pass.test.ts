import * as THREE from 'three';
import { texture, vec4 } from 'three/tsl';
import type { NodeFrame, RenderTarget, TextureNode, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetStagePortalState, stagePortalState } from '../stage-transition-state';
import { deployPortal } from './deploy-portal-pass';

interface RttInspector {
  readonly isRTTNode: true;
  readonly renderTarget: RenderTarget;
  autoUpdate: boolean;
  textureNeedsUpdate: boolean;
  dispose: () => void;
}

describe('DeployPortalNode', () => {
  afterEach(() => {
    resetStagePortalState();
  });

  it('disposes both hubSnapshotRT and its owned convertToTexture RTTNode, and cleans idle state', () => {
    const computedInput = vec4(0.2, 0.4, 0.6, 1.0);
    const portal = deployPortal(computedInput);

    const internalTex = Reflect.get(portal, 'inputTexNode') as RttInspector;
    const hubRt = Reflect.get(portal, 'hubSnapshotRT') as RenderTarget;
    expect(internalTex.isRTTNode).toBe(true);
    // Idle construction must clear both autoUpdate and textureNeedsUpdate so cold
    // boot skips extra full-res RTT blits.
    expect(internalTex.autoUpdate).toBe(false);
    expect(internalTex.textureNeedsUpdate).toBe(false);

    // Simulate a previous active frame that grew both render targets.
    internalTex.renderTarget.setSize(1920, 1080);
    hubRt.setSize(1920, 1080);

    // Returning to idle must shrink both render targets back to 1x1.
    portal.syncBeforeRender();
    expect(internalTex.renderTarget.width).toBe(1);
    expect(internalTex.renderTarget.height).toBe(1);

    const fakeRenderer = {
      getDrawingBufferSize: (out: THREE.Vector2) => out.set(1920, 1080),
      copyTextureToTexture: vi.fn(),
    } as unknown as WebGPURenderer;
    portal.updateBefore({ renderer: fakeRenderer } as unknown as NodeFrame);
    expect(hubRt.width).toBe(1);
    expect(hubRt.height).toBe(1);

    const rttDisposeSpy = vi.spyOn(internalTex, 'dispose');
    const hubDisposeSpy = vi.spyOn(hubRt, 'dispose');
    portal.dispose();
    expect(rttDisposeSpy).toHaveBeenCalledTimes(1);
    expect(hubDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('captures hub snapshot on captureRequested and does not dispose an externally owned TextureNode', () => {
    const externalTex = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 16, 8);
    const externalNode: TextureNode = texture(externalTex);
    const externalDisposeSpy = vi.spyOn(externalNode, 'dispose');
    const portal = deployPortal(externalNode);

    stagePortalState.captureRequested = true;
    stagePortalState.originX = 0.25;
    stagePortalState.originY = 0.75;
    stagePortalState.timeSec = 1.5;

    const copyTextureToTexture = vi.fn();
    const fakeRenderer = {
      getDrawingBufferSize: (out: THREE.Vector2) => out.set(1280, 720),
      copyTextureToTexture,
    } as unknown as WebGPURenderer;

    portal.syncBeforeRender();
    portal.updateBefore({ renderer: fakeRenderer } as unknown as NodeFrame);

    expect(copyTextureToTexture).toHaveBeenCalledTimes(1);
    expect(stagePortalState.captured).toBe(true);
    expect(stagePortalState.captureRequested).toBe(false);

    const hubRt = Reflect.get(portal, 'hubSnapshotRT') as RenderTarget;
    expect(hubRt.width).toBe(16);
    expect(hubRt.height).toBe(8);

    portal.dispose();
    expect(externalDisposeSpy).not.toHaveBeenCalled();
    externalTex.dispose();
  });

  it('keeps uActive disabled when rebuilt mid-dive without a local snapshot (#23-A5)', () => {
    const externalTex = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 16, 8);
    const externalNode: TextureNode = texture(externalTex);
    const rebuiltPortal = deployPortal(externalNode);

    // Simulate PostEffects rebuild after midpoint while stagePortalState is still active.
    stagePortalState.captured = true;
    stagePortalState.active = true;
    stagePortalState.progress = 0.5;

    const fakeRenderer = {
      getDrawingBufferSize: (out: THREE.Vector2) => out.set(1280, 720),
      copyTextureToTexture: vi.fn(),
    } as unknown as WebGPURenderer;

    rebuiltPortal.syncBeforeRender();
    rebuiltPortal.updateBefore({ renderer: fakeRenderer } as unknown as NodeFrame);
    const uActive = Reflect.get(rebuiltPortal, 'uActive') as { value: number };
    expect(uActive.value).toBe(0);

    rebuiltPortal.dispose();
    externalTex.dispose();
  });
});
