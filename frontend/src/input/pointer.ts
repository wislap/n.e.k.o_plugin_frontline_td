// Canvas pointer listeners -> intents (ADR 0048). Secondary tools
// (place, demolish, road) suppress box drag and emit tool clicks on left
// release and tool.exit on right release. In tool='none', left click/drag
// selects, while right click issues move orders only in command mode.
import type { Intent, PrimaryMode, SecondaryTool } from './intents';

export const DRAG_THRESHOLD_PX = 4;
const FACING_DRAG_THRESHOLD_PX = 14;

export function dragExceeded(
  dx: number,
  dy: number,
  threshold: number = DRAG_THRESHOLD_PX,
): boolean {
  return dx * dx + dy * dy > threshold * threshold;
}

export function normalizeBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: Math.min(x0, x1),
    y0: Math.min(y0, y1),
    x1: Math.max(x0, x1),
    y1: Math.max(y0, y1),
  };
}

interface PointLike {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

interface PointerEventLike extends PointLike {
  button: number;
  pointerId?: number;
  preventDefault(): void;
}

interface WheelEventLike extends PointLike {
  deltaY: number;
  preventDefault(): void;
}

interface PointerTarget {
  addEventListener(type: string, listener: EventListener, options?: unknown): void;
  removeEventListener(type: string, listener: EventListener): void;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  hasPointerCapture?(pointerId: number): boolean;
  getBoundingClientRect?(): { left: number; top: number; right: number; bottom: number };
}

export interface PointerContext {
  mode: PrimaryMode;
  tool: SecondaryTool['kind'];
}

export interface PointerOptions {
  // Mode + secondary tool context for routing clicks and drag-box gating.
  getContext?: () => PointerContext;
  // Receives the 'blur' listener that cancels an in-flight drag when the
  // window loses focus; defaults to `window` when available.
  blurTarget?: PointerTarget | null;
  // When true, pointer/wheel interactions are suppressed and any in-flight
  // drag/capture is aborted so modals or ended matches never leak input.
  isBlocked?: () => boolean;
}

// The dispatch callback receives fully-formed intents; the live box rect
// goes to onBox so the HUD can draw the overlay rectangle.
export function installPointer(
  target: PointerTarget,
  dispatch: (intent: Intent) => void,
  onBox: (box: { x0: number; y0: number; x1: number; y1: number } | null) => void,
  getPos: (event: PointLike) => { x: number; y: number },
  options: PointerOptions = {},
): {
  readonly detach: () => void;
  readonly cancel: () => void;
  readonly position: () => Readonly<{ x: number; y: number }> | null;
} {
  // Captured drags update the screen point even when they suppress hover intents.
  let position: { x: number; y: number } | null = null;
  let downButton = -1;
  let activePointerId: number | null = null;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let boxing = false;
  let facingDragging = false;
  let panning = false;
  let orbiting = false;
  let leftWhileDown = false;
  let downContext: PointerContext = { mode: 'command', tool: 'none' };

  const currentContext = (): PointerContext =>
    options.getContext?.() ?? { mode: 'command', tool: 'none' };

  // Capture suppresses pointerleave in browsers. Test the actual release
  // coordinates too, so an invisible preview cannot commit outside the canvas.
  const trackCapture = (event: PointLike, pos: { x: number; y: number }): void => {
    const r = target.getBoundingClientRect?.();
    if (r !== undefined) {
      leftWhileDown =
        event.clientX < r.left ||
        event.clientX >= r.right ||
        event.clientY < r.top ||
        event.clientY >= r.bottom;
    }
    position = leftWhileDown ? null : pos;
  };

  const foreignPointer = (event: PointerEventLike): boolean =>
    activePointerId !== null &&
    event.pointerId !== undefined &&
    activePointerId !== event.pointerId;

  const blocked = (): boolean => options.isBlocked?.() === true;

  const releaseCapture = (): void => {
    if (activePointerId === null) {
      return;
    }
    const id = activePointerId;
    activePointerId = null;
    try {
      if (target.hasPointerCapture === undefined || target.hasPointerCapture(id)) {
        target.releasePointerCapture?.(id);
      }
    } catch {
      // Ignore synthetic or already-released pointer captures.
    }
  };

  const resetDrag = (): void => {
    const wasFacingDrag = facingDragging;
    downButton = -1;
    boxing = false;
    facingDragging = false;
    panning = false;
    orbiting = false;
    releaseCapture();
    onBox(null);
    if (wasFacingDrag) {
      dispatch({ kind: 'command.move_drag_cancel' });
    }
    if (leftWhileDown) {
      leftWhileDown = false;
      dispatch({ kind: 'cursor.leave' });
    }
  };

  const rejectBlockedInput = (): boolean => {
    if (!blocked()) return false;
    position = null;
    if (downButton !== -1 || activePointerId !== null) resetDrag();
    return true;
  };

  const down = (event: PointerEventLike): void => {
    if (rejectBlockedInput()) return;
    if (downButton !== -1) {
      return;
    }
    leftWhileDown = false;
    downContext = currentContext();
    const pos = getPos(event);
    position = pos;
    downButton = event.button;
    downX = pos.x;
    downY = pos.y;
    lastX = pos.x;
    lastY = pos.y;
    boxing = false;
    const isAltLeft = event.button === 0 && event.altKey === true;
    const isCameraButton = event.button === 1 || isAltLeft;
    panning = isCameraButton && event.shiftKey;
    orbiting = isCameraButton && !event.shiftKey;
    if (event.pointerId !== undefined) {
      activePointerId = event.pointerId;
      // Capture keeps move/up events flowing to this element even when
      // the pointer leaves the canvas mid-drag.
      try {
        target.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore synthetic events without an active pointer.
      }
    }
    if (event.button === 1 || event.button === 2 || isAltLeft) {
      event.preventDefault();
    }
    if (panning) {
      dispatch({ kind: 'camera.pan_start', x: pos.x, y: pos.y });
    }
  };

  const enter = (event: PointerEventLike): void => {
    if (foreignPointer(event) || blocked()) return;
    leftWhileDown = false;
    position = getPos(event);
  };

  const move = (event: PointerEventLike): void => {
    if (foreignPointer(event)) return;
    if (rejectBlockedInput()) return;
    const pos = getPos(event);
    if (downButton === -1) {
      position = pos;
      leftWhileDown = false;
      dispatch({ kind: 'cursor.move', x: pos.x, y: pos.y });
      return;
    }
    trackCapture(event, pos);
    if (orbiting) {
      dispatch({ kind: 'camera.orbit_px', dx: pos.x - lastX, dy: pos.y - lastY });
      lastX = pos.x;
      lastY = pos.y;
      return;
    }
    if (panning) {
      dispatch({
        kind: 'camera.pan_px',
        prevX: lastX,
        prevY: lastY,
        x: pos.x,
        y: pos.y,
      });
      lastX = pos.x;
      lastY = pos.y;
      return;
    }
    if (
      downButton === 0 &&
      downContext.tool === 'none' &&
      (boxing || dragExceeded(pos.x - downX, pos.y - downY))
    ) {
      boxing = true;
      onBox(normalizeBox(downX, downY, pos.x, pos.y));
    } else if (downButton === 2 && downContext.tool === 'none' && downContext.mode === 'command') {
      const live = currentContext();
      if (live.mode !== 'command' || live.tool !== 'none') {
        if (facingDragging) {
          facingDragging = false;
          dispatch({ kind: 'command.move_drag_cancel' });
        }
      } else if (
        facingDragging ||
        dragExceeded(pos.x - downX, pos.y - downY, FACING_DRAG_THRESHOLD_PX)
      ) {
        facingDragging = true;
        dispatch({
          kind: 'command.move_drag_update',
          anchorX: downX,
          anchorY: downY,
          curX: pos.x,
          curY: pos.y,
          guard: event.ctrlKey === true || event.metaKey === true,
          append: event.shiftKey,
        });
      }
    }
  };

  const up = (event: PointerEventLike): void => {
    if (foreignPointer(event)) return;
    if (rejectBlockedInput()) return;
    if (event.button !== downButton) {
      return;
    }
    const pos = getPos(event);
    trackCapture(event, pos);
    const outsideToolRelease = leftWhileDown && downButton === 0 && downContext.tool !== 'none';
    if (orbiting || panning || outsideToolRelease) {
      resetDrag();
      return;
    }
    const additive = event.shiftKey;
    const { mode, tool } = downContext;
    const live = currentContext();
    if (tool === 'place') {
      if (live.tool === 'place') {
        if (downButton === 0) {
          dispatch({ kind: 'build.place', x: pos.x, y: pos.y, blueprint: additive });
        } else if (downButton === 2) {
          dispatch({ kind: 'tool.exit' });
        }
      }
    } else if (tool === 'demolish') {
      if (live.tool === 'demolish') {
        if (downButton === 0) {
          dispatch({ kind: 'demolish.click', x: pos.x, y: pos.y });
        } else if (downButton === 2) {
          dispatch({ kind: 'tool.exit' });
        }
      }
    } else if (tool === 'road') {
      if (live.tool === 'road') {
        if (downButton === 0) {
          dispatch({ kind: 'road.click', x: pos.x, y: pos.y, additive });
        } else if (downButton === 2) {
          dispatch({ kind: 'tool.exit' });
        }
      }
    } else if (downButton === 0) {
      if (boxing) {
        dispatch({ kind: 'select.box', x0: downX, y0: downY, x1: pos.x, y1: pos.y, additive });
      } else {
        dispatch({ kind: 'select.click', x: pos.x, y: pos.y, additive });
      }
    } else if (downButton === 2 && mode === 'command') {
      if (live.mode === 'command' && live.tool === 'none') {
        const dragCommit = facingDragging;
        facingDragging = false;
        dispatch({
          kind: 'command.move_to',
          x: dragCommit ? downX : pos.x,
          y: dragCommit ? downY : pos.y,
          ...(dragCommit ? { facingX: pos.x, facingY: pos.y } : {}),
          guard: event.ctrlKey === true || event.metaKey === true,
          append: additive,
        });
      }
    }
    resetDrag();
  };

  // Aborts an in-flight drag without emitting select.box — pointer
  // cancel/lost capture (touch pre-empted, capture released early),
  // window blur, and external modal/context-loss blockers all land here.
  const cancel = (): void => {
    position = null;
    resetDrag();
  };

  const wheel = (event: WheelEventLike): void => {
    if (blocked() || event.deltaY === 0) {
      return;
    }
    event.preventDefault();
    const pos = getPos(event);
    position = pos;
    dispatch({ kind: 'camera.zoom', delta: event.deltaY > 0 ? 0.2 : -0.2, x: pos.x, y: pos.y });
  };

  const context = (event: Event): void => {
    event.preventDefault();
  };

  const leave = (event: PointerEventLike): void => {
    if (foreignPointer(event)) return;
    position = null;
    if (downButton === -1) {
      dispatch({ kind: 'cursor.leave' });
    } else {
      leftWhileDown = true;
    }
  };

  const downListener = down as unknown as EventListener;
  const enterListener = enter as unknown as EventListener;
  const moveListener = move as unknown as EventListener;
  const upListener = up as unknown as EventListener;
  const wheelListener = wheel as unknown as EventListener;
  const contextListener = context;
  const cancelListener = ((event: PointerEvent) => {
    // Normal pointerup also releases capture. Keep the resting cursor there.
    if (event.type === 'lostpointercapture' && downButton === -1) return;
    if (!foreignPointer(event)) cancel();
  }) as EventListener;
  const leaveListener = leave as unknown as EventListener;

  const blurTarget =
    options.blurTarget !== undefined
      ? options.blurTarget
      : typeof window === 'undefined'
        ? null
        : (window as unknown as PointerTarget);

  target.addEventListener('pointerdown', downListener);
  target.addEventListener('pointerenter', enterListener);
  target.addEventListener('pointermove', moveListener);
  target.addEventListener('pointerup', upListener);
  target.addEventListener('pointercancel', cancelListener);
  target.addEventListener('lostpointercapture', cancelListener);
  target.addEventListener('pointerleave', leaveListener);
  target.addEventListener('wheel', wheelListener, { passive: false });
  target.addEventListener('contextmenu', contextListener);
  blurTarget?.addEventListener('blur', cancelListener);
  return {
    cancel,
    position: () => position,
    detach() {
      cancel();
      target.removeEventListener('pointerdown', downListener);
      target.removeEventListener('pointerenter', enterListener);
      target.removeEventListener('pointermove', moveListener);
      target.removeEventListener('pointerup', upListener);
      target.removeEventListener('pointercancel', cancelListener);
      target.removeEventListener('lostpointercapture', cancelListener);
      target.removeEventListener('pointerleave', leaveListener);
      target.removeEventListener('wheel', wheelListener);
      target.removeEventListener('contextmenu', contextListener);
      blurTarget?.removeEventListener('blur', cancelListener);
    },
  };
}
