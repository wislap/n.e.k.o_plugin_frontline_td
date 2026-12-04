// Construction HUD contributions (ADR 0062): build menu first in
// bottom-center (before the road panel) and build preview card in
// bottom-left, with thumbnail renderer injected from app/.
import type { HudPanelDef } from '../../../ui/hud-panels';
import { createBuildMenuPanel, type ThumbnailRenderer } from './BuildMenu';
import { BuildPreviewPanel } from './BuildPreviewPanel';

export type { ThumbnailRenderer };

export function createConstructionHudPanels(opts?: {
  renderThumbnails?: ThumbnailRenderer;
}): readonly HudPanelDef[] {
  return [
    {
      id: 'construction.buildPreview',
      slot: 'bottomLeft',
      order: 10,
      Component: BuildPreviewPanel,
    },
    {
      id: 'construction.buildMenu',
      slot: 'bottomCenter',
      order: 10,
      Component: createBuildMenuPanel(opts?.renderThumbnails),
    },
  ];
}
