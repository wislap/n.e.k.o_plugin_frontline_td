// Shared accessible dialog focus trap (ADR 0070 / 0071):
// traps Tab/Shift+Tab inside the top-most active overlay, re-focuses when
// `isTopMost` transitions true and focus is outside the container, and
// restores prior focus cleanly on close/unmount when still appropriate.
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function isElementFocusable(el: HTMLElement): boolean {
  if (!el.isConnected || el.tabIndex < 0) {
    return false;
  }
  if ('disabled' in el && (el as HTMLButtonElement).disabled) {
    return false;
  }
  return el.closest('[inert], [hidden]') === null;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isElementFocusable,
  );
}

export interface ModalFocusTrapOptions {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly active: boolean;
  readonly isTopMost: boolean;
  readonly initialFocusRef?: RefObject<HTMLElement | null> | undefined;
}

export function useModalFocusTrap({
  containerRef,
  active,
  isTopMost,
  initialFocusRef,
}: ModalFocusTrapOptions): void {
  const prevFocusRef = useRef<HTMLElement | null>(null);

  // Capture trigger focus when activating; restore on deactivation or unmount if still valid.
  useEffect(() => {
    if (!active || typeof document === 'undefined') {
      return;
    }
    const container = containerRef.current;
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    prevFocusRef.current = prev;
    return () => {
      const target = prevFocusRef.current;
      prevFocusRef.current = null;
      if (target === null || !isElementFocusable(target)) {
        return;
      }
      const current = document.activeElement;
      const focusStillHereOrLost =
        current === null ||
        current === document.body ||
        current === document.documentElement ||
        (container !== null && container.contains(current));
      if (focusStillHereOrLost) {
        target.focus();
      }
    };
  }, [active, containerRef]);

  // Focus inside container and trap Tab whenever this modal is active & top-most.
  useEffect(() => {
    if (!active || !isTopMost || typeof document === 'undefined') {
      return;
    }
    const container = containerRef.current;
    if (container !== null) {
      const current = document.activeElement;
      const alreadyInside = current instanceof HTMLElement && container.contains(current);
      if (!alreadyInside) {
        const preferred = initialFocusRef?.current ?? null;
        const target =
          preferred !== null && isElementFocusable(preferred)
            ? preferred
            : (getFocusableElements(container)[0] ?? null);
        if (target !== null) {
          target.focus();
        } else if (container.tabIndex >= 0) {
          container.focus();
        }
      }
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.defaultPrevented) {
        return;
      }
      const el = containerRef.current;
      if (el === null) {
        return;
      }
      const focusables = getFocusableElements(el);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) {
        return;
      }
      const current = document.activeElement;
      const inside = current instanceof HTMLElement && el.contains(current);
      if (event.shiftKey) {
        if (!inside || current === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, isTopMost, containerRef, initialFocusRef]);
}
