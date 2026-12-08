// Shared Hub/Battle stage visual constants and renderer tone-mapping helper so
// PersistentStage, PostEffects, SceneLighting, and ThemeBackground stay aligned.
import * as THREE from 'three';
import type { StageRenderer } from '../stage-renderer';
import { VISUAL } from './visual';

export const HUB_SPACE_BG_HEX = '#04070d';
export const HUB_TONE_EXPOSURE = 1.12;

export function lockStageRendererNoToneMapping(gl: StageRenderer): void {
  if (gl.toneMapping !== THREE.NoToneMapping) {
    gl.toneMapping = THREE.NoToneMapping;
  }
}

export function applyStageToneMapping(gl: StageRenderer, hubActive = true): void {
  const targetToneMapping = hubActive ? THREE.AgXToneMapping : THREE.NeutralToneMapping;
  const targetExposure = hubActive ? HUB_TONE_EXPOSURE : VISUAL.post.exposure;
  if (gl.toneMapping !== targetToneMapping) {
    gl.toneMapping = targetToneMapping;
  }
  if (Math.abs(gl.toneMappingExposure - targetExposure) > 1e-4) {
    gl.toneMappingExposure = targetExposure;
  }
}
