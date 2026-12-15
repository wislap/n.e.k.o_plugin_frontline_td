// Audio preferences section (ADR 0070, ADR 0085): default-muted opt-in toggle
// and 3 volume sliders matching the Apple HIG frosted light grouped card pattern.
import { useTranslation } from 'react-i18next';
import { DEFAULT_AUDIO_PREFERENCES, type AudioPreferences } from '../../audio/index';
import {
  patchAudioPreference,
  resetAudioPreferences,
  usePersistedAudioPreferences,
} from '../../client/preferences';
import { FieldSlider, FieldSwitch, SettingsHeader } from './MenuControls';
import styles from './MenuControls.module.css';

type VolumeKey = Exclude<keyof AudioPreferences, 'muted'>;

interface VolumeSpec {
  readonly key: VolumeKey;
  readonly labelKey:
    'settings.audio.master_volume' | 'settings.audio.sfx_volume' | 'settings.audio.ui_volume';
}

const VOLUME_SLIDERS: readonly VolumeSpec[] = [
  { key: 'masterVolume', labelKey: 'settings.audio.master_volume' },
  { key: 'sfxVolume', labelKey: 'settings.audio.sfx_volume' },
  { key: 'uiVolume', labelKey: 'settings.audio.ui_volume' },
];

export function AudioSection() {
  const { t } = useTranslation();
  const prefs = usePersistedAudioPreferences();
  const muteDirty = prefs.muted !== DEFAULT_AUDIO_PREFERENCES.muted;

  return (
    <div className={styles['sectionList']}>
      <SettingsHeader
        title={t('settings.audio.title')}
        actions={
          <button
            type="button"
            className={styles['resetTextBtn']}
            onClick={() => {
              resetAudioPreferences();
            }}
          >
            {t('settings.reset_section')}
          </button>
        }
      />

      <div className={styles['groupCard']}>
        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabelWrap']}>
              {muteDirty && <span className={styles['dirtyDot']} aria-hidden="true" />}
              <span className={styles['settingLabel']}>{t('settings.audio.mute')}</span>
            </span>
          </div>
          <div className={styles['settingControl']} data-audio="none">
            <FieldSwitch
              checked={prefs.muted}
              ariaLabel={t('settings.audio.mute')}
              onChange={(next) => {
                patchAudioPreference({ muted: next });
              }}
            />
          </div>
        </div>
      </div>

      <div className={styles['groupLabel']}>{t('settings.audio.group_levels')}</div>
      <div className={styles['groupCard']}>
        {VOLUME_SLIDERS.map(({ key, labelKey }) => {
          const val = prefs[key];
          const dirty = Math.abs(val - DEFAULT_AUDIO_PREFERENCES[key]) >= 0.01;
          const label = t(labelKey);
          return (
            <div key={key} className={styles['settingRow']}>
              <div className={styles['settingInfo']}>
                <span className={styles['settingLabelWrap']}>
                  {dirty && <span className={styles['dirtyDot']} aria-hidden="true" />}
                  <span className={styles['settingLabel']}>{label}</span>
                </span>
              </div>
              <div className={styles['settingControl']}>
                <FieldSlider
                  min={0}
                  max={1}
                  step={0.05}
                  value={val}
                  displayValue={`${Math.round(val * 100)}%`}
                  ariaLabel={label}
                  onChange={(next) => {
                    patchAudioPreference({ [key]: next });
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
