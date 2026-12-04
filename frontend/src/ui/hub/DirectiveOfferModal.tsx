// Forced 3-choice campaign directive offer modal after conquering a sector.
import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore, type HubOverlayId } from '../../client/overlay-store';
import type { ContentId } from '../../core/index';
import { ActionButton } from '../kit/index';
import styles from './DirectiveOfferModal.module.css';
import type { HubDirectiveOfferView } from './types';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.closest('[inert], [hidden]') === null && el.tabIndex >= 0,
  );
}

export function useHubModalFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  overlayId: HubOverlayId,
  initialFocusRef?: RefObject<HTMLElement | null>,
): boolean {
  const isTopMost = useOverlayStore((s) => s.stack[s.stack.length - 1]?.id === overlayId);

  useEffect(() => {
    const prev =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const container = containerRef.current;
    if (container !== null) {
      const target = initialFocusRef?.current ?? getFocusableElements(container)[0];
      target?.focus();
    }
    return () => {
      if (prev !== null && prev.isConnected) {
        prev.focus();
      }
    };
  }, [containerRef, initialFocusRef]);

  useEffect(() => {
    if (!isTopMost) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.defaultPrevented) {
        return;
      }
      const container = containerRef.current;
      if (container === null) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) {
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && container.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [containerRef, isTopMost]);

  return isTopMost;
}

export interface DirectiveOfferModalProps {
  readonly offer: HubDirectiveOfferView;
  readonly onChooseDirective: (directiveId: ContentId) => void;
}

export function DirectiveOfferModal({ offer, onChooseDirective }: DirectiveOfferModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  useHubModalFocusTrap(dialogRef, 'hub-directive-offer');

  return (
    <div
      className={styles['backdrop']}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.offer.title')}
      data-testid="hub-directive-offer-modal"
    >
      <div ref={dialogRef} className={styles['dialog']}>
        <header className={styles['header']}>
          <div className={styles['kicker']}>{t('hub.offer.kicker')}</div>
          <h2 className={styles['title']}>{t('hub.offer.title')}</h2>
          <p className={styles['subtitle']}>{t('hub.offer.subtitle')}</p>
        </header>

        <div className={styles['grid']}>
          {offer.choices.map((choice) => (
            <article key={choice.id} className={styles['card']}>
              <div>
                <h3 className={styles['cardTitle']}>
                  {t(choice.titleKey, { defaultValue: choice.titleKey })}
                </h3>
                <p className={styles['cardDesc']}>
                  {t(choice.descKey, { defaultValue: choice.descKey })}
                </p>
              </div>
              <ActionButton
                variant="primary"
                size="md"
                className={styles['chooseBtn']}
                onClick={() => {
                  onChooseDirective(choice.id);
                }}
              >
                {t('hub.offer.select_btn')}
              </ActionButton>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
