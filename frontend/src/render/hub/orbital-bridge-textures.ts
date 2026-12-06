// Procedural PBR & FUI texture generators for the Orbital Command Bridge
// interior: brushed titanium staggered deck plates, hull trim panels, backlit
// operator keypads, 768x384 FUI screens, and VRM contact shadow disc.
import * as THREE from 'three';

export interface ProceduralPbrTextures {
  readonly map: THREE.CanvasTexture;
  readonly roughnessMap: THREE.CanvasTexture;
  readonly bumpMap: THREE.CanvasTexture;
  dispose(): void;
}

export interface KeyboardTexturePair {
  readonly map: THREE.CanvasTexture;
  readonly emissiveMap: THREE.CanvasTexture;
  dispose(): void;
}

export type FuiScreenKind = 'orbital-telemetry' | 'fleet-radar' | 'sector-brief';

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('2D canvas context unavailable');
  }
  return [canvas, ctx];
}

function configureTexture(
  canvas: HTMLCanvasElement,
  srgb: boolean,
  repeatX: number,
  repeatY: number,
  anisotropy = 16,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function detRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createDeckTextures(accentHex: string, hazardHex: string): ProceduralPbrTextures {
  const size = 1024;
  const [albedoCanvas, aCtx] = makeCanvas(size, size);
  const [roughCanvas, rCtx] = makeCanvas(size, size);
  const [bumpCanvas, bCtx] = makeCanvas(size, size);
  const rand = detRand(4123);

  aCtx.fillStyle = '#141b26';
  aCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = 'rgb(96,96,96)';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = 'rgb(138,138,138)';
  bCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 850; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const h = 28 + rand() * 110;
    const alpha = 0.018 + rand() * 0.035;
    aCtx.fillStyle = rand() > 0.5 ? `rgba(195,218,245,${alpha})` : `rgba(4,6,10,${alpha})`;
    aCtx.fillRect(x, y, 1.5, h);
    const rv = Math.round(74 + rand() * 78);
    rCtx.fillStyle = `rgba(${rv},${rv},${rv},0.25)`;
    rCtx.fillRect(x, y, 2.5, h);
  }

  const colW = size / 2;
  const rowH = size / 4;
  for (let gx = 0; gx < 2; gx += 1) {
    for (let gy = 0; gy < 4; gy += 1) {
      const px = gx * colW;
      const py = (gy * rowH + (gx % 2 === 1 ? rowH * 0.5 : 0)) % size;
      const shade = 20 + Math.round(rand() * 7);
      aCtx.fillStyle = `rgb(${shade}, ${shade + 4}, ${shade + 10})`;
      aCtx.fillRect(px + 2, py + 2, colW - 4, rowH - 4);

      aCtx.strokeStyle = '#06080c';
      aCtx.lineWidth = 3;
      aCtx.strokeRect(px + 1, py + 1, colW - 2, rowH - 2);

      aCtx.strokeStyle = 'rgba(180,205,235,0.06)';
      aCtx.lineWidth = 1;
      aCtx.strokeRect(px + 3, py + 3, colW - 6, rowH - 6);

      rCtx.strokeStyle = 'rgb(195,195,195)';
      rCtx.lineWidth = 4;
      rCtx.strokeRect(px + 1, py + 1, colW - 2, rowH - 2);

      bCtx.strokeStyle = 'rgb(40,40,40)';
      bCtx.lineWidth = 4;
      bCtx.strokeRect(px + 1, py + 1, colW - 2, rowH - 2);
    }
  }

  const grateX = size * 0.08;
  const grateW = size * 0.14;
  aCtx.fillStyle = '#090d14';
  aCtx.fillRect(grateX, 0, grateW, size);
  rCtx.fillStyle = 'rgb(212,212,212)';
  rCtx.fillRect(grateX, 0, grateW, size);
  for (let y = 8; y < size; y += 18) {
    aCtx.fillStyle = '#040609';
    aCtx.fillRect(grateX + 12, y, grateW - 24, 9);
    bCtx.fillStyle = 'rgb(42,42,42)';
    bCtx.fillRect(grateX + 12, y, grateW - 24, 9);
  }

  aCtx.fillStyle = accentHex;
  aCtx.globalAlpha = 0.22;
  aCtx.fillRect(grateX + grateW + 14, 0, 2.5, size);
  aCtx.fillStyle = hazardHex;
  aCtx.globalAlpha = 0.2;
  for (let y = 24; y < size; y += 96) {
    aCtx.fillRect(grateX + grateW + 24, y, 2.5, 34);
  }
  aCtx.globalAlpha = 0.28;
  aCtx.fillStyle = '#8aa4c2';
  aCtx.font = '700 12px monospace';
  aCtx.fillText('CMD-DECK // 01', grateX + grateW + 38, 64);
  aCtx.globalAlpha = 1;

  const map = configureTexture(albedoCanvas, true, 4, 4, 16);
  const roughnessMap = configureTexture(roughCanvas, false, 4, 4, 16);
  const bumpMap = configureTexture(bumpCanvas, false, 4, 4, 16);
  return {
    map,
    roughnessMap,
    bumpMap,
    dispose: () => {
      map.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

export function createHullTrimTextures(panelHex: string, accentHex: string): ProceduralPbrTextures {
  const size = 1024;
  const [albedoCanvas, aCtx] = makeCanvas(size, size);
  const [roughCanvas, rCtx] = makeCanvas(size, size);
  const [bumpCanvas, bCtx] = makeCanvas(size, size);
  const rand = detRand(8221);

  aCtx.fillStyle = panelHex;
  aCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = 'rgb(96,96,96)';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = 'rgb(140,140,140)';
  bCtx.fillRect(0, 0, size, size);

  const bands = [0, 160, 420, 720, 900];
  for (let idx = 0; idx < bands.length - 1; idx += 1) {
    const y0 = bands[idx] ?? 0;
    const y1 = bands[idx + 1] ?? size;
    const h = y1 - y0;

    const grad = aCtx.createLinearGradient(0, y0, 0, y1);
    grad.addColorStop(0, 'rgba(0,0,0,0.45)');
    grad.addColorStop(0.06, 'rgba(215,232,255,0.06)');
    grad.addColorStop(0.94, 'rgba(0,0,0,0.12)');
    grad.addColorStop(1, 'rgba(0,0,0,0.52)');
    aCtx.fillStyle = grad;
    aCtx.fillRect(0, y0, size, h);

    aCtx.fillStyle = '#070a0f';
    aCtx.fillRect(0, y0, size, 5);
    bCtx.fillStyle = 'rgb(32,32,32)';
    bCtx.fillRect(0, y0, size, 6);
    rCtx.fillStyle = 'rgb(190,190,190)';
    rCtx.fillRect(0, y0, size, 6);

    for (let x = 256; x < size; x += 256) {
      aCtx.fillStyle = 'rgba(0,0,0,0.72)';
      aCtx.fillRect(x, y0 + 6, 3, h - 10);
      aCtx.fillStyle = 'rgba(200,222,250,0.08)';
      aCtx.fillRect(x + 3, y0 + 6, 1.5, h - 10);
      bCtx.fillStyle = 'rgb(52,52,52)';
      bCtx.fillRect(x, y0 + 6, 3, h - 10);
    }
  }

  for (let x = 40; x < size - 40; x += 24) {
    aCtx.fillStyle = '#06080c';
    aCtx.fillRect(x, 742, 11, 115);
    bCtx.fillStyle = 'rgb(28,28,28)';
    bCtx.fillRect(x, 742, 11, 115);
  }

  for (let i = 0; i < 420; i += 1) {
    const rv = Math.round(72 + rand() * 80);
    rCtx.fillStyle = `rgba(${rv},${rv},${rv},0.25)`;
    rCtx.fillRect(rand() * size, rand() * size, 35 + rand() * 85, 2);
  }

  aCtx.fillStyle = accentHex;
  aCtx.globalAlpha = 0.28;
  aCtx.fillRect(0, 426, size, 4);
  aCtx.globalAlpha = 1;

  const map = configureTexture(albedoCanvas, true, 3, 1, 16);
  const roughnessMap = configureTexture(roughCanvas, false, 3, 1, 16);
  const bumpMap = configureTexture(bumpCanvas, false, 3, 1, 16);
  return {
    map,
    roughnessMap,
    bumpMap,
    dispose: () => {
      map.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

export function createConsoleKeyboardTexture(
  accentHex: string,
  secondaryHex: string,
): KeyboardTexturePair {
  const w = 512;
  const h = 256;
  const [aCan, aCtx] = makeCanvas(w, h);
  const [eCan, eCtx] = makeCanvas(w, h);

  aCtx.fillStyle = '#1b222e';
  aCtx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  aCtx.fillStyle = '#252f3f';
  aCtx.fillRect(14, 185, w - 28, 52);
  aCtx.strokeStyle = 'rgba(200,220,245,0.18)';
  aCtx.strokeRect(14, 185, w - 28, 52);

  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 14; col += 1) {
      const kx = 24 + col * 22;
      const ky = 28 + row * 24;
      aCtx.fillStyle = '#10151e';
      aCtx.fillRect(kx, ky, 18, 18);
      aCtx.strokeStyle = accentHex;
      aCtx.globalAlpha = 0.45;
      aCtx.lineWidth = 1;
      aCtx.strokeRect(kx + 1, ky + 1, 16, 16);
      aCtx.globalAlpha = 1;

      eCtx.strokeStyle = col > 10 && row === 0 ? secondaryHex : accentHex;
      eCtx.lineWidth = 1.2;
      eCtx.strokeRect(kx + 2, ky + 2, 14, 14);
    }
  }

  aCtx.fillStyle = '#0e131b';
  aCtx.fillRect(352, 26, 134, 142);
  for (let s = 0; s < 3; s += 1) {
    const sx = 372 + s * 36;
    aCtx.fillStyle = '#05080d';
    aCtx.fillRect(sx, 42, 10, 108);
    const knobY = 66 + s * 22;
    aCtx.fillStyle = '#60748c';
    aCtx.fillRect(sx - 5, knobY, 20, 12);
    eCtx.fillStyle = s === 2 ? secondaryHex : accentHex;
    eCtx.fillRect(sx - 3, knobY + 4, 16, 4);
  }

  const map = configureTexture(aCan, true, 1, 1, 8);
  const emissiveMap = configureTexture(eCan, true, 1, 1, 8);
  return {
    map,
    emissiveMap,
    dispose: () => {
      map.dispose();
      emissiveMap.dispose();
    },
  };
}

export function createFuiScreenTexture(
  kind: FuiScreenKind,
  primaryHex: string,
  secondaryHex: string,
): THREE.CanvasTexture {
  const w = 768;
  const h = 384;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.fillStyle = '#040912';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(130, 195, 240, 0.09)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  ctx.strokeStyle = primaryHex;
  ctx.globalAlpha = 0.65;
  ctx.lineWidth = 2;
  ctx.strokeRect(14, 14, w - 28, h - 28);
  ctx.globalAlpha = 1;

  ctx.fillStyle = primaryHex;
  ctx.font = '700 16px monospace';
  const title =
    kind === 'orbital-telemetry'
      ? 'SYS // ORBITAL ATTITUDE & TELEMETRY'
      : kind === 'fleet-radar'
        ? 'TAC // ESCORT CORRIDOR VECTOR'
        : 'SEC // DROP ZONE PROFILE';
  ctx.fillText(title, 30, 44);

  if (kind === 'fleet-radar') {
    const cx = 210;
    const cy = 212;
    for (const rad of [42, 82, 122]) {
      ctx.strokeStyle = primaryHex;
      ctx.globalAlpha = rad === 82 ? 0.65 : 0.25;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = secondaryHex;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + 98, cy - 64);
    ctx.stroke();
    ctx.fillStyle = secondaryHex;
    ctx.fillRect(cx + 58, cy - 46, 8, 8);
  } else {
    ctx.strokeStyle = primaryHex;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let x = 36; x < 460; x += 8) {
      const t = (x - 36) / 424;
      const y =
        kind === 'orbital-telemetry'
          ? 215 - Math.sin(t * Math.PI * 3.5) * 48 - Math.cos(t * Math.PI * 9) * 14
          : 265 - Math.exp(-Math.pow((t - 0.52) * 3.8, 2)) * 130 - Math.sin(t * 24) * 7;
      if (x === 36) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.font = '15px monospace';
  const lines =
    kind === 'orbital-telemetry'
      ? ['ALT  412.6 KM', 'INC  051.6 DEG', 'VEL  7.66 KM/S', 'TERM -08.2 DEG', 'SYNC NOMINAL']
      : kind === 'fleet-radar'
        ? ['FRG-01 LOCKED', 'FRG-02 ESCORT', 'RING CLEARANCE', 'POD BAY READY', 'CHUTE ARM 01']
        : ['LZ ALPHA-04', 'ATMOS 1.02 ATM', 'WIND  14 M/S', 'THREAT ELEVATED', 'DROP VECTOR OK'];
  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillStyle = i === lines.length - 1 ? secondaryHex : 'rgba(205, 228, 250, 0.84)';
    ctx.fillText(lines[i] ?? '', 504, 108 + i * 44);
  }

  ctx.fillStyle = 'rgba(0, 0, 0, 0.20)';
  for (let y = 0; y < h; y += 4) {
    ctx.fillRect(0, y, w, 1.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function createContactShadowDisc(): { readonly mesh: THREE.Mesh; dispose(): void } {
  const [canvas, ctx] = makeCanvas(128, 128);
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(0,0,0,0.82)');
  grad.addColorStop(0.45, 'rgba(0,0,0,0.42)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const geo = new THREE.PlaneGeometry(0.98, 0.98);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.88,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, 0.006, 0);
  return {
    mesh,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      tex.dispose();
    },
  };
}
