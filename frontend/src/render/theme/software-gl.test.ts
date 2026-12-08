import { describe, expect, it } from 'vitest';
import { getStageRenderCapabilities } from './software-gl';

describe('getStageRenderCapabilities', () => {
  const hwAdapter = { isFallbackAdapter: false, description: 'NVIDIA GeForce RTX 5060' };
  const swAdapter = { isFallbackAdapter: true, description: 'SwiftShader' };

  it('enables all visual passes and shader prewarm on hardware GPU in live mode', () => {
    expect(getStageRenderCapabilities(hwAdapter, false)).toEqual({
      softwareFallback: false,
      postEffects: true,
      bridgeReflections: true,
      bridgeEnvPmrem: true,
      highResShadows: true,
      vrmAvatar: true,
      meadowScatter: true,
      fastTransitions: false,
      shaderPrewarm: true,
    });
  });

  it('disables expensive passes on software rasterizer in live mode', () => {
    expect(getStageRenderCapabilities(swAdapter, false)).toEqual({
      softwareFallback: true,
      postEffects: false,
      bridgeReflections: false,
      bridgeEnvPmrem: false,
      highResShadows: false,
      vrmAvatar: false,
      meadowScatter: false,
      fastTransitions: true,
      shaderPrewarm: false,
    });
  });

  it('forces full visual pipeline under capture mode even on software rasterizer', () => {
    expect(getStageRenderCapabilities(swAdapter, true)).toEqual({
      softwareFallback: false,
      postEffects: true,
      bridgeReflections: true,
      bridgeEnvPmrem: true,
      highResShadows: true,
      vrmAvatar: true,
      meadowScatter: true,
      fastTransitions: true,
      shaderPrewarm: true,
    });
  });
});
