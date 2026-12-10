import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Kbd } from './Kbd';
import styles from './SegmentedTabs.module.css';
import { cx } from './cx';

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  size = 'md',
  surface = 'scrim',
  className,
  ariaLabel,
}: {
  items: readonly {
    value: T;
    label: ReactNode;
    kbd?: string | undefined;
    disabled?: boolean | undefined;
  }[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md' | undefined;
  surface?: 'scrim' | 'inline' | undefined;
  className?: string | undefined;
  ariaLabel?: string | undefined;
}) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeIndex = items.findIndex((item) => item.value === value && !item.disabled);
  const firstEnabledIndex = items.findIndex((item) => !item.disabled);
  const focusableIndex = activeIndex >= 0 ? activeIndex : firstEnabledIndex;

  const moveFocus = (fromIndex: number, step: -1 | 1): void => {
    const count = items.length;
    for (let offset = 1; offset <= count; offset++) {
      const nextIndex = (fromIndex + step * offset + count) % count;
      const candidate = items[nextIndex];
      if (candidate !== undefined && !candidate.disabled) {
        tabRefs.current[nextIndex]?.focus();
        onChange(candidate.value);
        return;
      }
    }
  };

  const focusEdge = (fromEnd: boolean): void => {
    const start = fromEnd ? items.length - 1 : 0;
    const step = fromEnd ? -1 : 1;
    for (let idx = start; idx >= 0 && idx < items.length; idx += step) {
      const candidate = items[idx];
      if (candidate !== undefined && !candidate.disabled) {
        tabRefs.current[idx]?.focus();
        onChange(candidate.value);
        return;
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        moveFocus(index, 1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        moveFocus(index, -1);
        break;
      case 'Home':
        event.preventDefault();
        focusEdge(false);
        break;
      case 'End':
        event.preventDefault();
        focusEdge(true);
        break;
      default:
        break;
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cx(
        styles['list'],
        styles[size],
        surface === 'inline' && styles['inline'],
        className,
      )}
    >
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              tabRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={index === focusableIndex ? 0 : -1}
            disabled={item.disabled}
            onClick={() => {
              onChange(item.value);
            }}
            onKeyDown={(event) => {
              handleKeyDown(event, index);
            }}
            className={cx(styles['tab'], active && styles['active'])}
          >
            {item.kbd !== undefined && item.kbd.length > 0 && <Kbd active={active}>{item.kbd}</Kbd>}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
