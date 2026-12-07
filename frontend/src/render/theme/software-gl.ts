// Detects CPU software rasterizers (SwiftShader on headless Linux/Windows,
// Mesa llvmpipe/softpipe) so live interactive sessions can skip multi-pass
// TSL post-processing, 2048x2048 shadow maps, and high-instance meadow grass
// that otherwise starve the browser main thread on 4-vCPU CI runners.
// Capture mode (?capture=<preset>) callers must gate with !isCaptureMode()
// so deterministic screenshot baselines still exercise every render pass.
import { isSoftwareRendererBackend, type SoftwareRendererTarget } from '../stage-renderer';

/**
 * Accepts StageRenderer, WebGLRenderingContext, WebGL2RenderingContext, or
 * WebGPUAdapterSummary. Intentionally excludes raw GPUCanvasContext so callers
 * pass the renderer (`gl`) rather than `gl.getContext()`.
 */
export function isSoftwareRenderer(target: SoftwareRendererTarget): boolean {
  return isSoftwareRendererBackend(target);
}
