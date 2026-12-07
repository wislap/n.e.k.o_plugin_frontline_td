// StageRenderer capability inspection, shadow/PMREM utilities, timestamp
// tracking, and re-exports of lifecycle/event helpers for WebGPURenderer.
import * as THREE from 'three';
import {
  PMREMGenerator as WebGPUPMREMGenerator,
  type CubeRenderTarget,
  type WebGPURenderer,
} from 'three/webgpu';
import { isWebGPURenderer, type StageRenderer } from './stage-renderer-lifecycle';

export {
  compileWithPassNodeAsync,
  formatRendererError,
  isRendererContextLost,
  isWebGPURenderer,
  readRendererErrorCode,
  subscribeRendererError,
  subscribeRendererLoss,
  type StageRenderer,
} from './stage-renderer-lifecycle';

type RendererBackendKind = 'webgpu' | 'webgl-fallback' | 'webgl' | 'unknown';

export type StagePmremRenderTarget = THREE.RenderTarget | CubeRenderTarget;

export interface WebGPUAdapterSummary {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
  readonly isFallbackAdapter?: boolean;
}

export type SoftwareRendererTarget =
  | StageRenderer
  | WebGLRenderingContext
  | WebGL2RenderingContext
  | WebGPUAdapterSummary
  | null
  | undefined;

interface WebGLContextLike {
  getExtension(name: string): unknown;
  getParameter(pname: number): unknown;
  isContextLost?(): boolean;
  getError?(): number;
  readonly RENDERER?: number;
}

export interface RendererPerfSnapshot {
  readonly backend: RendererBackendKind;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly calls: number;
  readonly frameCalls: number;
  readonly programs: number;
  readonly geometries: number;
  readonly textures: number;
  readonly renderTargets: number;
  readonly totalMemoryBytes: number;
  readonly drawingBufferWidth: number;
  readonly drawingBufferHeight: number;
}

interface StageShadowMapSnapshot {
  readonly enabled: boolean;
  readonly type: THREE.ShadowMapType;
  readonly autoUpdate: boolean | null;
}

interface LegacyWebGLShadowMap {
  autoUpdate: boolean;
  needsUpdate: boolean;
}

interface DebugRendererInfoExt {
  readonly UNMASKED_RENDERER_WEBGL: number;
}

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|software/i;
const GL_RENDERER_FALLBACK = 0x1f01;
const adapterInfoByRenderer = new WeakMap<object, WebGPUAdapterSummary>();
const lastRendererFrameByRenderer = new WeakMap<WebGPURenderer, number>();
const scratchSize = new THREE.Vector2();

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readStringField(obj: unknown, key: string): string | undefined {
  if (!isObjectRecord(obj)) return undefined;
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function readBooleanField(obj: unknown, key: string): boolean | undefined {
  if (!isObjectRecord(obj)) return undefined;
  const val = obj[key];
  return typeof val === 'boolean' ? val : undefined;
}

export function extractAdapterSummary(raw: unknown): WebGPUAdapterSummary | undefined {
  if (!isObjectRecord(raw)) return undefined;
  const vendor = readStringField(raw, 'vendor');
  const architecture = readStringField(raw, 'architecture');
  const device = readStringField(raw, 'device');
  const description = readStringField(raw, 'description');
  const isFallbackAdapter = readBooleanField(raw, 'isFallbackAdapter');
  if (
    vendor === undefined &&
    architecture === undefined &&
    device === undefined &&
    description === undefined &&
    isFallbackAdapter === undefined
  ) {
    return undefined;
  }
  return {
    ...(vendor !== undefined ? { vendor } : {}),
    ...(architecture !== undefined ? { architecture } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(isFallbackAdapter !== undefined ? { isFallbackAdapter } : {}),
  };
}

function isWebGLRendererInstance(renderer: unknown): renderer is THREE.WebGLRenderer {
  if (!isObjectRecord(renderer) || isWebGPURenderer(renderer)) return false;
  return (
    typeof renderer['getContext'] === 'function' &&
    typeof renderer['render'] === 'function' &&
    'shadowMap' in renderer
  );
}

function isWebGLContextLike(ctx: unknown): ctx is WebGLContextLike {
  return (
    isObjectRecord(ctx) &&
    typeof ctx['getExtension'] === 'function' &&
    typeof ctx['getParameter'] === 'function'
  );
}

export function isRendererInitialized(renderer: StageRenderer): boolean {
  if (isWebGPURenderer(renderer)) {
    return renderer.hasInitialized();
  }
  return true;
}

export function getRendererBackendKind(
  renderer: StageRenderer | null | undefined,
): RendererBackendKind {
  if (renderer === null || renderer === undefined) return 'unknown';
  if (!isWebGPURenderer(renderer)) return 'webgl';
  const backend: unknown = renderer.backend;
  if (!isObjectRecord(backend)) return 'unknown';
  if (backend['isWebGPUBackend'] === true) return 'webgpu';
  if (backend['isWebGLBackend'] === true) return 'webgl-fallback';
  return 'unknown';
}

export function hasTimestampQuerySupport(renderer: StageRenderer): boolean {
  if (!isWebGPURenderer(renderer) || !renderer.hasInitialized()) {
    return false;
  }
  const backend: unknown = renderer.backend;
  if (isObjectRecord(backend) && backend['trackTimestamp'] === false) {
    return false;
  }
  return renderer.hasFeature('timestamp-query');
}

/**
 * Opt-in toggle for WebGPURenderer timestamp tracking (used while DebugPanel is
 * open). WebGPUBackend requests `timestamp-query` at device init and evaluates
 * `backend.trackTimestamp` lazily on each pass, so toggling on demand avoids
 * query-pool overhead during normal gameplay.
 */
export function setRendererTimestampTracking(
  renderer: StageRenderer,
  enabled: boolean,
): () => void {
  if (!isWebGPURenderer(renderer) || !renderer.hasInitialized()) {
    return () => {};
  }
  const backend: unknown = renderer.backend;
  if (!isObjectRecord(backend)) {
    return () => {};
  }
  const prev = backend['trackTimestamp'];
  const supported = renderer.hasFeature('timestamp-query');
  backend['trackTimestamp'] = enabled && supported;
  return () => {
    backend['trackTimestamp'] = prev;
  };
}

/**
 * Advances `renderer.info.frame` monotonically when R3F owns `requestAnimationFrame`
 * instead of `renderer.setAnimationLoop()`, preventing `:f0` UID collisions in
 * Three.js's `TimestampQueryPool`.
 */
export function advanceRendererFrame(renderer: StageRenderer): void {
  if (!isWebGPURenderer(renderer)) {
    return;
  }
  const info: unknown = renderer.info;
  if (!isObjectRecord(info) || typeof info['frame'] !== 'number') {
    return;
  }
  const current = info['frame'];
  const last = lastRendererFrameByRenderer.get(renderer);
  if (last === undefined || current <= last) {
    const next = (last ?? current) + 1;
    info['frame'] = next;
    lastRendererFrameByRenderer.set(renderer, next);
  } else {
    lastRendererFrameByRenderer.set(renderer, current);
  }
}

export function registerWebGPUAdapterInfo(renderer: object, info: WebGPUAdapterSummary): void {
  adapterInfoByRenderer.set(renderer, info);
}

export function readWebGPUDevice(
  renderer: StageRenderer,
): { readonly adapterInfo?: unknown; readonly lost?: Promise<unknown> } | null {
  if (!isWebGPURenderer(renderer)) return null;
  const backend: unknown = renderer.backend;
  if (!isObjectRecord(backend)) return null;
  const device = backend['device'];
  if (!isObjectRecord(device)) return null;
  const lost = device['lost'] instanceof Promise ? device['lost'] : undefined;
  return {
    ...(device['adapterInfo'] !== undefined ? { adapterInfo: device['adapterInfo'] } : {}),
    ...(lost !== undefined ? { lost } : {}),
  };
}

function resolveWebGPUAdapterSummary(renderer: WebGPURenderer): WebGPUAdapterSummary | undefined {
  const registered = adapterInfoByRenderer.get(renderer);
  if (registered !== undefined) return registered;
  const dev = readWebGPUDevice(renderer);
  return dev !== null ? extractAdapterSummary(dev.adapterInfo) : undefined;
}

function isDebugRendererInfoExt(ext: unknown): ext is DebugRendererInfoExt {
  return isObjectRecord(ext) && typeof ext['UNMASKED_RENDERER_WEBGL'] === 'number';
}

function readWebGLRendererString(ctx: unknown): string | null {
  if (!isWebGLContextLike(ctx)) return null;
  try {
    const ext = ctx.getExtension('WEBGL_debug_renderer_info');
    const param = isDebugRendererInfoExt(ext)
      ? ext.UNMASKED_RENDERER_WEBGL
      : typeof ctx.RENDERER === 'number'
        ? ctx.RENDERER
        : GL_RENDERER_FALLBACK;
    const raw = ctx.getParameter(param);
    if (typeof raw === 'string') return raw;
    if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
    return null;
  } catch {
    return null;
  }
}

function safeGetContext(renderer: StageRenderer): unknown {
  try {
    return renderer.getContext();
  } catch {
    return null;
  }
}

export function getRendererDeviceLabel(renderer: StageRenderer | null | undefined): string {
  if (renderer === null || renderer === undefined) return 'Unknown';
  const kind = getRendererBackendKind(renderer);
  if (kind === 'webgpu' && isWebGPURenderer(renderer)) {
    const summary = resolveWebGPUAdapterSummary(renderer);
    const parts = [
      summary?.description,
      summary?.device,
      summary?.vendor,
      summary?.architecture,
    ].filter((v): v is string => v !== undefined && v.length > 0);
    if (parts.length > 0) return parts.join(' ');
    return 'WebGPU';
  }
  const glString = readWebGLRendererString(safeGetContext(renderer));
  if (glString !== null && glString.length > 0) {
    return glString;
  }
  return kind === 'webgl-fallback' ? 'WebGL2 (fallback)' : 'WebGL';
}

export function isSoftwareRendererBackend(target: SoftwareRendererTarget): boolean {
  if (isWebGPURenderer(target)) {
    const kind = getRendererBackendKind(target);
    if (kind === 'webgpu') {
      const summary = resolveWebGPUAdapterSummary(target);
      if (summary?.isFallbackAdapter === true) return true;
      const label = [summary?.description, summary?.device, summary?.vendor, summary?.architecture]
        .filter((v): v is string => v !== undefined)
        .join(' ');
      return label.length > 0 && SOFTWARE_RENDERER_RE.test(label);
    }
    const glString = readWebGLRendererString(safeGetContext(target));
    return glString !== null && SOFTWARE_RENDERER_RE.test(glString);
  }
  if (isWebGLRendererInstance(target)) {
    const glString = readWebGLRendererString(safeGetContext(target));
    return glString !== null && SOFTWARE_RENDERER_RE.test(glString);
  }
  const summary = extractAdapterSummary(target);
  if (summary !== undefined) {
    if (summary.isFallbackAdapter === true) return true;
    const label = [summary.description, summary.device, summary.vendor, summary.architecture]
      .filter((v): v is string => v !== undefined)
      .join(' ');
    return label.length > 0 && SOFTWARE_RENDERER_RE.test(label);
  }
  const glString = readWebGLRendererString(target);
  return glString !== null && SOFTWARE_RENDERER_RE.test(glString);
}

function isLegacyShadowMap(value: object): value is LegacyWebGLShadowMap {
  return (
    'autoUpdate' in value &&
    typeof value.autoUpdate === 'boolean' &&
    'needsUpdate' in value &&
    typeof value.needsUpdate === 'boolean'
  );
}

function asLegacyShadowMap(shadowMap: unknown): LegacyWebGLShadowMap | null {
  if (!isObjectRecord(shadowMap)) return null;
  return isLegacyShadowMap(shadowMap) ? shadowMap : null;
}

function captureStageShadowMap(renderer: StageRenderer): StageShadowMapSnapshot {
  const legacy = asLegacyShadowMap(renderer.shadowMap);
  return {
    enabled: renderer.shadowMap.enabled,
    type: renderer.shadowMap.type,
    autoUpdate: legacy !== null ? legacy.autoUpdate : null,
  };
}

export function applyStageShadowMap(
  renderer: StageRenderer,
  options: {
    readonly enabled: boolean;
    readonly type?: THREE.ShadowMapType;
    readonly autoUpdate?: boolean;
  },
): () => void {
  const prev = captureStageShadowMap(renderer);
  renderer.shadowMap.enabled = options.enabled;
  if (options.type !== undefined) {
    renderer.shadowMap.type = options.type;
  }
  const legacy = asLegacyShadowMap(renderer.shadowMap);
  if (legacy !== null && options.autoUpdate !== undefined) {
    legacy.autoUpdate = options.autoUpdate;
  }
  return () => {
    renderer.shadowMap.enabled = prev.enabled;
    renderer.shadowMap.type = prev.type;
    if (legacy !== null && prev.autoUpdate !== null) {
      legacy.autoUpdate = prev.autoUpdate;
    }
  };
}

function collectLights(target: THREE.Object3D | Iterable<THREE.Light>): THREE.Light[] {
  if (target instanceof THREE.Light) return [target];
  if (target instanceof THREE.Object3D) {
    const lights: THREE.Light[] = [];
    target.traverse((obj) => {
      if (obj instanceof THREE.Light) {
        lights.push(obj);
      }
    });
    return lights;
  }
  return Array.from(target);
}

function readLightShadow(light: THREE.Light): THREE.LightShadow | null {
  if (!('shadow' in light)) return null;
  const candidate = (light as { readonly shadow?: unknown }).shadow;
  return candidate instanceof THREE.LightShadow ? candidate : null;
}

export function setLightsShadowRefresh(
  target: THREE.Object3D | Iterable<THREE.Light>,
  options: { readonly autoUpdate: boolean; readonly needsUpdate?: boolean },
): void {
  for (const light of collectLights(target)) {
    const shadow = readLightShadow(light);
    if (shadow === null) continue;
    shadow.autoUpdate = options.autoUpdate;
    if (options.needsUpdate === true) {
      shadow.needsUpdate = true;
    }
  }
}

export function requestShadowRefresh(
  renderer: StageRenderer | null | undefined,
  target?: THREE.Object3D | Iterable<THREE.Light>,
): void {
  if (target !== undefined) {
    for (const light of collectLights(target)) {
      const shadow = readLightShadow(light);
      if (shadow !== null) {
        shadow.needsUpdate = true;
      }
    }
  }
  if (renderer !== null && renderer !== undefined) {
    const legacy = asLegacyShadowMap(renderer.shadowMap);
    if (legacy !== null) {
      legacy.needsUpdate = true;
    }
  }
}

export function freezeLightsShadowAutoUpdate(
  root: THREE.Object3D,
  renderer?: StageRenderer | null,
): () => void {
  const saved: Array<{ readonly shadow: THREE.LightShadow; readonly autoUpdate: boolean }> = [];
  for (const light of collectLights(root)) {
    const shadow = readLightShadow(light);
    if (shadow === null) continue;
    saved.push({ shadow, autoUpdate: shadow.autoUpdate });
    shadow.autoUpdate = false;
  }
  const legacy =
    renderer !== null && renderer !== undefined ? asLegacyShadowMap(renderer.shadowMap) : null;
  const prevRendererAuto = legacy !== null ? legacy.autoUpdate : null;
  if (legacy !== null) {
    legacy.autoUpdate = false;
  }
  return () => {
    for (const entry of saved) {
      entry.shadow.autoUpdate = entry.autoUpdate;
    }
    if (legacy !== null && prevRendererAuto !== null) {
      legacy.autoUpdate = prevRendererAuto;
    }
  };
}

export function generatePmremFromScene(
  renderer: StageRenderer,
  scene: THREE.Scene,
  sigma = 0.04,
  near?: number,
  far?: number,
): StagePmremRenderTarget | null {
  if (isWebGPURenderer(renderer)) {
    if (!renderer.hasInitialized()) return null;
    const pmrem = new WebGPUPMREMGenerator(renderer);
    try {
      return pmrem.fromScene(scene, sigma, near, far);
    } finally {
      pmrem.dispose();
    }
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  try {
    return pmrem.fromScene(scene, sigma, near, far);
  } finally {
    pmrem.dispose();
  }
}

export function readRendererPerfSnapshot(renderer: StageRenderer): RendererPerfSnapshot {
  const kind = getRendererBackendKind(renderer);
  renderer.getDrawingBufferSize(scratchSize);
  if (isWebGPURenderer(renderer)) {
    const { render, memory } = renderer.info;
    return {
      backend: kind,
      drawCalls: render.drawCalls,
      triangles: render.triangles,
      calls: render.calls,
      frameCalls: render.frameCalls,
      programs: memory.programs,
      geometries: memory.geometries,
      textures: memory.textures,
      renderTargets: memory.renderTargets,
      totalMemoryBytes: memory.total,
      drawingBufferWidth: scratchSize.x,
      drawingBufferHeight: scratchSize.y,
    };
  }
  const { render, memory, programs } = renderer.info;
  return {
    backend: 'webgl',
    drawCalls: render.calls,
    triangles: render.triangles,
    calls: render.calls,
    frameCalls: render.calls,
    programs: programs?.length ?? 0,
    geometries: memory.geometries,
    textures: memory.textures,
    renderTargets: 0,
    totalMemoryBytes: 0,
    drawingBufferWidth: scratchSize.x,
    drawingBufferHeight: scratchSize.y,
  };
}
