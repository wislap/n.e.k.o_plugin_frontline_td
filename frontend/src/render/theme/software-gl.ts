// Detects CPU software rasterizers (SwiftShader on headless Linux/Windows,
// Mesa llvmpipe/softpipe) so live interactive sessions can skip multi-pass
// TSL post-processing, 2048x2048 shadow maps, and high-instance meadow grass
// that otherwise starve the browser main thread on 4-vCPU CI runners.
// Capture mode (?capture=<preset>) callers must gate with !isCaptureMode()
// so deterministic screenshot baselines still exercise every render pass.
import { isSoftwareRendererBackend } from '../stage-renderer';

/** Accepts StageRenderer, WebGLRenderingContext, WebGL2RenderingContext, GPUCanvasContext, or WebGPUAdapterSummary. */
export function isSoftwareRenderer(target: unknown): boolean {
  return isSoftwareRendererBackend(target);
}
