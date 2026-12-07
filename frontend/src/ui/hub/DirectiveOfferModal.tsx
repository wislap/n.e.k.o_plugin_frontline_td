// Forced 3-choice campaign directive offer modal after conquering a sector.
import { useTranslation } from 'react-i18next';
import type { ContentId } from '../../core/index';
import { ActionButton } from '../kit/index';
import styles from './DirectiveOfferModal.module.css';
import { HubModalShell } from './HubModalShell';
import type { HubDirectiveOfferView } from './types';

export interface DirectiveOfferModalProps {
  readonly offer: HubDirectiveOfferView;
  readonly onChooseDirective: (directiveId: ContentId) => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

const MODAL_TEST_ID = 'hub-directive-offer-modal';

export function DirectiveOfferModal({
  offer,
  onChooseDirective,
  zIndex,
  isTopMost,
  inert,
}: DirectiveOfferModalProps) {
  const { t } = useTranslation();

  return (
    <HubModalShell
      overlayId="hub-directive-offer"
      size="offer"
      ariaLabel={t('hub.offer.title')}
      data-testid={MODAL_TEST_ID}
      surfaceClassName={styles['offerSurface']}
      zIndex={zIndex}
      isTopMost={isTopMost}
      inert={inert}
    >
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
    </HubModalShell>
  );
}
