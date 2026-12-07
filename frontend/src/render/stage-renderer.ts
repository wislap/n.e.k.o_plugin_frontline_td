import * as THREE from 'three';
import { context } from 'three/tsl';
import {
  PMREMGenerator as WebGPUPMREMGenerator,
  type CubeRenderTarget,
  type PassNode,
  type WebGPURenderer,
} from 'three/webgpu';

export type StageRenderer = WebGPURenderer | THREE.WebGLRenderer;

type RendererBackendKind = 'webgpu' | 'webgl-fallback' | 'webgl' | 'unknown';

export type StagePmremRenderTarget = THREE.RenderTarget | CubeRenderTarget;

export interface WebGPUAdapterSummary {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
  readonly isFallbackAdapter?: boolean;
}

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

interface RendererDeviceLostEvent {
  readonly api: 'WebGPU' | 'WebGL';
  readonly message: string;
  readonly reason: string | null;
}

export interface RendererLossHandlers {
  readonly onLost: (event: RendererDeviceLostEvent) => void;
  readonly onRestored?: () => void;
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

function extractAdapterSummary(raw: unknown): WebGPUAdapterSummary | undefined {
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

export function isWebGPURenderer(renderer: unknown): renderer is WebGPURenderer {
  return (
    isObjectRecord(renderer) &&
    (renderer['isWebGPURenderer'] === true || renderer['isRenderer'] === true)
  );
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

export function isSoftwareRendererBackend(target: unknown): boolean {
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
    const rt = pmrem.fromScene(scene, sigma, near, far);
    pmrem.dispose();
    return rt;
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(scene, sigma, near, far);
  pmrem.dispose();
  return rt;
}

export async function compileWithPassNodeAsync(
  renderer: WebGPURenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null,
  passNode: PassNode | null,
): Promise<void> {
  if (passNode === null) {
    await renderer.compileAsync(scene, camera, targetScene);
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

  if (typeof passNode.setSize === 'function') {
    renderer.getDrawingBufferSize(scratchSize);
    passNode.setSize(scratchSize.x, scratchSize.y);
  }

  renderer.setRenderTarget(passNode.renderTarget);
  if (typeof renderer.setMRT === 'function') {
    const passMrt = typeof passNode.getMRT === 'function' ? passNode.getMRT() : null;
    renderer.setMRT(passMrt);
  }
  if (passNode.contextNode != null) {
    const baseData =
      isObjectRecord(prevContextNode) && isObjectRecord(prevContextNode['value'])
        ? prevContextNode['value']
        : {};
    const passCtx: unknown = passNode.contextNode;
    const passData =
      isObjectRecord(passCtx) && isObjectRecord(passCtx['value']) ? passCtx['value'] : {};
    renderer.contextNode = context({ ...baseData, ...passData });
  }

  try {
    await renderer.compileAsync(scene, camera, targetScene);
  } finally {
    renderer.setRenderTarget(prevRt);
    if (typeof renderer.setMRT === 'function') {
      renderer.setMRT(prevMrt);
    }
    renderer.contextNode = prevContextNode;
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

export function isRendererContextLost(renderer: StageRenderer): boolean {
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

interface EventTargetLike {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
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

export function subscribeRendererLoss(
  renderer: StageRenderer,
  handlers: RendererLossHandlers,
): () => void {
  let disposed = false;
  const domElement = readRendererEventTarget(renderer);

  const onCanvasLost = (event: Event): void => {
    if (disposed) return;
    if ('preventDefault' in event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    handlers.onLost({
      api: getRendererBackendKind(renderer) === 'webgpu' ? 'WebGPU' : 'WebGL',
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

  let restoreDeviceLost: (() => void) | null = null;
  if (isWebGPURenderer(renderer)) {
    const prevOnDeviceLost = renderer.onDeviceLost;
    const wrappedOnDeviceLost: typeof renderer.onDeviceLost = (info) => {
      if (!disposed) {
        handlers.onLost({
          api: info.api,
          message: info.message,
          reason: info.reason,
        });
      }
      if (typeof prevOnDeviceLost === 'function' && prevOnDeviceLost !== wrappedOnDeviceLost) {
        prevOnDeviceLost.call(renderer, info);
      }
    };
    renderer.onDeviceLost = wrappedOnDeviceLost;
    restoreDeviceLost = () => {
      if (renderer.onDeviceLost === wrappedOnDeviceLost) {
        renderer.onDeviceLost = prevOnDeviceLost;
      }
    };
  }

  return () => {
    disposed = true;
    restoreDeviceLost?.();
    if (domElement !== null) {
      domElement.removeEventListener('webglcontextlost', onCanvasLost);
      domElement.removeEventListener('webglcontextrestored', onCanvasRestored);
    }
  };
}
