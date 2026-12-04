// Forced 3-choice campaign directive offer modal after conquering a sector.
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import type { ContentId } from '../../core/index';
import { ActionButton } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './DirectiveOfferModal.module.css';
import type { HubDirectiveOfferView } from './types';

export interface DirectiveOfferModalProps {
  readonly offer: HubDirectiveOfferView;
  readonly onChooseDirective: (directiveId: ContentId) => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

export function DirectiveOfferModal({
  offer,
  onChooseDirective,
  zIndex: zIndexProp,
  isTopMost: isTopMostProp,
  inert: inertProp,
}: DirectiveOfferModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const stack = useOverlayStore((s) => s.stack);
  const stackIdx = stack.findIndex((e) => e.id === 'hub-directive-offer');
  const zIndex = zIndexProp ?? (stackIdx >= 0 ? 1000 + stackIdx * 10 : 1000);
  const isTopMost =
    isTopMostProp ??
    (stackIdx >= 0 ? stack[stack.length - 1]?.id === 'hub-directive-offer' : stack.length === 0);
  const isInert = inertProp ?? !isTopMost;

  useModalFocusTrap({ containerRef: dialogRef, active: true, isTopMost });

  return (
    <div
      className={styles['backdrop']}
      style={{ zIndex }}
      inert={isInert}
      aria-hidden={isInert || undefined}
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
