// Renderer lifecycle, loss/error event hubs, and serialized PassNode shader
// pre-compilation for WebGPURenderer (native WebGPU + internal WebGLBackend).
import * as THREE from 'three';
import { context } from 'three/tsl';
import type { PassNode, WebGPURenderer } from 'three/webgpu';
import { isInternalWebGPUDeviceLost, readPassCachedContextNode } from './three-r187-internals';

// R3F v9 types `useThree((s) => s.gl)` as `THREE.WebGLRenderer` even when
// `<Canvas gl={() => new WebGPURenderer(...)}>` mounts a WebGPURenderer.
export type StageRenderer = WebGPURenderer | THREE.WebGLRenderer;

interface WebGLContextLike {
  getExtension(name: string): unknown;
  getParameter(pname: number): unknown;
  isContextLost?(): boolean;
  getError?(): number;
  readonly RENDERER?: number;
}

export interface RendererDeviceLostEvent {
  readonly api: 'WebGPU' | 'WebGL';
  readonly message: string;
  readonly reason: string | null;
}

interface RendererLossHandlers {
  readonly onLost: (event: RendererDeviceLostEvent) => void;
  readonly onRestored?: () => void;
}

interface RendererErrorEvent {
  readonly api: string;
  readonly type: string;
  readonly message: string;
  readonly formatted: string;
}

interface EventTargetLike {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

interface RendererLossHub {
  lost: boolean;
  readonly listeners: Set<RendererLossHandlers>;
  readonly prevOnDeviceLost: WebGPURenderer['onDeviceLost'];
  readonly dispatchOnDeviceLost: WebGPURenderer['onDeviceLost'];
  readonly domElement: EventTargetLike | null;
  readonly onCanvasRestored: () => void;
}

interface RendererErrorHub {
  readonly listeners: Set<(event: RendererErrorEvent) => void>;
  readonly prevOnError: WebGPURenderer['onError'];
  readonly dispatchOnError: WebGPURenderer['onError'];
}

const compileQueueByRenderer = new WeakMap<WebGPURenderer, Promise<boolean>>();
const inFlightCompileCountByRenderer = new WeakMap<WebGPURenderer, number>();
const disposedPassNodes = new WeakSet<PassNode>();
const baseContextNodeByRenderer = new WeakMap<WebGPURenderer, WebGPURenderer['contextNode']>();
const mergedContextCache = new WeakMap<object, WeakMap<object, WebGPURenderer['contextNode']>>();
const lossHubByRenderer = new WeakMap<WebGPURenderer, RendererLossHub>();
const errorHubByRenderer = new WeakMap<WebGPURenderer, RendererErrorHub>();
const scratchSize = new THREE.Vector2();

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readStringField(obj: unknown, key: string): string | undefined {
  if (!isObjectRecord(obj)) return undefined;
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

export function isWebGPURenderer(renderer: unknown): renderer is WebGPURenderer {
  return (
    isObjectRecord(renderer) &&
    (renderer['isWebGPURenderer'] === true || renderer['isRenderer'] === true)
  );
}

function isWebGLContextLike(ctx: unknown): ctx is WebGLContextLike {
  return (
    isObjectRecord(ctx) &&
    typeof ctx['getExtension'] === 'function' &&
    typeof ctx['getParameter'] === 'function'
  );
}

function safeGetContext(renderer: StageRenderer): unknown {
  try {
    return renderer.getContext();
  } catch {
    return null;
  }
}

// In r187 only synchronous WebGL links report progress inline, after
// _finishPreCompile. KHR parallel links poll from separate frame callbacks,
// which cannot safely be interrupted by the compilation owner.
export function usesSynchronousWebGLLinks(renderer: StageRenderer): boolean {
  const gl = safeGetContext(renderer);
  return isWebGLContextLike(gl) && gl.getExtension('KHR_parallel_shader_compile') === null;
}

function isEventTargetLike(value: object): value is EventTargetLike {
  return (
    'addEventListener' in value &&
    typeof value.addEventListener === 'function' &&
    'removeEventListener' in value &&
    typeof value.removeEventListener === 'function'
  );
}

function readRendererEventTarget(renderer: StageRenderer): EventTargetLike | null {
  const domElement: unknown = renderer.domElement;
  if (!isObjectRecord(domElement)) return null;
  return isEventTargetLike(domElement) ? domElement : null;
}

function resolvePassContextNode(
  renderer: WebGPURenderer,
  passNode: PassNode,
  prevContextNode: WebGPURenderer['contextNode'],
): WebGPURenderer['contextNode'] {
  if (passNode.contextNode == null) {
    return prevContextNode;
  }
  // Prefer Three.js PassNode's own cached merged contextNode so prewarm matches
  // `PassNode.updateBefore()`'s exact `contextNode.id`.
  const passCached = readPassCachedContextNode(passNode, renderer);
  if (passCached !== undefined) {
    return passCached;
  }
  let byBase = mergedContextCache.get(passNode);
  if (byBase === undefined) {
    byBase = new WeakMap();
    mergedContextCache.set(passNode, byBase);
  }
  const baseKey: object = isObjectRecord(prevContextNode) ? prevContextNode : passNode;
  const cached = byBase.get(baseKey);
  if (cached !== undefined) {
    return cached;
  }
  const baseData =
    isObjectRecord(prevContextNode) && isObjectRecord(prevContextNode['value'])
      ? prevContextNode['value']
      : {};
  const passCtx: unknown = passNode.contextNode;
  const passData =
    isObjectRecord(passCtx) && isObjectRecord(passCtx['value']) ? passCtx['value'] : {};
  const merged = context({ ...baseData, ...passData });
  byBase.set(baseKey, merged);
  return merged;
}

export interface CompileWithPassNodeOptions {
  // Recheck ownership when the job reaches the front of the queue.
  readonly canStart?: (() => boolean) | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly beforeSyncCompile?: (() => void) | undefined;
  readonly afterSyncCompile?: (() => void) | undefined;
}

async function runCompileWithPassNodeOnce(
  renderer: WebGPURenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null,
  passNode: PassNode | null,
  options?: CompileWithPassNodeOptions,
): Promise<boolean> {
  if (
    options?.signal?.aborted === true ||
    options?.canStart?.() === false ||
    isRendererContextLost(renderer) ||
    (passNode !== null && disposedPassNodes.has(passNode))
  ) {
    return false;
  }

  let hasValidSize = true;
  if (typeof renderer.getDrawingBufferSize === 'function') {
    renderer.getDrawingBufferSize(scratchSize);
    if (scratchSize.x <= 0 || scratchSize.y <= 0) {
      hasValidSize = false;
    }
  }
  if (!hasValidSize) {
    return false;
  }

  // Temporarily reveal a hidden subtree ONLY synchronously across the initial
  // `renderer.compileAsync(...)` call so `DrawingPipeline.project()` traverses it
  // and queues every pipeline, while restoring `visible = false` and running
  // `afterSyncCompile` before any await so no hidden Battle/Hub subtree is ever
  // presented to the screen or clobbers later user state.
  const startCompile = (): Promise<unknown> => {
    const prevVisible = scene.visible;
    if (!prevVisible) {
      scene.visible = true;
    }
    try {
      options?.beforeSyncCompile?.();
      if (usesSynchronousWebGLLinks(renderer)) {
        // Break the r187 work loop only between completed programs. Otherwise
        // it can keep old handles alive beyond webglcontextrestored.
        return renderer.compileAsync(scene, camera, targetScene, () => {
          if (isRendererContextLost(renderer)) {
            throw new DOMException('WebGL context lost during compilation', 'AbortError');
          }
        });
      }
      return renderer.compileAsync(scene, camera, targetScene);
    } finally {
      try {
        options?.afterSyncCompile?.();
      } finally {
        if (!prevVisible) {
          scene.visible = false;
        }
      }
    }
  };

  if (passNode === null) {
    await startCompile();
    return true;
  }

  const prevRt = renderer.getRenderTarget();
  const prevMrt = typeof renderer.getMRT === 'function' ? renderer.getMRT() : null;
  const prevContextNode = renderer.contextNode;
  const prevTransparent = renderer.transparent;
  const prevOpaque = renderer.opaque;
  if (!baseContextNodeByRenderer.has(renderer)) {
    baseContextNodeByRenderer.set(renderer, prevContextNode);
  }

  const passOptions: unknown = passNode.options;
  const requestedSamples =
    isObjectRecord(passOptions) && typeof passOptions['samples'] === 'number'
      ? passOptions['samples']
      : renderer.samples;
  passNode.renderTarget.samples = requestedSamples;

  if (typeof renderer.getOutputBufferType === 'function') {
    passNode.renderTarget.texture.type = renderer.getOutputBufferType();
  }

  if (typeof passNode.setSize === 'function') {
    passNode.setSize(scratchSize.x, scratchSize.y);
  }

  const restorePassRenderState = (): void => {
    renderer.setRenderTarget(prevRt);
    if (typeof renderer.setMRT === 'function') {
      renderer.setMRT(prevMrt);
    }
    renderer.transparent = prevTransparent;
    renderer.opaque = prevOpaque;
  };

  let compilePromise: Promise<unknown>;
  try {
    renderer.setRenderTarget(passNode.renderTarget);
    if (typeof renderer.setMRT === 'function') {
      const passMrt = typeof passNode.getMRT === 'function' ? passNode.getMRT() : null;
      renderer.setMRT(passMrt);
    }
    if (typeof passNode.transparent === 'boolean') {
      renderer.transparent = passNode.transparent;
    }
    if (typeof passNode.opaque === 'boolean') {
      renderer.opaque = passNode.opaque;
    }
    renderer.contextNode = resolvePassContextNode(renderer, passNode, prevContextNode);
    compilePromise = startCompile();
  } catch (err) {
    restorePassRenderState();
    renderer.contextNode = prevContextNode;
    throw err;
  }

  // Three.js Renderer.compileAsync snapshots `_renderTarget`, `_mrt`, `opaque`,
  // and `transparent` synchronously before yielding; restore them before awaiting
  // so live frames running between yields never draw into passNode.renderTarget or
  // inherit `normalPre.transparent === false`. Keep `contextNode` active until
  // `compilePromise` settles (read during async RenderObject cache-key/NodeBuilder
  // evaluation) and always restore in finally.
  restorePassRenderState();

  try {
    await compilePromise;
    return true;
  } finally {
    restorePassRenderState();
    renderer.contextNode = prevContextNode;
  }
}

export function getBaseRendererContextNode(
  renderer: WebGPURenderer,
): WebGPURenderer['contextNode'] | undefined {
  return baseContextNodeByRenderer.get(renderer);
}

// A synchronous offscreen draw can borrow an idle pass between compile
// jobs. Never change the renderer context underneath a suspended compile.
export function drawWithIdlePassContext(
  renderer: WebGPURenderer,
  pass: PassNode,
  draw: () => void,
): boolean {
  if (
    disposedPassNodes.has(pass) ||
    inFlightCompileCountByRenderer.has(renderer) ||
    isRendererContextLost(renderer)
  ) {
    return false;
  }
  const previous = renderer.contextNode;
  try {
    renderer.contextNode = resolvePassContextNode(renderer, pass, previous);
    draw();
    return true;
  } finally {
    renderer.contextNode = previous;
  }
}

/** False means the queue skipped the pass without ever calling compileAsync. */
export function compileWithPassNodeAsync(
  renderer: WebGPURenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null,
  passNode: PassNode | null,
  options?: CompileWithPassNodeOptions,
): Promise<boolean> {
  if (
    options?.signal?.aborted === true ||
    isRendererContextLost(renderer) ||
    (passNode !== null && disposedPassNodes.has(passNode))
  ) {
    return Promise.resolve(false);
  }
  // Serialize compileAsync per renderer so overlapping prewarms never clobber
  // shared RT/MRT/contextNode state or Three.js's non-reentrant _precompilationState.
  inFlightCompileCountByRenderer.set(
    renderer,
    (inFlightCompileCountByRenderer.get(renderer) ?? 0) + 1,
  );
  const prev = compileQueueByRenderer.get(renderer) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => runCompileWithPassNodeOnce(renderer, scene, camera, targetScene, passNode, options))
    .finally(() => {
      const remaining = (inFlightCompileCountByRenderer.get(renderer) ?? 1) - 1;
      if (remaining <= 0) {
        inFlightCompileCountByRenderer.delete(renderer);
      } else {
        inFlightCompileCountByRenderer.set(renderer, remaining);
      }
    });
  compileQueueByRenderer.set(renderer, next);
  return next;
}

// Device loss blocks new compile requests. The existing queue can still be
// reading depth textures owned by the old Canvas. Keep them alive until that
// queue settles, bounded because a lost device may never resolve its promises.
export async function waitForLostRendererCompiles(
  renderer: StageRenderer,
  timeoutMs: number,
): Promise<void> {
  if (!isWebGPURenderer(renderer)) return;
  const pending = compileQueueByRenderer.get(renderer);
  if (pending === undefined || !inFlightCompileCountByRenderer.has(renderer)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pending.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Disposes PassNodes (and dependent pipeline teardown) synchronously when no
 * `compileWithPassNodeAsync` is in flight on `renderer`, or defers GPU render-target
 * destruction until the active `compileAsync` queue drains so toggling post-FX
 * (Bloom / GTAO / SMAA) mid-prewarm never invalidates `renderContext.depthTexture`
 * during `GPUDevice.createRenderPipelineAsync`.
 */
export function schedulePassNodeDisposal(
  renderer: WebGPURenderer,
  passNodes: readonly (PassNode | null | undefined)[],
  disposeNow: () => void,
): void {
  for (const passNode of passNodes) {
    if (passNode != null) {
      disposedPassNodes.add(passNode);
    }
  }
  let disposed = false;
  const drainAndDispose = (): void => {
    if (disposed) {
      return;
    }
    const inFlight = inFlightCompileCountByRenderer.get(renderer) ?? 0;
    const activeQueue = compileQueueByRenderer.get(renderer);
    if (inFlight <= 0 || activeQueue === undefined) {
      disposed = true;
      disposeNow();
      return;
    }
    void activeQueue.catch(() => {}).then(drainAndDispose);
  };
  drainAndDispose();
}

export function isRendererContextLost(renderer: StageRenderer): boolean {
  if (isWebGPURenderer(renderer)) {
    if (isInternalWebGPUDeviceLost(renderer)) {
      return true;
    }
    if (lossHubByRenderer.get(renderer)?.lost === true) {
      return true;
    }
  }
  const ctx = safeGetContext(renderer);
  if (isWebGLContextLike(ctx) && typeof ctx.isContextLost === 'function') {
    return ctx.isContextLost();
  }
  return false;
}

export function readRendererErrorCode(renderer: StageRenderer): number | null {
  const ctx = safeGetContext(renderer);
  if (isWebGLContextLike(ctx) && typeof ctx.getError === 'function') {
    try {
      return ctx.getError();
    } catch {
      return null;
    }
  }
  return null;
}

export function formatRendererError(errorInfo: unknown): RendererErrorEvent {
  if (typeof errorInfo === 'string') {
    const message = errorInfo.length > 0 ? errorInfo : 'Unknown renderer error';
    return { api: 'Renderer', type: 'Error', message, formatted: message };
  }
  if (errorInfo instanceof Error) {
    const type = errorInfo.name || 'Error';
    const message = errorInfo.message || 'Unknown renderer error';
    return { api: 'Renderer', type, message, formatted: `${type}: ${message}` };
  }
  if (isObjectRecord(errorInfo)) {
    const api = readStringField(errorInfo, 'api') ?? 'WebGPU';
    const type = readStringField(errorInfo, 'type') ?? 'GPUError';
    const message = readStringField(errorInfo, 'message') ?? 'Unknown GPU error';
    return {
      api,
      type,
      message,
      formatted: `[${api} ${type}] ${message}`,
    };
  }
  const fallback = String(errorInfo);
  return { api: 'Renderer', type: 'Error', message: fallback, formatted: fallback };
}

export function subscribeRendererLoss(
  renderer: StageRenderer,
  handlers: RendererLossHandlers,
): () => void {
  if (!isWebGPURenderer(renderer)) {
    return () => {};
  }

  // Both WebGPUBackend (device.lost) and WebGLBackend (webglcontextlost) route
  // through `renderer.onDeviceLost`. Dispatching via a single WeakMap hub avoids
  // webgl-fallback double-firing and prevents non-LIFO closure leaks.
  let hub = lossHubByRenderer.get(renderer);
  if (hub === undefined) {
    const listeners = new Set<RendererLossHandlers>();
    const prevOnDeviceLost = renderer.onDeviceLost;
    const domElement = readRendererEventTarget(renderer);
    const createdHub: RendererLossHub = {
      lost: false,
      listeners,
      prevOnDeviceLost,
      dispatchOnDeviceLost(info) {
        createdHub.lost = true;
        if (
          typeof prevOnDeviceLost === 'function' &&
          prevOnDeviceLost !== createdHub.dispatchOnDeviceLost
        ) {
          try {
            prevOnDeviceLost.call(renderer, info);
          } catch {
            // Ensure renderer._isDeviceLost runs first without blocking stage listeners.
          }
        }
        const event: RendererDeviceLostEvent = {
          api: info.api,
          message: info.message,
          reason: info.reason,
        };
        for (const entry of Array.from(listeners)) {
          try {
            entry.onLost(event);
          } catch {
            // Isolate listener exceptions so remaining loss handlers always run.
          }
        }
      },
      domElement,
      onCanvasRestored() {
        createdHub.lost = false;
        for (const entry of Array.from(listeners)) {
          try {
            entry.onRestored?.();
          } catch {
            // Isolate listener exceptions so remaining restore handlers always run.
          }
        }
      },
    };
    renderer.onDeviceLost = createdHub.dispatchOnDeviceLost;
    domElement?.addEventListener('webglcontextrestored', createdHub.onCanvasRestored);
    lossHubByRenderer.set(renderer, createdHub);
    hub = createdHub;
  }

  hub.listeners.add(handlers);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    hub.listeners.delete(handlers);
    if (hub.listeners.size === 0) {
      if (renderer.onDeviceLost === hub.dispatchOnDeviceLost) {
        renderer.onDeviceLost = hub.prevOnDeviceLost;
      }
      hub.domElement?.removeEventListener('webglcontextrestored', hub.onCanvasRestored);
      lossHubByRenderer.delete(renderer);
    }
  };
}

export function subscribeRendererError(
  renderer: StageRenderer,
  onError: (event: RendererErrorEvent) => void,
): () => void {
  if (!isWebGPURenderer(renderer)) {
    return () => {};
  }

  let hub = errorHubByRenderer.get(renderer);
  if (hub === undefined) {
    const listeners = new Set<(event: RendererErrorEvent) => void>();
    const prevOnError = renderer.onError;
    const createdHub: RendererErrorHub = {
      listeners,
      prevOnError,
      dispatchOnError(errorInfo) {
        const formatted = formatRendererError(errorInfo);
        for (const listener of Array.from(listeners)) {
          try {
            listener(formatted);
          } catch {
            // Isolate listener exceptions so remaining error handlers and prevOnError still run.
          }
        }
        if (typeof prevOnError === 'function' && prevOnError !== createdHub.dispatchOnError) {
          prevOnError.call(renderer, errorInfo);
        }
      },
    };
    renderer.onError = createdHub.dispatchOnError;
    errorHubByRenderer.set(renderer, createdHub);
    hub = createdHub;
  }

  hub.listeners.add(onError);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    hub.listeners.delete(onError);
    if (hub.listeners.size === 0) {
      if (renderer.onError === hub.dispatchOnError) {
        renderer.onError = hub.prevOnError;
      }
      errorHubByRenderer.delete(renderer);
    }
  };
}
