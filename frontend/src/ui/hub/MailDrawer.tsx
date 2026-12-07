// Audit Mail drawer showing dispatch logs with unread dot and mark-read action.
import { useTranslation } from 'react-i18next';
import { ActionButton, cx } from '../kit/index';
import { HubModalShell } from './HubModalShell';
import styles from './MailDrawer.module.css';
import type { MailInstanceView } from './types';

export interface MailDrawerProps {
  readonly mails: readonly MailInstanceView[];
  readonly unreadCount: number;
  readonly onMarkMailRead: (instanceId: string) => void;
  readonly onClose: () => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

function resolveMailParams(
  rawParams: Readonly<Record<string, string | number>> | undefined,
  translate: (key: string, fallback: string) => string,
): Record<string, string | number> {
  const params: Record<string, string | number> = rawParams !== undefined ? { ...rawParams } : {};
  const scenarioTitleKey = rawParams?.['scenarioTitleKey'];
  if (typeof scenarioTitleKey === 'string' && scenarioTitleKey.length > 0) {
    const legacyScenario = rawParams?.['scenario'];
    params['scenario'] = translate(
      scenarioTitleKey,
      typeof legacyScenario === 'string' ? legacyScenario : scenarioTitleKey,
    );
  }
  const projectTitleKey = rawParams?.['projectTitleKey'];
  if (typeof projectTitleKey === 'string' && projectTitleKey.length > 0) {
    const legacyProject = rawParams?.['project'];
    params['project'] = translate(
      projectTitleKey,
      typeof legacyProject === 'string' ? legacyProject : projectTitleKey,
    );
  }
  if (rawParams !== undefined && 'credits' in rawParams) {
    if (params['research'] === undefined) params['research'] = 0;
    if (params['practice'] === undefined) params['practice'] = 0;
  }
  return params;
}

const DRAWER_TEST_ID = 'hub-mail-drawer';

export function MailDrawer({
  mails,
  unreadCount,
  onMarkMailRead,
  onClose,
  zIndex,
  isTopMost,
  inert,
}: MailDrawerProps) {
  const { t } = useTranslation();

  const translateKey = (key: string, fallback: string): string =>
    t(key, { defaultValue: fallback });

  return (
    <HubModalShell
      overlayId="hub-mail"
      variant="drawer"
      ariaLabel={t('hub.mail.title')}
      data-testid={DRAWER_TEST_ID}
      title={t('hub.mail.title')}
      headerMeta={
        unreadCount > 0 ? (
          <span className={styles['unreadBadge']}>
            {t('hub.mail.unread_badge', { count: unreadCount })}
          </span>
        ) : null
      }
      closeLabel={t('hub.mail.close')}
      onClose={onClose}
      zIndex={zIndex}
      isTopMost={isTopMost}
      inert={inert}
    >
      <div className={styles['list']}>
        {mails.length === 0 ? (
          <p className={styles['empty']}>{t('hub.mail.empty')}</p>
        ) : (
          mails.map((mail) => {
            const params = resolveMailParams(mail.params, translateKey);
            return (
              <article
                key={mail.instanceId}
                className={cx(styles['mailCard'], !mail.read && styles['mailCardUnread'])}
              >
                <div className={styles['mailHeader']}>
                  <div className={styles['subjectRow']}>
                    {!mail.read && <span className={styles['unreadDot']} aria-hidden="true" />}
                    <h3 className={styles['subject']}>
                      {t(mail.subjectKey, { ...params, defaultValue: mail.subjectKey })}
                    </h3>
                  </div>
                </div>
                <div className={styles['meta']}>
                  <span>{t(mail.senderKey, { ...params, defaultValue: mail.senderKey })}</span>
                  <span>{mail.receivedAt}</span>
                </div>
                <p className={styles['body']}>
                  {t(mail.bodyKey, { ...params, defaultValue: mail.bodyKey })}
                </p>
                {!mail.read && (
                  <div className={styles['footer']}>
                    <ActionButton
                      variant="default"
                      size="sm"
                      onClick={() => {
                        onMarkMailRead(mail.instanceId);
                      }}
                    >
                      {t('hub.mail.mark_read')}
                    </ActionButton>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </HubModalShell>
  );
}
