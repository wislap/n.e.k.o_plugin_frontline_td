// Shared U1 Aerospace Swiss-FUI modal & drawer shell for all Command Hub overlays:
// centralizes overlay stack zIndex/inert resolution, accessible dialog ARIA,
// modal focus trapping, backdrop dismiss, header chrome, and FUI CSS tokens.
import { useRef, type ReactNode } from 'react';
import {
  isOverlayTopMost,
  overlayZIndex,
  useOverlayStore,
  type OverlayEntry,
} from '../../client/overlay-store';
import { IconClose } from '../icons';
import { cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './HubModalShell.module.css';

type HubModalSize = 'sm' | 'md' | 'lg' | 'offer' | 'xl';

export interface HubModalShellProps {
  readonly overlayId: OverlayEntry['id'];
  readonly variant?: 'dialog' | 'drawer' | undefined;
  readonly size?: HubModalSize | undefined;
  readonly ariaLabel: string;
  readonly 'data-testid': string;
  readonly title?: string | undefined;
  readonly headerMeta?: ReactNode | undefined;
  readonly closeLabel?: string | undefined;
  readonly closeTestId?: string | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
  readonly surfaceClassName?: string | undefined;
  readonly children: ReactNode;
}

const SIZE_CLASS: Readonly<Record<HubModalSize, string | undefined>> = {
  sm: styles['sizeSm'],
  md: styles['sizeMd'],
  lg: styles['sizeLg'],
  offer: styles['sizeOffer'],
  xl: styles['sizeXl'],
};

export function HubModalShell({
  overlayId,
  variant = 'dialog',
  size = 'lg',
  ariaLabel,
  'data-testid': testId,
  title,
  headerMeta,
  closeLabel,
  closeTestId,
  onClose,
  zIndex: zIndexProp,
  isTopMost: isTopMostProp,
  inert: inertProp,
  surfaceClassName,
  children,
}: HubModalShellProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const stack = useOverlayStore((s) => s.stack);
  const inStack = stack.some((entry) => entry.id === overlayId);
  const zIndex = zIndexProp ?? overlayZIndex(stack, overlayId);
  const isTopMost =
    isTopMostProp ?? (inStack ? isOverlayTopMost(stack, overlayId) : stack.length === 0);
  const isInert = inertProp ?? !isTopMost;

  useModalFocusTrap({
    containerRef: variant === 'drawer' ? drawerRef : surfaceRef,
    active: true,
    isTopMost,
  });

  const headerNode =
    title !== undefined ? (
      <header className={styles['header']}>
        <div className={styles['titleGroup']}>
          <h2 className={styles['title']}>{title}</h2>
          {headerMeta}
        </div>
        {onClose !== undefined && (
          <button
            type="button"
            className={styles['closeBtn']}
            onClick={onClose}
            title={closeLabel}
            aria-label={closeLabel}
            data-testid={closeTestId}
          >
            <IconClose size={14} />
          </button>
        )}
      </header>
    ) : null;

  const surfaceClasses = cx(
    styles['surface'],
    variant === 'drawer' ? styles['drawer'] : cx(styles['dialog'], SIZE_CLASS[size]),
    surfaceClassName,
  );

  return (
    <div
      className={cx(styles['backdrop'], variant === 'drawer' && styles['backdropDrawer'])}
      style={{ zIndex }}
      inert={isInert}
      aria-hidden={isInert || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      data-testid={testId}
      onClick={(e) => {
        if (onClose !== undefined && isTopMost && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {variant === 'drawer' ? (
        <aside ref={drawerRef} className={surfaceClasses}>
          {headerNode}
          {children}
        </aside>
      ) : (
        <div ref={surfaceRef} className={surfaceClasses}>
          {headerNode}
          {children}
        </div>
      )}
    </div>
  );
}

export { styles as hubModalShellStyles };
