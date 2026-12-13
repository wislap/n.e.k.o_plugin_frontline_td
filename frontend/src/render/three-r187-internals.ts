// Centralized Three.js r187 internal/private-field adapter:
// isolates all touches of non-public or untyped r187 WebGPURenderer / TSL node
// properties (`_getContextNode`, `_isDeviceLost`, `_precompilationState`,
// `backend.trackTimestamp`, `info.frame`, `isRTTNode`, `smaaPass.textureNode`)
// in one documented, unit-tested boundary so future Three.js upgrades have a
// single audit surface.
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type {
  DirectionalLightShadow,
  ShadowNode,
  PassNode,
  RenderTarget,
  TextureNode,
  WebGPURenderer,
} from 'three/webgpu';

// CSM creates these child nodes only when the visible color pass builds.
// Each child shares its map and shadow camera with the live cascade.
export function readCsmShadowNodes(node: CSMShadowNode) {
  type Cascade = ShadowNode & { readonly shadow: DirectionalLightShadow };
  return (node as CSMShadowNode & { _shadowNodes: readonly Cascade[] })._shadowNodes;
}

// In r187 the light owns the cached AnalyticLightNode shadow reference,
// while each cascade owns its shadow target and material. Retire both.
export function disposeCsmShadowNode(node: CSMShadowNode): void {
  for (const shadow of readCsmShadowNodes(node)) shadow.dispose();

  // Disposing the CSM alone leaves the old children in the light's cached
  // shader graph. Light.dispose() invalidates it and disposes its cached CSM.
  // A CSM detached before the renderer first used it has no such listener.
  const state = { disposed: false };
  const markDisposed = (): void => {
    state.disposed = true;
  };
  node.addEventListener('dispose', markDisposed);
  try {
    node.light.dispose();
  } finally {
    node.removeEventListener('dispose', markDisposed);
    if (!state.disposed) node.dispose();
  }
}

export interface RttTextureNodeLike extends TextureNode {
  readonly isRTTNode: true;
  readonly renderTarget: RenderTarget;
  autoUpdate: boolean;
  textureNeedsUpdate: boolean;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Invokes `PassNode._getContextNode(renderer)` when available in Three.js r187
 * so shader prewarm reuses the exact cached merged `ContextNode` instance (and
 * `contextNode.id`) that `PassNode.updateBefore()` binds during live frames.
 */
export function readPassCachedContextNode(
  passNode: PassNode,
  renderer: WebGPURenderer,
): WebGPURenderer['contextNode'] | undefined {
  const getter = (passNode as unknown as { _getContextNode?: (r: WebGPURenderer) => unknown })
    ._getContextNode;
  if (typeof getter !== 'function') {
    return undefined;
  }
  return getter.call(passNode, renderer) as WebGPURenderer['contextNode'];
}

/**
 * Reads `WebGPURenderer._isDeviceLost` (set internally by r187 before/during
 * `onDeviceLost` callbacks).
 */
export function isInternalWebGPUDeviceLost(renderer: WebGPURenderer): boolean {
  return (renderer as unknown as { readonly _isDeviceLost?: unknown })._isDeviceLost === true;
}

/**
 * Checks whether `WebGPURenderer` is currently inside a `compileAsync()`
 * precompilation pass (`renderer._precompilationState != null` in r187).
 * Used to skip nested `ReflectorNode` sub-renders during shader prewarm.
 */
export function isRendererInPrecompilation(renderer: unknown): boolean {
  return isObjectRecord(renderer) && renderer['_precompilationState'] != null;
}

/**
 * Reads `renderer.backend.trackTimestamp` (untyped on `Backend` in r187 `.d.ts`).
 */
export function readBackendTrackTimestamp(renderer: WebGPURenderer): boolean | undefined {
  const backend: unknown = renderer.backend;
  if (!isObjectRecord(backend)) {
    return undefined;
  }
  const value = backend['trackTimestamp'];
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * Sets `renderer.backend.trackTimestamp` and returns an idempotent restore
 * callback that reinstates the previous value.
 */
export function writeBackendTrackTimestamp(renderer: WebGPURenderer, enabled: boolean): () => void {
  const backend: unknown = renderer.backend;
  if (!isObjectRecord(backend)) {
    return () => {};
  }
  const prev = backend['trackTimestamp'];
  backend['trackTimestamp'] = enabled;
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    backend['trackTimestamp'] = prev;
  };
}

/**
 * Advances `renderer.info.frame` monotonically when R3F drives the render loop
 * outside `renderer.setAnimationLoop()`, preventing `:f0` UID collisions in
 * r187's `TimestampQueryPool`.
 */
export function advanceRendererInfoFrame(
  renderer: WebGPURenderer,
  lastFrameByRenderer: WeakMap<WebGPURenderer, number>,
): void {
  const info: unknown = renderer.info;
  if (!isObjectRecord(info) || typeof info['frame'] !== 'number') {
    return;
  }
  const current = info['frame'];
  const last = lastFrameByRenderer.get(renderer);
  if (last === undefined || current <= last) {
    const next = (last ?? current) + 1;
    info['frame'] = next;
    lastFrameByRenderer.set(renderer, next);
  } else {
    lastFrameByRenderer.set(renderer, current);
  }
}

/**
 * Runtime type guard for Three.js r187 `RTTNode` (`convertToTexture()` output),
 * which exposes `isRTTNode === true` and owns an internal `RenderTarget`.
 */
export function isRttTextureNode(node: unknown): node is RttTextureNodeLike {
  return (
    isObjectRecord(node) && node['isRTTNode'] === true && typeof node['dispose'] === 'function'
  );
}

/**
 * Disposes a TSL `RTTNode` if `node` is an owned render-to-texture node.
 */
export function disposeOwnedRttNode(node: unknown): void {
  if (isRttTextureNode(node)) {
    node.dispose();
  }
}

/**
 * Disposes an r187 `SMAANode` along with the internal `RTTNode` allocated by
 * `smaa(input)` via `convertToTexture()`, which `SMAANode.dispose()` omits.
 */
export function disposeSmaaPassWithInternalRtt(smaaPass: {
  readonly textureNode?: unknown;
  dispose(): void;
}): void {
  disposeOwnedRttNode(smaaPass.textureNode);
  smaaPass.dispose();
}
