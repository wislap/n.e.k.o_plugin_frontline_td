import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveOverlayLayer, useOverlayStore } from '../client/overlay-store';
import { useModalFocusTrap } from './use-modal-focus-trap';
import styles from './ContextLossOverlay.module.css';

export function ContextLossOverlay({ onRebuild }: { readonly onRebuild: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const stack = useOverlayStore((s) => s.stack);
  const layer = resolveOverlayLayer(stack, 'context-lost');
  useModalFocusTrap({ containerRef: ref, active: layer.open, isTopMost: layer.isTopMost });
  return (
    <div
      className={styles['contextOverlay']}
      role="alert"
      ref={ref}
      style={{ zIndex: layer.zIndex }}
      inert={layer.inert}
    >
      <div className={styles['contextCard']}>
        <p className={styles['contextMessage']}>{t('hud.webgl_lost')}</p>
        <button type="button" className={styles['rebuildBtn']} onClick={onRebuild}>
          {t('hud.webgl_rebuild')}
        </button>
      </div>
    </div>
  );
}
