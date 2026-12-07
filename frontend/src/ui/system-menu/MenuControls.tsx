// Apple HIG Frosted Light form primitives & unified header for System Settings (ADR 0070).
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import { IconClose } from '../icons';
import { cx } from '../kit/index';
import styles from './MenuControls.module.css';

export function SettingsHeader({
  title,
  actions,
}: {
  readonly title: string;
  readonly actions?: ReactNode | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles['sectionHeader']}>
      <h2 className={styles['sectionTitle']}>{title}</h2>
      <div className={styles['sectionHeaderActions']}>
        {actions}
        <button
          type="button"
          className={styles['closeCircleBtn']}
          aria-label={t('settings.close')}
          title={t('settings.close')}
          onClick={() => {
            useOverlayStore.getState().closeAll();
          }}
        >
          <IconClose size={11} />
        </button>
      </div>
    </div>
  );
}

export function FieldSwitch({
  checked,
  ariaLabel,
  onChange,
}: {
  readonly checked: boolean;
  readonly ariaLabel: string;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={cx(styles['switchTrack'], checked && styles['switchTrackOn'])}
      onClick={() => {
        onChange(!checked);
      }}
    >
      <span className={cx(styles['switchKnob'], checked && styles['switchKnobOn'])} />
    </button>
  );
}

export function FieldSlider({
  min,
  max,
  step,
  value,
  displayValue,
  ariaLabel,
  onChange,
}: {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly displayValue: string;
  readonly ariaLabel: string;
  readonly onChange: (next: number) => void;
}) {
  const span = Math.max(1e-6, max - min);
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));
  return (
    <div className={styles['sliderRow']}>
      <div className={styles['sliderControl']}>
        <div className={styles['sliderTrack']}>
          <div className={styles['sliderFill']} style={{ width: `${pct}%` }} />
          <span className={styles['sliderKnob']} style={{ left: `${pct}%` }} />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={ariaLabel}
          aria-valuetext={displayValue}
          className={styles['sliderInput']}
          onChange={(e) => {
            onChange(Number(e.target.value));
          }}
        />
      </div>
      <span className={styles['sliderValue']}>{displayValue}</span>
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export function FieldSegmented<T extends string>({
  value,
  items,
  ariaLabel,
  onChange,
}: {
  readonly value: T;
  readonly items: readonly SegmentedOption<T>[];
  readonly ariaLabel: string;
  readonly onChange: (next: T) => void;
}) {
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabledIndices = items.reduce<number[]>((acc, item, index) => {
    if (item.disabled !== true) {
      acc.push(index);
    }
    return acc;
  }, []);
  const activeIndex = items.findIndex((item) => item.value === value && item.disabled !== true);
  const tabbableIndex = activeIndex >= 0 ? activeIndex : (enabledIndices[0] ?? -1);

  const handleKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ): void => {
    if (enabledIndices.length === 0) {
      return;
    }
    const pos = enabledIndices.indexOf(currentIndex);
    if (pos < 0) {
      return;
    }
    let nextPos: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextPos = (pos + 1) % enabledIndices.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextPos = (pos - 1 + enabledIndices.length) % enabledIndices.length;
    } else if (event.key === 'Home') {
      nextPos = 0;
    } else if (event.key === 'End') {
      nextPos = enabledIndices.length - 1;
    }
    if (nextPos === null) {
      return;
    }
    const targetIndex = enabledIndices[nextPos];
    if (targetIndex === undefined) {
      return;
    }
    const targetItem = items[targetIndex];
    if (targetItem === undefined) {
      return;
    }
    event.preventDefault();
    onChange(targetItem.value);
    btnRefs.current[targetIndex]?.focus();
  };

  return (
    <div className={styles['segTrack']} role="radiogroup" aria-label={ariaLabel}>
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              btnRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={index === tabbableIndex ? 0 : -1}
            disabled={item.disabled}
            className={cx(styles['segBtn'], active && styles['segBtnActive'])}
            onKeyDown={(event) => {
              handleKeyDown(event, index);
            }}
            onClick={() => {
              onChange(item.value);
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
