// Audit Mail drawer showing dispatch logs with unread dot and mark-read action.
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useHubModalFocusTrap } from './DirectiveOfferModal';
import styles from './MailDrawer.module.css';
import type { MailInstanceView } from './types';

export interface MailDrawerProps {
  readonly mails: readonly MailInstanceView[];
  readonly unreadCount: number;
  readonly onMarkMailRead: (instanceId: string) => void;
  readonly onClose: () => void;
}

export function MailDrawer({ mails, unreadCount, onMarkMailRead, onClose }: MailDrawerProps) {
  const { t } = useTranslation();
  const drawerRef = useRef<HTMLElement>(null);
  useHubModalFocusTrap(drawerRef, 'hub-mail');

  return (
    <div
      className={styles['backdrop']}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.mail.title')}
      data-testid="hub-mail-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside ref={drawerRef} className={styles['drawer']}>
        <header className={styles['header']}>
          <div className={styles['titleGroup']}>
            <h2 className={styles['title']}>{t('hub.mail.title')}</h2>
            {unreadCount > 0 && (
              <span className={styles['unreadBadge']}>
                {t('hub.mail.unread_badge', { count: unreadCount })}
              </span>
            )}
          </div>
          <ActionButton variant="ghost" size="sm" onClick={onClose} title={t('hub.mail.close')}>
            <IconClose size={14} />
          </ActionButton>
        </header>

        <div className={styles['list']}>
          {mails.length === 0 ? (
            <p className={styles['empty']}>{t('hub.mail.empty')}</p>
          ) : (
            mails.map((mail) => {
              const params = mail.params ?? {};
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
      </aside>
    </div>
  );
}
