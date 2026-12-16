// App/Host delegated DOM audio router (ADR 0085): handles user-gesture Web Audio
// unlock, keyboard tab/segmented-radio navigation, range-slider micro-detents,
// and bubble-phase ARIA control click routing with dedicated-cue deduplication.
import type { AudioDirector } from '../audio/index';

const TAB_NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

// Minimal Document contract required by the audio runtime and delegated DOM router.
export type AudioDocLike = Pick<
  Document,
  'visibilityState' | 'addEventListener' | 'removeEventListener'
> & {
  readonly activeElement?: unknown;
};

// Minimal EventTarget contract required for root-level delegated UI listeners.
export type AudioEventTargetLike = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

function closestControl(target: EventTarget | null): Element | null {
  if (target === null || typeof target !== 'object' || !('closest' in target)) return null;
  const fn = (target as { closest?: unknown }).closest;
  if (typeof fn !== 'function') return null;
  return (target as Element).closest('button, [role="tab"], [role="switch"], [role="radio"]');
}

function isControlEnabled(control: Element): boolean {
  if (control.closest('[data-audio="none"]') !== null) return false;
  if ('disabled' in control && (control as { disabled?: unknown }).disabled === true) return false;
  return control.getAttribute('aria-disabled') !== 'true';
}

function selectedAttr(control: Element): string | null {
  return control.getAttribute('aria-selected') ?? control.getAttribute('aria-checked');
}

function resolveEnabledRangeInput(
  target: EventTarget | null,
): (object & { readonly value: string }) | null {
  if (target === null || typeof target !== 'object') return null;
  const el = target as Partial<HTMLInputElement>;
  const rawType =
    typeof el.type === 'string'
      ? el.type
      : typeof el.getAttribute === 'function'
        ? (el.getAttribute('type') ?? '')
        : '';
  if (
    typeof el.tagName !== 'string' ||
    el.tagName.toUpperCase() !== 'INPUT' ||
    rawType.toLowerCase() !== 'range' ||
    typeof el.value !== 'string' ||
    el.disabled === true ||
    (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true') ||
    (typeof el.closest === 'function' && el.closest('[data-audio="none"]') !== null)
  ) {
    return null;
  }
  return el as object & { readonly value: string };
}

// Installs delegated pointer, keyboard, click, and range-input UI audio listeners on rootElement.
export function installAudioDomRouter(
  rootElement: AudioEventTargetLike | null,
  doc: AudioDocLike | undefined,
  director: AudioDirector,
  getDedicatedSeq: () => number,
): () => void {
  if (rootElement === null) return () => undefined;
  const onPointerDown = (): void => {
    director.unlockOnGesture();
  };

  let keySnap: {
    seq: number;
    control: Element;
    selected: string | null;
    active: unknown;
  } | null = null;
  const onKeyDownCapture = (event: Event): void => {
    director.unlockOnGesture();
    keySnap = null;
    const key = (event as { readonly key?: unknown }).key;
    if (typeof key !== 'string' || !TAB_NAV_KEYS.has(key)) return;
    const control = closestControl(event.target);
    const role = control?.getAttribute('role');
    if (control !== null && (role === 'tab' || role === 'radio') && isControlEnabled(control)) {
      keySnap = {
        seq: getDedicatedSeq(),
        control,
        selected: selectedAttr(control),
        active: doc?.activeElement ?? null,
      };
    }
  };
  const onKeyDownBubble = (event: Event): void => {
    const snap = keySnap;
    keySnap = null;
    if (
      snap === null ||
      getDedicatedSeq() !== snap.seq ||
      (event as { readonly defaultPrevented?: unknown }).defaultPrevented !== true ||
      !isControlEnabled(snap.control)
    ) {
      return;
    }
    const nextActive = doc?.activeElement ?? null;
    if (
      selectedAttr(snap.control) !== snap.selected ||
      (nextActive !== null && nextActive !== snap.active && nextActive !== snap.control)
    ) {
      director.playUi('ui.tab');
    }
  };

  let clickSnap: {
    seq: number;
    control: Element;
    checked: string | null;
    selected: string | null;
  } | null = null;
  const onClickCapture = (event: Event): void => {
    const control = closestControl(event.target);
    clickSnap =
      control !== null && isControlEnabled(control)
        ? {
            seq: getDedicatedSeq(),
            control,
            checked: control.getAttribute('aria-checked'),
            selected: selectedAttr(control),
          }
        : null;
  };
  const onClickBubble = (event: Event): void => {
    const snap = clickSnap;
    clickSnap = null;
    if (snap === null || getDedicatedSeq() !== snap.seq) return;
    const control = closestControl(event.target) ?? snap.control;
    if (!isControlEnabled(control)) return;
    const role = control.getAttribute('role');
    if (role === 'switch') {
      const nextChecked = control.getAttribute('aria-checked');
      const on = nextChecked !== snap.checked ? nextChecked === 'true' : snap.checked === 'false';
      director.playUi(on ? 'ui.toggle_on' : 'ui.toggle_off');
    } else if (role === 'tab' || role === 'radio') {
      if (snap.selected !== 'true') director.playUi('ui.tab');
    } else if (control.getAttribute('data-audio') === 'confirm') {
      director.playUi('ui.confirm');
    } else {
      director.playUi('ui.click');
    }
  };

  const lastRangeValues = new WeakMap<object, string>();
  const onInput = (event: Event): void => {
    const range = resolveEnabledRangeInput(event.target);
    if (range === null || range.value === lastRangeValues.get(range)) return;
    lastRangeValues.set(range, range.value);
    director.playUi('ui.tick');
  };

  const bindings: readonly [string, EventListener, boolean][] = [
    ['pointerdown', onPointerDown, true],
    ['keydown', onKeyDownCapture, true],
    ['keydown', onKeyDownBubble, false],
    ['click', onClickCapture, true],
    ['click', onClickBubble, false],
    ['input', onInput, false],
  ];
  for (const [type, fn, cap] of bindings) rootElement.addEventListener(type, fn, cap);
  return () => {
    for (const [type, fn, cap] of bindings) rootElement.removeEventListener(type, fn, cap);
  };
}
