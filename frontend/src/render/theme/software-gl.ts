// Detects CPU software rasterizers (SwiftShader on headless Linux/Windows,
// Mesa llvmpipe/softpipe) and consolidates stage render capabilities so
// live interactive sessions gracefully skip expensive passes while
// capture mode (?capture=<preset>) still exercises every render pass.
import { isCaptureMode } from '../../client/capture-mode';
import { isSoftwareRendererBackend, type SoftwareRendererTarget } from '../stage-renderer';

export interface StageRenderCapabilities {
  readonly softwareFallback: boolean;
  readonly postEffects: boolean;
  readonly bridgeReflections: boolean;
  readonly bridgeEnvPmrem: boolean;
  readonly highResShadows: boolean;
  readonly vrmAvatar: boolean;
  readonly meadowScatter: boolean;
  readonly fastTransitions: boolean;
  readonly shaderPrewarm: boolean;
}

function isSoftwareRenderer(target: SoftwareRendererTarget): boolean {
  return isSoftwareRendererBackend(target);
}

/**
 * Resolves consolidated per-stage capabilities for WebGPURenderer, WebGL contexts,
 * or WebGPU adapter summaries. Excludes raw GPUCanvasContext by type so callers
 * pass the renderer rather than `gl.getContext()`.
 */
export function getStageRenderCapabilities(
  target: SoftwareRendererTarget,
  captureMode: boolean = isCaptureMode(),
): StageRenderCapabilities {
  const softwareFallback = !captureMode && isSoftwareRenderer(target);
  const fullVisuals = !softwareFallback;
  return {
    softwareFallback,
    postEffects: fullVisuals,
    bridgeReflections: fullVisuals,
    bridgeEnvPmrem: fullVisuals,
    highResShadows: fullVisuals,
    vrmAvatar: fullVisuals,
    meadowScatter: fullVisuals,
    fastTransitions: softwareFallback || captureMode,
    shaderPrewarm: fullVisuals,
  };
}
