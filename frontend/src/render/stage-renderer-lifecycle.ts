// Renderer lifecycle, loss/error event hubs, and serialized PassNode shader
// pre-compilation for WebGPURenderer / legacy WebGLRenderer.
import * as THREE from 'three';
import { context } from 'three/tsl';
import type { PassNode, WebGPURenderer } from 'three/webgpu';

export type StageRenderer = WebGPURenderer | THREE.WebGLRenderer;

interface WebGLContextLike {
  getExtension(name: string): unknown;
  getParameter(pname: number): unknown;
  isContextLost?(): boolean;
  getError?(): number;
  readonly RENDERER?: number;
}

interface RendererDeviceLostEvent {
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

const compileQueueByRenderer = new WeakMap<WebGPURenderer, Promise<void>>();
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
  const internalGetter = (
    passNode as unknown as { _getContextNode?: (r: WebGPURenderer) => unknown }
  )._getContextNode;
  if (typeof internalGetter === 'function') {
    return internalGetter.call(passNode, renderer) as WebGPURenderer['contextNode'];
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

async function runCompileWithPassNodeOnce(
  renderer: WebGPURenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null,
  passNode: PassNode | null,
): Promise<void> {
  // Temporarily reveal a hidden subtree ONLY synchronously across the initial
  // `renderer.compileAsync(...)` call so `DrawingPipeline.project()` traverses it
  // and queues every pipeline, while restoring `visible = false` before any await
  // so no hidden Battle/Hub subtree is ever presented to the screen.
  const startCompile = (): Promise<unknown> => {
    const prevVisible = scene.visible;
    if (!prevVisible) {
      scene.visible = true;
    }
    try {
      return renderer.compileAsync(scene, camera, targetScene);
    } finally {
      if (!prevVisible) {
        scene.visible = false;
      }
    }
  };

  if (passNode === null) {
    await startCompile();
    return;
  }

  const prevRt = renderer.getRenderTarget();
  const prevMrt = typeof renderer.getMRT === 'function' ? renderer.getMRT() : null;
  const prevContextNode = renderer.contextNode;

  const options: unknown = passNode.options;
  const requestedSamples =
    isObjectRecord(options) && typeof options['samples'] === 'number'
      ? options['samples']
      : renderer.samples;
  passNode.renderTarget.samples = requestedSamples;

  if (typeof renderer.getOutputBufferType === 'function') {
    passNode.renderTarget.texture.type = renderer.getOutputBufferType();
  }

  if (typeof passNode.setSize === 'function') {
    renderer.getDrawingBufferSize(scratchSize);
    passNode.setSize(scratchSize.x, scratchSize.y);
  }

  renderer.setRenderTarget(passNode.renderTarget);
  if (typeof renderer.setMRT === 'function') {
    const passMrt = typeof passNode.getMRT === 'function' ? passNode.getMRT() : null;
    renderer.setMRT(passMrt);
  }
  renderer.contextNode = resolvePassContextNode(renderer, passNode, prevContextNode);

  try {
    await startCompile();
  } finally {
    renderer.setRenderTarget(prevRt);
    if (typeof renderer.setMRT === 'function') {
      renderer.setMRT(prevMrt);
    }
    renderer.contextNode = prevContextNode;
  }
}

export function compileWithPassNodeAsync(
  renderer: WebGPURenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null,
  passNode: PassNode | null,
): Promise<void> {
  // Serialize compileAsync per renderer so overlapping prewarms never clobber
  // shared RT/MRT/contextNode state or Three.js's non-reentrant _precompilationState.
  const prev = compileQueueByRenderer.get(renderer) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => runCompileWithPassNodeOnce(renderer, scene, camera, targetScene, passNode));
  compileQueueByRenderer.set(renderer, next);
  return next;
}

export function isRendererContextLost(renderer: StageRenderer): boolean {
  if (isWebGPURenderer(renderer)) {
    if ((renderer as unknown as { readonly _isDeviceLost?: unknown })._isDeviceLost === true) {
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
  if (isWebGPURenderer(renderer)) {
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
          const event: RendererDeviceLostEvent = {
            api: info.api,
            message: info.message,
            reason: info.reason,
          };
          for (const entry of Array.from(listeners)) {
            entry.onLost(event);
          }
          if (
            typeof prevOnDeviceLost === 'function' &&
            prevOnDeviceLost !== createdHub.dispatchOnDeviceLost
          ) {
            prevOnDeviceLost.call(renderer, info);
          }
        },
        domElement,
        onCanvasRestored() {
          createdHub.lost = false;
          for (const entry of Array.from(listeners)) {
            entry.onRestored?.();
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

  let disposed = false;
  const domElement = readRendererEventTarget(renderer);

  const onCanvasLost = (event: Event): void => {
    if (disposed) return;
    if ('preventDefault' in event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    handlers.onLost({
      api: 'WebGL',
      message: 'webglcontextlost',
      reason: null,
    });
  };

  const onCanvasRestored = (): void => {
    if (disposed) return;
    handlers.onRestored?.();
  };

  if (domElement !== null) {
    domElement.addEventListener('webglcontextlost', onCanvasLost);
    domElement.addEventListener('webglcontextrestored', onCanvasRestored);
  }

  return () => {
    disposed = true;
    if (domElement !== null) {
      domElement.removeEventListener('webglcontextlost', onCanvasLost);
      domElement.removeEventListener('webglcontextrestored', onCanvasRestored);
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
          listener(formatted);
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
