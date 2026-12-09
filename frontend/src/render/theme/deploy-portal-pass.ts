// GPU Dual-Buffer Hexagonal Holographic Portal Pass (TSL / RenderPipeline):
// captures a Linear HalfFloat snapshot of the post-processed Hub War Table
// at the exact scale-matched midpoint frame, then radially expands an optical
// prism + hex honeycomb energy wavefront centered on the projected HQ pixel
// while zooming the surrounding War Table outward in optical-flow lockstep
// with the Battle camera — achieving a 0%-discontinuity single-take shot.
//
// Coordinate note: TSL `screenUV` is top-down (`y = 0` top, `y = 1` bottom),
// whereas `stagePortalState.originY` is stored bottom-up (`proj.y * 0.5 + 0.5`),
// so `originY` is flipped via `1 - stagePortalState.originY` when uploading `uOrigin`.
import * as THREE from 'three';
import {
  Node,
  NodeUpdateType,
  RenderTarget,
  type NodeFrame,
  type TextureNode,
  type UniformNode,
} from 'three/webgpu';
import {
  abs,
  clamp,
  convertToTexture,
  dot,
  exp,
  float,
  Fn,
  If,
  length,
  max,
  mix,
  mod,
  normalize,
  screenUV,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { stagePortalState } from '../stage-transition-state';

const HEX_RATIO = vec2(1.0, 1.7320508);
const HEX_HALF = HEX_RATIO.mul(0.5);
const HEX_NORM = normalize(HEX_RATIO);
const UV_MIN = vec2(0.001, 0.001);
const UV_MAX = vec2(0.999, 0.999);

interface RttNodeLike extends TextureNode {
  readonly isRTTNode: true;
  readonly renderTarget: RenderTarget;
  autoUpdate: boolean;
  textureNeedsUpdate: boolean;
}

function isRttNode(node: TextureNode): node is RttNodeLike {
  return 'isRTTNode' in node && (node as { readonly isRTTNode?: unknown }).isRTTNode === true;
}

function shrinkRenderTargetToIdle(rt: RenderTarget): void {
  if (rt.width > 1 || rt.height > 1) {
    rt.setSize(1, 1);
  }
}

const hexEdgeFactor = Fn(([p]: [Node<'vec2'>]) => {
  const a = mod(p, HEX_RATIO).sub(HEX_HALF);
  const b = mod(p.sub(HEX_HALF), HEX_RATIO).sub(HEX_HALF);
  const gv = select(dot(a, a).lessThan(dot(b, b)), a, b);
  const edgeDist = float(0.5).sub(max(abs(gv.x), dot(abs(gv), HEX_NORM)));
  return smoothstep(0.025, 0.11, edgeDist).oneMinus();
});

export class DeployPortalNode extends Node<'vec4'> {
  readonly inputNode: Node;
  private readonly inputTexNode: TextureNode;
  private readonly ownsInputTexNode: boolean;
  private readonly hubSnapshotRT: RenderTarget;
  private readonly hubTexNode: TextureNode;
  private readonly uActive: UniformNode<'float', number>;
  private readonly uProgress: UniformNode<'float', number>;
  private readonly uZoom: UniformNode<'float', number>;
  private readonly uOrigin: UniformNode<'vec2', THREE.Vector2>;
  private readonly uTime: UniformNode<'float', number>;
  private readonly uAspect: UniformNode<'float', number>;
  private readonly sizeScratch = new THREE.Vector2();
  private hasLocalSnapshot = false;

  constructor(inputNode: Node, sourceTexNode?: TextureNode | null) {
    super('vec4');
    this.inputNode = inputNode;
    this.inputTexNode = sourceTexNode ?? convertToTexture(inputNode);
    this.ownsInputTexNode =
      sourceTexNode == null && this.inputTexNode !== inputNode && isRttNode(this.inputTexNode);
    this.updateBeforeType = NodeUpdateType.FRAME;

    this.hubSnapshotRT = new RenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.hubSnapshotRT.texture.name = 'DeployPortal.HubSnapshot';
    this.hubSnapshotRT.texture.colorSpace = THREE.NoColorSpace;
    this.hubSnapshotRT.texture.generateMipmaps = false;

    this.hubTexNode = texture(this.hubSnapshotRT.texture);
    this.uActive = uniform(0);
    this.uProgress = uniform(0);
    this.uZoom = uniform(1);
    this.uOrigin = uniform(new THREE.Vector2(0.5, 0.5));
    this.uTime = uniform(0);
    this.uAspect = uniform(16 / 9);

    this.syncBeforeRender();
  }

  /**
   * Gates optional intermediate RTT capture so idle frames bypass the extra
   * blit completely and release full-res intermediate VRAM while midpoint/active
   * frames produce a clean texture input.
   */
  syncBeforeRender(): void {
    if (this.ownsInputTexNode && isRttNode(this.inputTexNode)) {
      const needsTexture =
        stagePortalState.captureRequested || (stagePortalState.active && this.hasLocalSnapshot);
      this.inputTexNode.autoUpdate = needsTexture;
      this.inputTexNode.textureNeedsUpdate = needsTexture;
      if (!needsTexture) {
        shrinkRenderTargetToIdle(this.inputTexNode.renderTarget);
      }
    }
  }

  override updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer;
    if (renderer === null) {
      return undefined;
    }

    const size = renderer.getDrawingBufferSize(this.sizeScratch);
    this.uAspect.value = size.width / Math.max(1, size.height);

    // Flip bottom-up NDC-derived originY to top-down `screenUV` coordinates.
    const originX = stagePortalState.originX;
    const originY = 1 - stagePortalState.originY;

    if (stagePortalState.captureRequested) {
      const srcTex = this.inputTexNode.value;
      const w = Math.max(1, srcTex.width);
      const h = Math.max(1, srcTex.height);
      if (
        this.hubSnapshotRT.texture.type !== srcTex.type ||
        this.hubSnapshotRT.texture.format !== srcTex.format
      ) {
        this.hubSnapshotRT.texture.type = srcTex.type;
        this.hubSnapshotRT.texture.format = srcTex.format;
        this.hubSnapshotRT.texture.needsUpdate = true;
      }
      if (this.hubSnapshotRT.width !== w || this.hubSnapshotRT.height !== h) {
        this.hubSnapshotRT.setSize(w, h);
      }

      renderer.copyTextureToTexture(srcTex, this.hubSnapshotRT.texture);
      this.hasLocalSnapshot = true;
      stagePortalState.captured = true;
      stagePortalState.captureRequested = false;

      this.uActive.value = 1;
      this.uProgress.value = 0;
      this.uZoom.value = 1;
      this.uOrigin.value.set(originX, originY);
      this.uTime.value = stagePortalState.timeSec;
      return undefined;
    }

    if (stagePortalState.active && this.hasLocalSnapshot) {
      this.uActive.value = 1;
      this.uProgress.value = stagePortalState.progress;
      this.uZoom.value = stagePortalState.zoomRatio;
      this.uOrigin.value.set(originX, originY);
      this.uTime.value = stagePortalState.timeSec;
      return undefined;
    }

    this.hasLocalSnapshot = false;
    this.uActive.value = 0;
    shrinkRenderTargetToIdle(this.hubSnapshotRT);
    return undefined;
  }

  override setup(): Node {
    const {
      inputNode,
      inputTexNode,
      hubTexNode,
      uActive,
      uProgress,
      uZoom,
      uOrigin,
      uTime,
      uAspect,
    } = this;

    return Fn(() => {
      const outColor = vec4(0, 0, 0, 1).toVar();

      If(uActive.greaterThan(0.5), () => {
        const uvCoord = screenUV;
        const diff = uvCoord.sub(uOrigin);
        const dVec = vec2(diff.x.mul(uAspect), diff.y);
        const r = length(dVec);
        const dir = select(r.greaterThan(1e-4), diff.div(r), vec2(0.0, 0.0));

        const hexLine = hexEdgeFactor(dVec.mul(19.0));
        const maxR = length(
          vec2(
            max(uOrigin.x, float(1.0).sub(uOrigin.x)).mul(uAspect),
            max(uOrigin.y, float(1.0).sub(uOrigin.y)),
          ),
        ).add(0.18);
        const front = uProgress.mul(maxR);
        const rWarp = r.add(hexLine.sub(0.5).mul(0.018));

        const reveal = smoothstep(front.sub(0.024), front.add(0.012), rWarp).oneMinus();
        const edgeFade = smoothstep(0.92, 1.0, uProgress).oneMinus();
        const ringArg = rWarp.sub(front).div(0.022);
        const ringCore = exp(ringArg.mul(ringArg).negate())
          .mul(smoothstep(0.0, 0.06, uProgress))
          .mul(edgeFade);
        const outerShock = smoothstep(0.0, 0.1, abs(rWarp.sub(front)))
          .oneMinus()
          .mul(step(front, rWarp))
          .mul(edgeFade);

        const hubUv = clamp(diff.div(max(1.0, uZoom)).add(uOrigin), UV_MIN, UV_MAX);
        const hubBase = hubTexNode.sample(hubUv).rgb;
        const scanBand = float(0.85).add(sin(uvCoord.y.mul(420.0).add(uTime.mul(22.0))).mul(0.15));
        const hubCol = hubBase.add(
          vec3(0.08, 0.45, 0.65).mul(outerShock.mul(hexLine).mul(scanBand).mul(0.55)),
        );

        const prismOff = dir.mul(ringCore.mul(0.0042));
        const batR = inputTexNode.sample(clamp(uvCoord.add(prismOff), UV_MIN, UV_MAX)).r;
        const batG = inputTexNode.sample(uvCoord).g;
        const batB = inputTexNode.sample(clamp(uvCoord.sub(prismOff), UV_MIN, UV_MAX)).b;
        const batCol = vec3(batR, batG, batB);

        const col = mix(hubCol, batCol, reveal).toVar();
        col.addAssign(vec3(0.18, 0.84, 1.0).mul(ringCore.mul(float(0.7).add(hexLine.mul(0.65)))));
        col.addAssign(vec3(0.86, 0.98, 1.0).mul(ringCore.mul(ringCore).mul(0.55)));
        outColor.assign(vec4(col, 1.0));
      }).Else(() => {
        outColor.assign(inputNode);
      });

      return outColor;
    })();
  }

  override dispose(): void {
    this.hasLocalSnapshot = false;
    if (this.ownsInputTexNode) {
      this.inputTexNode.dispose();
    }
    this.hubSnapshotRT.dispose();
    super.dispose();
  }
}

export function deployPortal(
  inputNode: Node,
  sourceTexNode?: TextureNode | null,
): DeployPortalNode {
  return new DeployPortalNode(inputNode, sourceTexNode);
}
