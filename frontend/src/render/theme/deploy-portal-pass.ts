// GPU Dual-Buffer Hexagonal Holographic Portal Pass: captures a Linear
// HalfFloat snapshot of the post-processed Hub War Table at the exact
// scale-matched midpoint frame, then radially expands an optical prism + hex
// honeycomb energy wavefront centered on the projected HQ pixel while zooming
// the surrounding War Table outward in optical-flow lockstep with the Battle
// camera — achieving a 0%-discontinuity true single-take deployment shot.
import * as THREE from 'three';
import { CopyMaterial, Pass } from 'postprocessing';
import { stagePortalState } from '../stage-transition-state';

const PORTAL_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const PORTAL_FRAG = /* glsl */ `
  uniform sampler2D uHubTex;
  uniform sampler2D uBattleTex;
  uniform float uProgress;
  uniform float uZoom;
  uniform vec2 uOrigin;
  uniform float uTime;
  uniform float uAspect;
  varying vec2 vUv;

  float hexEdgeFactor(vec2 p) {
    const vec2 r = vec2(1.0, 1.7320508);
    const vec2 h = r * 0.5;
    vec2 a = mod(p, r) - h;
    vec2 b = mod(p - h, r) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    float edgeDist = 0.5 - max(abs(gv.x), dot(abs(gv), normalize(r)));
    return 1.0 - smoothstep(0.025, 0.11, edgeDist);
  }

  void main() {
    vec2 diff = vUv - uOrigin;
    vec2 dVec = vec2(diff.x * uAspect, diff.y);
    float r = length(dVec);
    vec2 dir = r > 1e-4 ? diff / r : vec2(0.0);

    float hexLine = hexEdgeFactor(dVec * 19.0);
    float maxR = length(
      vec2(max(uOrigin.x, 1.0 - uOrigin.x) * uAspect, max(uOrigin.y, 1.0 - uOrigin.y))
    ) + 0.18;
    float front = uProgress * maxR;
    float rWarp = r + (hexLine - 0.5) * 0.018;

    float reveal = 1.0 - smoothstep(front - 0.024, front + 0.012, rWarp);
    float edgeFade = 1.0 - smoothstep(0.92, 1.0, uProgress);
    float ringArg = (rWarp - front) / 0.022;
    float ringCore = exp(-(ringArg * ringArg)) * smoothstep(0.0, 0.06, uProgress) * edgeFade;
    float outerShock = (1.0 - smoothstep(0.0, 0.1, abs(rWarp - front))) * step(front, rWarp) * edgeFade;

    vec2 hubUv = clamp(diff / max(1.0, uZoom) + uOrigin, vec2(0.001), vec2(0.999));
    vec3 hubCol = texture2D(uHubTex, hubUv).rgb;
    float scanBand = 0.85 + 0.15 * sin(vUv.y * 420.0 - uTime * 22.0);
    hubCol += vec3(0.08, 0.45, 0.65) * (outerShock * hexLine * scanBand * 0.55);

    vec2 prismOff = dir * (0.0042 * ringCore);
    float batR = texture2D(uBattleTex, clamp(vUv + prismOff, vec2(0.001), vec2(0.999))).r;
    float batG = texture2D(uBattleTex, vUv).g;
    float batB = texture2D(uBattleTex, clamp(vUv - prismOff, vec2(0.001), vec2(0.999))).b;
    vec3 batCol = vec3(batR, batG, batB);

    vec3 col = mix(hubCol, batCol, reveal);
    col += vec3(0.18, 0.84, 1.0) * (ringCore * (0.7 + hexLine * 0.65));
    col += vec3(0.86, 0.98, 1.0) * (ringCore * ringCore * 0.55);

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export class DeployPortalPass extends Pass {
  private hubSnapshotRT: THREE.WebGLRenderTarget | null = null;
  private readonly copyMaterial: CopyMaterial;
  private readonly portalMaterial: THREE.ShaderMaterial;

  constructor() {
    super('DeployPortalPass');
    this.needsSwap = false;
    this.enabled = true;
    this.copyMaterial = new CopyMaterial();
    this.portalMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uHubTex: { value: null },
        uBattleTex: { value: null },
        uProgress: { value: 0 },
        uZoom: { value: 1 },
        uOrigin: { value: new THREE.Vector2(0.5, 0.5) },
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
      },
      vertexShader: PORTAL_VERT,
      fragmentShader: PORTAL_FRAG,
      toneMapped: false,
      depthWrite: false,
      depthTest: false,
    });
  }

  private ensureSnapshotTarget(width: number, height: number): THREE.WebGLRenderTarget {
    if (
      this.hubSnapshotRT !== null &&
      (this.hubSnapshotRT.width !== width || this.hubSnapshotRT.height !== height)
    ) {
      this.hubSnapshotRT.setSize(width, height);
      return this.hubSnapshotRT;
    }
    if (this.hubSnapshotRT === null) {
      this.hubSnapshotRT = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
      this.hubSnapshotRT.texture.colorSpace = THREE.NoColorSpace;
    }
    return this.hubSnapshotRT;
  }

  override setSize(width: number, height: number): void {
    if (this.hubSnapshotRT !== null) {
      this.hubSnapshotRT.setSize(Math.max(1, width), Math.max(1, height));
    }
  }

  override render(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget | null,
    outputBuffer: THREE.WebGLRenderTarget | null,
  ): void {
    if (inputBuffer === null) {
      return;
    }

    const uniforms = this.portalMaterial.uniforms;
    const aspect = inputBuffer.width / Math.max(1, inputBuffer.height);
    (uniforms['uAspect'] as { value: number }).value = aspect;

    if (stagePortalState.captureRequested) {
      const snapshot = this.ensureSnapshotTarget(inputBuffer.width, inputBuffer.height);
      this.copyMaterial.inputBuffer = inputBuffer.texture;
      this.fullscreenMaterial = this.copyMaterial;
      renderer.setRenderTarget(snapshot);
      renderer.render(this.scene, this.camera);

      stagePortalState.captured = true;
      stagePortalState.captureRequested = false;

      (uniforms['uHubTex'] as { value: THREE.Texture | null }).value = snapshot.texture;
      (uniforms['uBattleTex'] as { value: THREE.Texture | null }).value = inputBuffer.texture;
      (uniforms['uProgress'] as { value: number }).value = 0;
      (uniforms['uZoom'] as { value: number }).value = 1;
      (uniforms['uOrigin'] as { value: THREE.Vector2 }).value.set(
        stagePortalState.originX,
        stagePortalState.originY,
      );
      (uniforms['uTime'] as { value: number }).value = stagePortalState.timeSec;
      this.fullscreenMaterial = this.portalMaterial;
      renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
      renderer.render(this.scene, this.camera);
      return;
    }

    if (stagePortalState.active && this.hubSnapshotRT !== null) {
      (uniforms['uHubTex'] as { value: THREE.Texture | null }).value = this.hubSnapshotRT.texture;
      (uniforms['uBattleTex'] as { value: THREE.Texture | null }).value = inputBuffer.texture;
      (uniforms['uProgress'] as { value: number }).value = stagePortalState.progress;
      (uniforms['uZoom'] as { value: number }).value = stagePortalState.zoomRatio;
      (uniforms['uOrigin'] as { value: THREE.Vector2 }).value.set(
        stagePortalState.originX,
        stagePortalState.originY,
      );
      (uniforms['uTime'] as { value: number }).value = stagePortalState.timeSec;
      this.fullscreenMaterial = this.portalMaterial;
      renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
      renderer.render(this.scene, this.camera);
      return;
    }

    // Idle pass-through copy keeps EffectComposer's renderToScreen chain intact
    // with zero mid-transition shader recompilation.
    this.copyMaterial.inputBuffer = inputBuffer.texture;
    this.fullscreenMaterial = this.copyMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override dispose(): void {
    this.hubSnapshotRT?.dispose();
    this.hubSnapshotRT = null;
    this.copyMaterial.dispose();
    this.portalMaterial.dispose();
    super.dispose();
  }
}
